import type { Hex } from 'viem';

import { encodeFunctionData, erc20Abi, getAddress } from 'viem';

import type { RecoveryTransaction } from '../authorization.js';
import type { State, StoredEvmOperation } from '../state.js';
import type {
  EvmOperation,
  EvmTransfer,
  EvmTransferInput,
  SubmissionMode,
  TypedDataInput
} from '../types.js';
import type { EngineCore } from './core.js';
import type { PreparedHook } from './inputs.js';

import { requireChain } from '../environment.js';
import { WalletError } from '../errors.js';
import { quoteSchema, statusSchema } from '../protocol.js';
import { validateTypedData } from '../typed-data.js';
import {
  isInternalEvmOperation,
  normalizeEvmCall,
  normalizeEvmTransfer,
  requireMessage,
  validateIdempotencyKey
} from './inputs.js';
import { Operations } from './operations.js';
import { projectEvmOperation } from './projection.js';
import {
  assertNotSelfVerifying,
  authorizeTypedData,
  assertPublicTypedData,
  requestEvmMessageSignature,
  requestEvmTypedDataSignature
} from './signing.js';

/** EVM operations: transfers, contract calls, signatures and the swaps debit gate. */
export class EvmEngine {
  readonly operations: Operations<StoredEvmOperation, EvmOperation>;

  constructor(private readonly core: EngineCore) {
    this.operations = new Operations(core, {
      name: 'evm',
      quoteSchema,
      statusSchema,
      // Swap funding, deployment and recovery records belong to the coordinator.
      hidden: isInternalEvmOperation,
      project: projectEvmOperation,
      reviewed: (op, wallet) => ({
        walletAddress: wallet.address.toLowerCase(),
        chainId: op.chainId
      }),
      beforeExecute: async (op, skipGate) => {
        if (!op.quote!.sponsored)
          throw new WalletError(
            'SPONSORSHIP_REQUIRED',
            'Transaction requires gas sponsorship.',
            409
          );
        // Check before the debit gate too, so an unsendable quote is reported without its I/O.
        await core.assertSubmittable(await core.load(), op);
        await this.checkEvmDebitGate(await core.load(), op.chainId, op.id, skipGate);
      }
    });
  }

  async prepareEvmTransfer(input: EvmTransferInput): Promise<EvmOperation> {
    const id = validateIdempotencyKey(input?.idempotencyKey);
    const transfer = normalizeEvmTransfer({
      chainId: input.chainId,
      to: input.to,
      asset: input.asset,
      amount: input.amount
    });
    return this.core.config.executor.run(async () =>
      projectEvmOperation(await this.prepareEvmTransferInternal(id, transfer, 'review'))
    );
  }

  async sendEvmTransfer(input: EvmTransferInput, onPrepared?: PreparedHook): Promise<EvmOperation> {
    const id = validateIdempotencyKey(input?.idempotencyKey);
    const transfer = normalizeEvmTransfer({
      chainId: input.chainId,
      to: input.to,
      asset: input.asset,
      amount: input.amount
    });
    return this.core.config.executor.run(async () => {
      await this.prepareEvmTransferInternal(id, transfer, 'immediate');
      return projectEvmOperation(
        await this.operations.executeLocked(id, ['transfer'], { onPrepared })
      );
    });
  }

  async prepareEvmCall(input: unknown): Promise<EvmOperation> {
    const { idempotencyKey, chainId, transaction } = normalizeEvmCall(input);
    return this.core.config.executor.run(async () =>
      projectEvmOperation(
        await this.prepareEvmCallInternal(idempotencyKey, chainId, transaction, 'review')
      )
    );
  }

  async sendEvmCall(input: unknown, onPrepared?: PreparedHook): Promise<EvmOperation> {
    const { idempotencyKey, chainId, transaction } = normalizeEvmCall(input);
    return this.core.config.executor.run(async () => {
      await this.prepareEvmCallInternal(idempotencyKey, chainId, transaction, 'immediate');
      return projectEvmOperation(
        await this.operations.executeLocked(idempotencyKey, ['call'], { onPrepared })
      );
    });
  }

  async signEvmMessage(
    idempotencyKey: string,
    chainId: number,
    message: string
  ): Promise<EvmOperation> {
    const id = validateIdempotencyKey(idempotencyKey);
    requireChain(chainId);
    const text = requireMessage(message, false);
    return this.core.config.executor.run(async () => {
      const { operation, hash } = await this.core.existingEvm(id, 'sign', {
        chainId,
        message: text
      });
      if (operation) return projectEvmOperation(operation);
      const state = await this.core.load();
      await this.core.ensure(state, ['evm']);
      const op: StoredEvmOperation = {
        id,
        kind: 'sign',
        chainId,
        inputHash: hash,
        createdAt: new Date(this.core.now()).toISOString(),
        status: 'preparing',
        submissionMode: 'review'
      };
      const signed = await this.recordEvmSignature(op, () =>
        requestEvmMessageSignature(this.core, state, chainId, text)
      );
      return projectEvmOperation(signed);
    });
  }

  async signEvmTypedData(
    idempotencyKey: string,
    chainId: number,
    typedData: TypedDataInput
  ): Promise<EvmOperation> {
    const id = validateIdempotencyKey(idempotencyKey);
    // Snapshot synchronously so callers cannot mutate an authorization while it is queued.
    const validated = validateTypedData(typedData, chainId);
    assertPublicTypedData(validated.typedData);
    return this.core.config.executor.run(async () =>
      projectEvmOperation(
        await this.signEvmTypedDataValidated(id, chainId, validated.typedData, validated.digest, {
          publicRequest: true
        })
      )
    );
  }

  private async checkEvmDebitGate(
    state: State,
    chainId: number,
    exceptOperationId?: string,
    skipGate = false
  ): Promise<void> {
    if (skipGate) return;
    if (state.swapsCoordinated && !this.core.gate)
      throw new WalletError(
        'SWAPS_COORDINATION_REQUIRED',
        'This wallet has active Trails swaps coordination. Use createServerWallet with swaps: trails(...) so EVM debits coordinate with swap reservations.',
        409
      );
    if (this.core.gate)
      await this.core.gate.assertChainAvailableLocked(chainId, { exceptOperationId });
  }

  async prepareEvmTransferInternal(
    id: string,
    transfer: EvmTransfer,
    submissionMode: SubmissionMode,
    options: { allowSwapsPrefix?: boolean; skipGate?: boolean } = {}
  ): Promise<StoredEvmOperation> {
    const { operation, hash } = await this.core.existingEvm(
      id,
      'transfer',
      transfer,
      submissionMode,
      options.allowSwapsPrefix
    );
    if (operation) return operation;
    let state = await this.core.load();
    await this.checkEvmDebitGate(state, transfer.chainId, id, options.skipGate);
    // Reload state after the debit gate in case gate refreshes advanced the nonce or rotated credentials.
    state = await this.core.load();
    await this.core.ensure(state, ['evm']);
    const wallet = state.wallets.evm!.address.toLowerCase();
    if (transfer.to.toLowerCase() === wallet || transfer.asset.toLowerCase() === wallet)
      throw new WalletError('INVALID_ADDRESS', 'A transfer cannot target the sending wallet.');
    const op: StoredEvmOperation = {
      id,
      kind: 'transfer',
      inputHash: hash,
      createdAt: new Date(this.core.now()).toISOString(),
      chainId: transfer.chainId,
      status: 'preparing',
      submissionMode,
      ...(options.allowSwapsPrefix ? { internal: true } : {}),
      submitted: false,
      transfer
    };
    const native = transfer.asset === 'native';
    const call = {
      to: native ? transfer.to : transfer.asset,
      value: native ? transfer.amount : '0',
      ...(native
        ? {}
        : {
            data: encodeFunctionData({
              abi: erc20Abi,
              functionName: 'transfer',
              args: [getAddress(transfer.to), BigInt(transfer.amount)]
            })
          })
    };
    return this.quoteEvm(
      op,
      state,
      call,
      'This transfer is not sponsored. Enable gas sponsorship for this project/network.'
    );
  }

  private async prepareEvmCallInternal(
    id: string,
    chainId: number,
    transaction: { to: string; value: string; data: Hex },
    submissionMode: SubmissionMode
  ): Promise<StoredEvmOperation> {
    const { operation, hash } = await this.core.existingEvm(
      id,
      'call',
      { chainId, ...transaction },
      submissionMode,
      false
    );
    if (operation) return operation;
    let state = await this.core.load();
    await this.checkEvmDebitGate(state, chainId, id, false);
    // Reload state after the debit gate in case gate refreshes advanced the nonce or rotated credentials.
    state = await this.core.load();
    await this.core.ensure(state, ['evm']);
    if (transaction.to.toLowerCase() === state.wallets.evm!.address.toLowerCase())
      throw new WalletError('INVALID_CALL', 'Calls to the wallet itself are not allowed.');
    const op: StoredEvmOperation = {
      id,
      kind: 'call',
      inputHash: hash,
      createdAt: new Date(this.core.now()).toISOString(),
      chainId,
      status: 'preparing',
      submissionMode,
      submitted: false,
      transaction
    };
    return this.quoteEvm(
      op,
      state,
      transaction,
      'This call is not sponsored. Enable gas sponsorship for this project/network.'
    );
  }

  async prepareInternalEvm(
    id: string,
    chainId: number,
    kind: 'deployment' | 'recovery',
    transaction?: RecoveryTransaction
  ): Promise<StoredEvmOperation> {
    requireChain(chainId);
    const state = await this.core.load();
    await this.core.ensure(state, ['evm']);
    if (transaction && transaction.owner !== state.wallets.evm!.address.toLowerCase())
      throw new WalletError('INVALID_RECOVERY', 'Recovery belongs to a different wallet.');
    const call = transaction
      ? { to: transaction.to, data: transaction.data, value: transaction.value }
      : { to: state.wallets.evm!.address, data: '0x', value: '0' };
    const { operation, hash } = await this.core.existingEvm(
      id,
      kind,
      { chainId, ...call },
      'immediate',
      true
    );
    if (operation) return operation;
    const op: StoredEvmOperation = {
      id,
      kind,
      chainId,
      transaction: call,
      inputHash: hash,
      status: 'preparing',
      submissionMode: 'immediate',
      internal: true,
      submitted: false,
      createdAt: new Date(this.core.now()).toISOString()
    };
    return this.quoteEvm(op, state, call, 'Recovery and deployment require gas sponsorship.');
  }

  private quoteEvm(
    op: StoredEvmOperation,
    state: State,
    call: { to: string; value: string; data?: string },
    unsponsored: string
  ): Promise<StoredEvmOperation> {
    return this.operations.quote(
      op,
      state,
      {
        method: 'PrepareEthereumTransaction',
        params: {
          network: String(op.chainId),
          walletId: state.wallets.evm!.id,
          ...call,
          mode: 'relayer'
        }
      },
      (quoted) => {
        if (!quoted.quote!.sponsored)
          throw new WalletError('SPONSORSHIP_REQUIRED', unsponsored, 409);
      }
    );
  }

  async signEvmTypedDataInternal(
    id: string,
    chainId: number,
    input: unknown,
    options: { allowSwapsPrefix?: boolean } = {}
  ): Promise<StoredEvmOperation> {
    const { typedData, digest } = validateTypedData(input, chainId);
    return this.signEvmTypedDataValidated(id, chainId, typedData, digest, options);
  }

  private async signEvmTypedDataValidated(
    id: string,
    chainId: number,
    typedData: ReturnType<typeof validateTypedData>['typedData'],
    digest: `0x${string}`,
    /** `publicRequest`: refuse a self-verifying domain and ask the signing policy first. */
    options: { allowSwapsPrefix?: boolean; publicRequest?: boolean } = {}
  ): Promise<StoredEvmOperation> {
    const { operation, hash } = await this.core.existingEvm(
      id,
      'signTypedData',
      { chainId, digest },
      'review',
      options.allowSwapsPrefix
    );
    if (operation) return operation;
    const state = await this.core.load();
    await this.core.ensure(state, ['evm']);
    if (options.publicRequest) {
      assertNotSelfVerifying(typedData, state.wallets.evm!.address);
      await authorizeTypedData(this.core, {
        family: 'evm',
        chainId,
        walletAddress: state.wallets.evm!.address,
        idempotencyKey: id,
        digest,
        typedData
      });
    }
    const op: StoredEvmOperation = {
      id,
      kind: 'signTypedData',
      chainId,
      inputHash: hash,
      createdAt: new Date(this.core.now()).toISOString(),
      status: 'preparing',
      submissionMode: 'review',
      ...(options.allowSwapsPrefix ? { internal: true } : {})
    };
    return this.recordEvmSignature(op, () =>
      requestEvmTypedDataSignature(this.core, state, chainId, typedData)
    );
  }

  private recordEvmSignature(
    op: StoredEvmOperation,
    request: () => Promise<{ signature: string; valid: boolean }>
  ): Promise<StoredEvmOperation> {
    return this.operations.sign(op, async () => {
      const { signature, valid } = await request();
      if (!valid)
        throw new WalletError(
          'SIGNATURE_INVALID',
          'WaaS returned a signature that did not verify.',
          502
        );
      return signature;
    });
  }
}
