import type { EncodeFunctionDataParameters } from 'viem';

import { encodeFunctionData } from 'viem';

import type { IndexerClientImpl } from '../clients/indexerClient.js';
import type {
  ExecuteRequest,
  ExecuteResponse,
  PrepareResponse,
  TransactionStatusRequest,
  Waas
} from '../generated/waas.gen.js';
import type { Network, SolanaNetwork, TronNetwork } from '../networks.js';
import type {
  CallTronContractParams,
  SendSolanaTransferParams,
  SendTransactionParams,
  SendTransactionResponse,
  SendTronTransactionParams,
  TransactionStatusPollingOptions
} from '../types/transactionTypes.js';
import type { TransactionStatusResponse } from '../types/waas.js';
import type { WalletClient } from '../wallet.js';
import type { WaasApi } from './api.js';
import type { WalletCalls } from './calls.js';
import type { Sessions } from './sessions.js';
import type { Session } from './state.js';

import {
  isCredentialEndedError,
  OMSWalletTransactionError,
  OMSWalletValidationError,
  runCallback
} from '../errors.js';
import { WalletOperation } from '../operations.js';
import { TransactionMode, TransactionStatus, WalletType } from '../types/waas.js';
import { requireAddressChecksum, requireArgAddressChecksums } from '../utils/evmAddress.js';
import { executeWithResends } from '../utils/executeResend.js';
import { invalidResponseError } from '../utils/invalidResponse.js';
import { requireNetworkId, requireWeiValue } from '../utils/requireInput.js';
import {
  fromGeneratedTransactionStatus,
  fromGeneratedTransactionStatusResponse,
  toGeneratedFeeOptionSelection,
  toGeneratedTransactionMode
} from '../utils/waasTypes.js';
import { jsonCopy } from './calls.js';
import { selectFeeOption } from './fees.js';

const FAST_POLL_INTERVAL_MS = 400;
const FAST_POLL_COUNT = 5;
const POLL_INTERVAL_MS = 2_000;
const POLL_TIMEOUT_MS = 60_000;

type SendOptions = Pick<
  SendSolanaTransferParams,
  'selectFeeOption' | 'waitForStatus' | 'statusPolling' | 'onPrepared'
>;

/** What one kind of send adds to the pipeline. */
interface Send {
  network: Network | SolanaNetwork | TronNetwork;
  /** The contract the transaction calls, or the token it moves; a native transfer has none. */
  contract?: string;
  prepare: (waas: Waas, walletId: string) => Promise<PrepareResponse>;
}

interface PolledStatus {
  response: TransactionStatusResponse;
  resolution: 'resolved' | 'timed-out';
}

/** Transactions of the active wallet: prepare, pay the fee, execute and follow the status. */
export class Transactions {
  constructor(
    private readonly api: WaasApi,
    private readonly sessions: Sessions,
    private readonly calls: WalletCalls,
    private readonly indexer: IndexerClientImpl
  ) {}

  sendTransaction(params: SendTransactionParams): Promise<SendTransactionResponse> {
    const operation = WalletOperation.sendTransaction;
    return this.send(operation, WalletType.Ethereum, params, () => {
      const network = Object.freeze({ ...params.network });
      requireAddressChecksum(params.to, 'to');
      requireWeiValue(params.value);
      // Empty `data` is no data, to WaaS too.
      const data =
        ('abi' in params
          ? encodeFunctionData(params as EncodeFunctionDataParameters)
          : params.data) || undefined;
      const fields = {
        network: requireNetworkId(network).toString(),
        to: params.to,
        value: (params.value ?? 0n).toString(),
        data,
        mode: toGeneratedTransactionMode(params.mode ?? TransactionMode.Relayer)
      };
      return {
        network,
        contract: data === undefined || data === '0x' ? undefined : fields.to,
        prepare: (waas, walletId) => waas.prepareEthereumTransaction({ ...fields, walletId })
      };
    });
  }

  sendSolanaTransfer(params: SendSolanaTransferParams): Promise<SendTransactionResponse> {
    const operation = WalletOperation.sendSolanaTransfer;
    return this.send(operation, WalletType.Solana, params, () => {
      const network = params.network;
      const fields = {
        network,
        asset: params.asset,
        recipient: { address: params.to },
        amount: params.amount.toString(),
        mode: toGeneratedTransactionMode(params.mode ?? TransactionMode.Relayer)
      };
      return {
        network,
        contract: fields.asset,
        prepare: (waas, walletId) => waas.prepareSolanaTransfer({ ...fields, walletId })
      };
    });
  }

  sendTronTransaction(params: SendTronTransactionParams): Promise<SendTransactionResponse> {
    const operation = WalletOperation.sendTronTransaction;
    return this.send(operation, WalletType.Tron, params, () => {
      const { network, maxBurn } = params;
      // Omitted or empty `data` means a TRX transfer; any other value, '0x' too, a contract call.
      const data = params.data || undefined;
      const fields = {
        network,
        to: params.to,
        value: (params.value ?? 0n).toString(),
        ...(data === undefined ? {} : { data }),
        mode: toGeneratedTransactionMode(TransactionMode.Native),
        maxBurn: tronMaxBurnRequest(maxBurn)
      };
      return {
        network,
        contract: data === undefined ? undefined : fields.to,
        prepare: async (waas, walletId) => {
          const prepared = await waas.prepareTronTransaction({ ...fields, walletId });
          requireTronMaxBurnFits(prepared, maxBurn);
          return prepared;
        }
      };
    });
  }

  callTronContract(params: CallTronContractParams): Promise<SendTransactionResponse> {
    const operation = WalletOperation.callTronContract;
    return this.send(operation, WalletType.Tron, params, () => {
      const { network, maxBurn } = params;
      const fields = {
        network,
        contract: params.contractAddress,
        method: params.method,
        args: jsonCopy(params.args, 'args'),
        mode: toGeneratedTransactionMode(TransactionMode.Native),
        maxBurn: tronMaxBurnRequest(maxBurn)
      };
      return {
        network,
        contract: fields.contract,
        prepare: async (waas, walletId) => {
          requireContractMethodName(fields.method);
          const prepared = await waas.prepareTronContractCall({ ...fields, walletId });
          requireTronMaxBurnFits(prepared, maxBurn);
          return prepared;
        }
      };
    });
  }

  callContract(
    params: Parameters<WalletClient['callContract']>[0]
  ): Promise<SendTransactionResponse> {
    const operation = WalletOperation.callContract;
    return this.send(operation, WalletType.Ethereum, params, () => {
      const network = Object.freeze({ ...params.network });
      const fields = {
        network: requireNetworkId(network).toString(),
        contract: params.contractAddress,
        method: params.method,
        args: jsonCopy(params.args, 'args'),
        mode: toGeneratedTransactionMode(params.mode ?? TransactionMode.Relayer)
      };
      requireAddressChecksum(fields.contract, 'contractAddress');
      requireArgAddressChecksums(fields.args);
      return {
        network,
        contract: fields.contract,
        prepare: async (waas, walletId) => {
          requireContractMethodName(fields.method);
          return waas.prepareEthereumContractCall({ ...fields, walletId });
        }
      };
    });
  }

  getStatus(params: { txnId: string }): Promise<TransactionStatusResponse> {
    return this.sessions.run(WalletOperation.getTransactionStatus, (at) =>
      this.lookUp(at, params.txnId)
    );
  }

  private async lookUp(at: Parameters<WaasApi['waas']>[0], txnId: string) {
    return fromGeneratedTransactionStatusResponse(
      await this.api.waas(at).transactionStatus({ txnId } as TransactionStatusRequest)
    );
  }

  /**
   * Prepares a transaction for the active wallet of `type`, then pays for and executes it. `read`
   * runs when the call is made: it copies and checks the params, which may change later.
   */
  private send(
    operation: WalletOperation,
    type: WalletType,
    params: SendOptions,
    read: () => Send
  ): Promise<SendTransactionResponse> {
    return this.calls.run(operation, type, () => {
      const address = this.sessions.activeWallet?.address;
      const options = {
        selectFeeOption: params.selectFeeOption,
        waitForStatus: params.waitForStatus,
        statusPolling: params.statusPolling && Object.freeze({ ...params.statusPolling }),
        onPrepared: params.onPrepared
      };
      const { network, contract, prepare } = read();
      // Such a call would act on the wallet's own contract.
      if (address && contract && bareAddress(contract) === bareAddress(address)) {
        throw new Error("A contract call to the wallet's own address is not allowed");
      }
      // Invalid options fail before anything is prepared.
      if (options.waitForStatus !== false) requirePollingOptions(options.statusPolling);
      return async ({ at, waas, walletId }) => {
        const prepared = await prepare(waas, walletId);
        const wallet = { id: walletId, address };
        return this.execute({ at, operation, wallet, prepared, network, ...options });
      };
    });
  }

  private async execute(
    params: SendOptions & {
      /** The session the transaction was prepared in: the only one that sends and looks it up. */
      at: Session;
      operation: WalletOperation;
      /**
       * The wallet the call is for: fee balances are read for it, and Execute stops if another
       * wallet is active by then. Callbacks such as the fee selector may run after a switch.
       */
      wallet: { id: string; address?: string };
      prepared: PrepareResponse;
      network: Send['network'];
    }
  ): Promise<SendTransactionResponse> {
    const { at } = params;
    const { txnId } = params.prepared;
    // Nothing is submitted yet: a callback that throws stops the transaction here.
    await runCallback(params.operation, () => params.onPrepared?.(txnId));
    const feeOption = await selectFeeOption(this.indexer, {
      operation: params.operation,
      walletAddress: params.wallet.address,
      feeOptions: params.prepared.feeOptions,
      sponsored: params.prepared.sponsored,
      network: params.network,
      selectFeeOption: params.selectFeeOption
    });
    const request: ExecuteRequest = { txnId };
    if (feeOption) {
      request.feeOption = toGeneratedFeeOptionSelection(feeOption);
    }

    this.calls.requireCurrent(at, params.wallet.id, params.operation);
    const executed = await executeWithResends({
      txnId,
      operation: WalletOperation.execute,
      send: (signal) => this.api.waas(at).execute(request, undefined, signal),
      delay,
      // A resend must not run under a session that ended or replaced the one that sent first,
      // nor for a wallet that is no longer the active one.
      mayResend: () => this.sessions.current === at && at.wallet?.id === params.wallet.id,
      firstAttemptError: (error, sdkError) =>
        // WaaS rejected the session credential before running Execute.
        isCredentialEndedError(sdkError) && at.rejected ? error : undefined
    });

    if (params.waitForStatus === false) {
      return {
        txnId,
        status: fromGeneratedTransactionStatus(executed.status),
        statusResolution: 'not-requested'
      };
    }

    let polled: PolledStatus;
    try {
      polled = await this.waitForStatus(at, txnId, executed.status, params.statusPolling);
    } catch (error) {
      const sdkError = this.sessions.walletError(error, WalletOperation.transactionStatus, at);
      throw new OMSWalletTransactionError({
        operation: WalletOperation.transactionStatus,
        txnId,
        status: sdkError.status,
        retryable: true,
        upstreamError: sdkError.upstreamError,
        cause: sdkError,
        message: 'Transaction was submitted, but status polling failed'
      });
    }

    return {
      txnId,
      status: polled.response.status,
      txnHash: polled.response.txnHash,
      statusResolution: polled.resolution
    };
  }

  private async waitForStatus(
    at: Session,
    txnId: string,
    fallbackStatus: ExecuteResponse['status'],
    options: TransactionStatusPollingOptions = {}
  ): Promise<PolledStatus> {
    // A monotonic clock: the device's may be set while this waits.
    const deadline = performance.now() + (options.timeoutMs ?? POLL_TIMEOUT_MS);
    let lastStatus: TransactionStatusResponse = {
      status: fromGeneratedTransactionStatus(fallbackStatus)
    };
    let completedPolls = 0;

    do {
      if (completedPolls > 0 && performance.now() >= deadline) {
        return { response: lastStatus, resolution: 'timed-out' };
      }
      lastStatus = await this.lookUp(at, txnId);
      completedPolls += 1;
      if (
        lastStatus.status === TransactionStatus.Executed ||
        lastStatus.status === TransactionStatus.Failed ||
        lastStatus.txnHash
      ) {
        return { response: lastStatus, resolution: 'resolved' };
      }
      const pollDelayMs =
        completedPolls < (options.fastPollCount ?? FAST_POLL_COUNT)
          ? (options.fastIntervalMs ?? FAST_POLL_INTERVAL_MS)
          : (options.intervalMs ?? POLL_INTERVAL_MS);
      const remainingMs = deadline - performance.now();
      if (remainingMs <= 0) {
        return { response: lastStatus, resolution: 'timed-out' };
      }
      await delay(Math.min(pollDelayMs, remainingMs));
    } while (true);
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function requirePollingOptions(options: TransactionStatusPollingOptions = {}): void {
  requirePollingNumber('timeoutMs', options.timeoutMs, 'at least 0');
  requirePollingNumber('intervalMs', options.intervalMs, 'greater than 0');
  requirePollingNumber('fastIntervalMs', options.fastIntervalMs, 'greater than 0');
  requirePollingNumber('fastPollCount', options.fastPollCount, 'at least 0', 'integer');
}

function requirePollingNumber(
  name: string,
  value: number | undefined,
  range: 'at least 0' | 'greater than 0',
  integer?: 'integer'
): void {
  if (value === undefined) return;
  const inRange = range === 'at least 0' ? value >= 0 : value > 0;
  if (!Number.isFinite(value) || !inRange || (integer && !Number.isInteger(value))) {
    throw new Error(`${name} must be a finite${integer ? ' integer' : ''} value ${range}`);
  }
}

// Mirrors the wallet service: it builds the signature from the arg types and accepts a bare name.
const contractMethodNamePattern = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

function requireContractMethodName(method: string): void {
  if (!contractMethodNamePattern.test(method)) {
    throw new Error(
      `method must be a function name such as 'transfer', not a signature; got '${method}'`
    );
  }
}

function tronMaxBurnRequest(maxBurn: bigint | undefined): string | undefined {
  if (maxBurn === undefined) return undefined;
  if (typeof maxBurn !== 'bigint' || maxBurn <= 0n) {
    throw new OMSWalletValidationError({ message: 'maxBurn must be a positive bigint, in sun' });
  }
  return maxBurn.toString();
}

/**
 * WaaS applied the cap only if the quote carries `maxBurn`; an enclave without the feature ignores
 * the request field. Nothing has been sent yet, so a quote that does not prove the cap stops here.
 */
function requireTronMaxBurnFits(prepared: PrepareResponse, maxBurn: bigint | undefined): void {
  if (maxBurn === undefined) return;
  const quoted =
    typeof prepared.maxBurn === 'string' && /^(0|[1-9]\d*)$/.test(prepared.maxBurn)
      ? BigInt(prepared.maxBurn)
      : undefined;
  if (quoted === undefined) {
    throw invalidResponseError('WaaS did not confirm the maxBurn cap; nothing was sent');
  }
  if (quoted > maxBurn) {
    throw invalidResponseError(
      `WaaS quoted a worst-case burn of ${quoted} sun, above the maxBurn cap of ${maxBurn}; nothing was sent`
    );
  }
}

/** For comparing addresses: WaaS takes an Ethereum address with or without `0x`, in any case. */
function bareAddress(address: string): string {
  return address.toLowerCase().replace(/^0x/, '');
}
