import { z } from 'zod';

import type { FeeOption, RemoteWallet } from '../protocol.js';
import type { State, StoredChainOperation } from '../state.js';
import type {
  ListOperationsOptions,
  OperationPage,
  ResolveReconciliationInput,
  SolanaOperation,
  SolanaTransfer,
  SolanaTransferInput,
  SubmissionMode,
  TransactionStatusView,
  TronCallInput,
  TronNetwork,
  TronOperation,
  TronTransfer,
  TronTransferInput,
  TypedDataInput
} from '../types.js';
import type { EngineCore } from './core.js';
import type { PreparedHook, NormalizedTronCall } from './inputs.js';
import type { ChainSignRequest } from './signing.js';

import { WalletError } from '../errors.js';
import { tronToHex } from '../internal/protocol/addresses.js';
import { TRON_CHAIN_IDS } from '../internal/protocol/networks.js';
import { chainQuoteSchema } from '../protocol.js';
import { refreshStatus, resolveNotBroadcast, statusView } from '../settlement.js';
import { validateTronTypedData } from '../typed-data.js';
import { parseWaas } from '../validation.js';
import {
  assertReviewId,
  isSolanaSignature,
  isTransientFailure,
  isTronTxid,
  needsRefresh,
  normalizeSolanaTransfer,
  normalizeTronCall,
  normalizeTronTransfer,
  requireMessage,
  requireTronNetwork,
  validateIdempotencyKey,
  validateReviewId,
  validateTxnId
} from './inputs.js';
import { projectSolanaOperation, projectTronOperation, parseListOptions } from './projection.js';
import {
  assertNotSelfVerifying,
  authorizeTypedData,
  requestChainSignature,
  solanaMessageRequest,
  tronMessageRequest,
  tronTypedDataRequest
} from './signing.js';

/** Solana and Tron operations: transfers, transactions, contract calls and signatures. */
interface TronLimits {
  readonly maxQuotedFee: string | undefined;
  readonly maxBurn: string | undefined;
}

function storedTronLimits({ maxQuotedFee, maxBurn }: TronLimits): Partial<StoredChainOperation> {
  return { ...(maxQuotedFee ? { maxQuotedFee } : {}), ...(maxBurn ? { maxBurn } : {}) };
}

export class ChainEngine {
  constructor(private readonly core: EngineCore) {}

  async prepareSolanaTransfer(input: SolanaTransferInput): Promise<SolanaOperation> {
    const { idempotencyKey, transfer } = normalizeSolanaTransfer(input);
    return this.core.config.executor.run(async () =>
      projectSolanaOperation(
        await this.prepareSolanaTransferInternal(idempotencyKey, transfer, 'review')
      )
    );
  }

  async sendSolanaTransfer(
    input: SolanaTransferInput,
    onPrepared?: PreparedHook
  ): Promise<SolanaOperation> {
    const { idempotencyKey, transfer } = normalizeSolanaTransfer(input);
    return this.core.config.executor.run(async () => {
      await this.prepareSolanaTransferInternal(idempotencyKey, transfer, 'immediate');
      return projectSolanaOperation(
        await this.executeChainInternal('solana', idempotencyKey, ['transfer'], { onPrepared })
      );
    });
  }

  async executeSolana(idempotencyKey: string, reviewId: string): Promise<SolanaOperation> {
    const id = validateIdempotencyKey(idempotencyKey);
    const rev = validateReviewId(reviewId);
    return this.core.config.executor.run(async () =>
      projectSolanaOperation(
        await this.executeChainInternal('solana', id, ['transfer'], { reviewId: rev })
      )
    );
  }

  async signSolanaMessage(idempotencyKey: string, message: string): Promise<SolanaOperation> {
    const id = validateIdempotencyKey(idempotencyKey);
    const text = requireMessage(message, true);
    return this.core.config.executor.run(async () => {
      const op = await this.signChainLocked(
        id,
        'solana',
        'sign',
        { message: text },
        solanaMessageRequest(text)
      );
      return projectSolanaOperation(op);
    });
  }

  getSolanaOperationLocal(id: string): Promise<SolanaOperation | null> {
    return this.core.config.executor.run(async () => {
      const op = await this.core.readChainOperation(id, 'solana');
      return op ? projectSolanaOperation(op) : null;
    });
  }

  refreshSolanaOperation(id: string, skip?: () => boolean): Promise<SolanaOperation | null> {
    return this.core.config.executor.run(async () => {
      const op = await this.core.readChainOperation(id, 'solana');
      if (!op) return null;
      return projectSolanaOperation(skip?.() ? op : await this.refreshChain(op));
    });
  }

  async resolveSolanaReconciliation(input: ResolveReconciliationInput): Promise<SolanaOperation> {
    const { idempotencyKey, txnId } = this.core.validateResolveInput(input);
    return this.core.config.executor.run(async () =>
      projectSolanaOperation(
        await this.resolveChainReconciliationInternal('solana', idempotencyKey, txnId)
      )
    );
  }

  cancelSolana(idempotencyKey: string): Promise<SolanaOperation> {
    return this.cancelChain('solana', idempotencyKey).then(projectSolanaOperation);
  }

  getSolanaTransactionStatus(txnId: string, skip?: () => boolean): Promise<TransactionStatusView> {
    return this.transactionStatusByTxnId('solana', txnId, skip);
  }

  listSolanaOperations(options?: ListOperationsOptions): Promise<OperationPage<SolanaOperation>> {
    const { status, limit, offset } = parseListOptions(options);
    return this.core.config.executor.run(async () => {
      if (status === 'all')
        return this.core.listIndexedOperations('solana', offset, limit, (op) =>
          'family' in op && op.family === 'solana' ? projectSolanaOperation(op) : null
        );
      return this.core.listOpenOperations(offset, limit, (op) =>
        'family' in op && op.family === 'solana' ? projectSolanaOperation(op) : null
      );
    });
  }

  async prepareTronTransfer(input: TronTransferInput): Promise<TronOperation> {
    const { idempotencyKey, transfer, maxQuotedFee, maxBurn } = normalizeTronTransfer(input);
    return this.core.config.executor.run(async () =>
      projectTronOperation(
        await this.prepareTronTransferInternal(
          idempotencyKey,
          transfer,
          { maxQuotedFee, maxBurn },
          'review'
        )
      )
    );
  }

  async sendTronTransfer(
    input: TronTransferInput,
    onPrepared?: PreparedHook
  ): Promise<TronOperation> {
    const { idempotencyKey, transfer, maxQuotedFee, maxBurn } = normalizeTronTransfer(input);
    return this.core.config.executor.run(async () => {
      await this.prepareTronTransferInternal(
        idempotencyKey,
        transfer,
        { maxQuotedFee, maxBurn },
        'immediate'
      );
      return projectTronOperation(
        await this.executeChainInternal('tron', idempotencyKey, ['transfer'], { onPrepared })
      );
    });
  }

  async prepareTronCall(input: TronCallInput): Promise<TronOperation> {
    const { idempotencyKey, network, target, maxQuotedFee, maxBurn } = normalizeTronCall(input);
    return this.core.config.executor.run(async () =>
      projectTronOperation(
        await this.prepareTronCallInternal(
          idempotencyKey,
          network,
          target,
          { maxQuotedFee, maxBurn },
          'review'
        )
      )
    );
  }

  async sendTronCall(input: TronCallInput, onPrepared?: PreparedHook): Promise<TronOperation> {
    const { idempotencyKey, network, target, maxQuotedFee, maxBurn } = normalizeTronCall(input);
    return this.core.config.executor.run(async () => {
      await this.prepareTronCallInternal(
        idempotencyKey,
        network,
        target,
        { maxQuotedFee, maxBurn },
        'immediate'
      );
      return projectTronOperation(
        await this.executeChainInternal('tron', idempotencyKey, ['call'], { onPrepared })
      );
    });
  }

  async executeTron(idempotencyKey: string, reviewId: string): Promise<TronOperation> {
    const id = validateIdempotencyKey(idempotencyKey);
    const rev = validateReviewId(reviewId);
    return this.core.config.executor.run(async () =>
      projectTronOperation(
        await this.executeChainInternal('tron', id, ['transfer', 'call'], { reviewId: rev })
      )
    );
  }

  async signTronMessage(idempotencyKey: string, message: string): Promise<TronOperation> {
    const id = validateIdempotencyKey(idempotencyKey);
    const text = requireMessage(message, true);
    return this.core.config.executor.run(async () => {
      const op = await this.signChainLocked(
        id,
        'tron',
        'sign',
        { message: text },
        tronMessageRequest(text)
      );
      return projectTronOperation(op);
    });
  }

  async signTronTypedData(
    idempotencyKey: string,
    network: TronNetwork,
    input: TypedDataInput
  ): Promise<TronOperation> {
    const id = validateIdempotencyKey(idempotencyKey);
    const validNetwork = requireTronNetwork(network);
    const chainId = TRON_CHAIN_IDS[validNetwork];
    const { typedData, digest } = validateTronTypedData(input, chainId);
    return this.core.config.executor.run(async () => {
      const op = await this.signChainLocked(
        id,
        'tron',
        'signTypedData',
        { network: validNetwork, digest },
        tronTypedDataRequest(typedData),
        { network: validNetwork },
        async (wallet) => {
          assertNotSelfVerifying(typedData, tronToHex(wallet.address));
          await authorizeTypedData(this.core, {
            family: 'tron',
            chainId,
            network: validNetwork,
            walletAddress: wallet.address,
            idempotencyKey: id,
            digest,
            typedData
          });
        }
      );
      return projectTronOperation(op);
    });
  }

  getTronOperationLocal(id: string): Promise<TronOperation | null> {
    return this.core.config.executor.run(async () => {
      const op = await this.core.readChainOperation(id, 'tron');
      return op ? projectTronOperation(op) : null;
    });
  }

  refreshTronOperation(id: string, skip?: () => boolean): Promise<TronOperation | null> {
    return this.core.config.executor.run(async () => {
      const op = await this.core.readChainOperation(id, 'tron');
      if (!op) return null;
      return projectTronOperation(skip?.() ? op : await this.refreshChain(op));
    });
  }

  async resolveTronReconciliation(input: ResolveReconciliationInput): Promise<TronOperation> {
    const { idempotencyKey, txnId } = this.core.validateResolveInput(input);
    return this.core.config.executor.run(async () =>
      projectTronOperation(
        await this.resolveChainReconciliationInternal('tron', idempotencyKey, txnId)
      )
    );
  }

  cancelTron(idempotencyKey: string): Promise<TronOperation> {
    return this.cancelChain('tron', idempotencyKey).then(projectTronOperation);
  }

  getTronTransactionStatus(txnId: string, skip?: () => boolean): Promise<TransactionStatusView> {
    return this.transactionStatusByTxnId('tron', txnId, skip);
  }

  listTronOperations(options?: ListOperationsOptions): Promise<OperationPage<TronOperation>> {
    const { status, limit, offset } = parseListOptions(options);
    return this.core.config.executor.run(async () => {
      if (status === 'all')
        return this.core.listIndexedOperations('tron', offset, limit, (op) =>
          'family' in op && op.family === 'tron' ? projectTronOperation(op) : null
        );
      return this.core.listOpenOperations(offset, limit, (op) =>
        'family' in op && op.family === 'tron' ? projectTronOperation(op) : null
      );
    });
  }

  private async resolveChainReconciliationInternal(
    family: 'solana' | 'tron',
    id: string,
    txnId: string
  ): Promise<StoredChainOperation> {
    const op = await this.core.readChainOperation(id, family);
    if (!op) throw new WalletError('NOT_FOUND', 'Operation not found.', 404);
    const state = await this.core.load();
    await resolveNotBroadcast(
      op,
      txnId,
      () => this.chainTransactionStatus(state, op),
      () => this.core.now()
    );
    await this.core.writeOperation(op);
    return op;
  }

  private prepareSolanaTransferInternal(
    id: string,
    transfer: SolanaTransfer,
    submissionMode: SubmissionMode
  ): Promise<StoredChainOperation> {
    return this.prepareChainLocked(
      id,
      'solana',
      'transfer',
      { ...transfer },
      { network: transfer.network, transfer },
      submissionMode,
      (wallet) => {
        if (transfer.to === wallet.address)
          throw new WalletError('INVALID_ADDRESS', 'The recipient cannot be the sending wallet.');
        return {
          method: 'PrepareSolanaTransfer',
          params: {
            network: transfer.network,
            walletId: wallet.id,
            asset: transfer.asset === 'native' ? 'SOL' : transfer.asset,
            recipient: { address: transfer.to },
            amount: transfer.amount,
            mode: 'relayer'
          }
        };
      },
      (op) => {
        if (op.quote?.sponsored) return undefined;
        throw new WalletError(
          'SPONSORSHIP_REQUIRED',
          'This transfer is not sponsored. Enable the Solana fee payer for this project and network.',
          409
        );
      }
    );
  }

  private prepareTronTransferInternal(
    id: string,
    transfer: TronTransfer,
    limits: TronLimits,
    submissionMode: SubmissionMode
  ): Promise<StoredChainOperation> {
    const { maxQuotedFee, maxBurn } = limits;
    return this.prepareChainLocked(
      id,
      'tron',
      'transfer',
      { ...transfer, maxQuotedFee, maxBurn },
      { network: transfer.network, transfer, ...storedTronLimits(limits) },
      submissionMode,
      (wallet) => {
        if (transfer.to === wallet.address)
          throw new WalletError('INVALID_ADDRESS', 'The recipient cannot be the sending wallet.');
        if (transfer.asset === 'native')
          return {
            method: 'PrepareTronTransaction',
            params: {
              network: transfer.network,
              walletId: wallet.id,
              to: transfer.to,
              value: transfer.amount,
              mode: 'native',
              ...(maxBurn ? { maxBurn } : {})
            }
          };
        if (transfer.asset === wallet.address)
          throw new WalletError('INVALID_ADDRESS', 'The token contract cannot be the wallet.');
        return {
          method: 'PrepareTronContractCall',
          params: {
            network: transfer.network,
            walletId: wallet.id,
            contract: transfer.asset,
            method: 'transfer',
            args: [
              { type: 'address', value: transfer.to },
              { type: 'uint256', value: transfer.amount }
            ],
            mode: 'native',
            ...(maxBurn ? { maxBurn } : {})
          }
        };
      },
      (op) => this.selectTronFee(op)
    );
  }

  private prepareTronCallInternal(
    id: string,
    network: TronNetwork,
    target: NormalizedTronCall,
    limits: TronLimits,
    submissionMode: SubmissionMode
  ): Promise<StoredChainOperation> {
    const { maxQuotedFee, maxBurn } = limits;
    const to = target.call ? target.call.to : target.transaction.to;
    return this.prepareChainLocked(
      id,
      'tron',
      'call',
      { network, ...(target.call ?? target.transaction), maxQuotedFee, maxBurn },
      { network, ...target, ...storedTronLimits(limits) },
      submissionMode,
      (wallet) => {
        if (to === wallet.address)
          throw new WalletError('INVALID_CALL', 'Calls to the wallet itself are not allowed.');
        return target.call
          ? {
              method: 'PrepareTronContractCall',
              params: {
                network,
                walletId: wallet.id,
                contract: target.call.to,
                method: target.call.method,
                args: target.call.args,
                mode: 'native',
                ...(maxBurn ? { maxBurn } : {})
              }
            }
          : {
              method: 'PrepareTronTransaction',
              params: {
                network,
                walletId: wallet.id,
                ...target.transaction,
                mode: 'native',
                ...(maxBurn ? { maxBurn } : {})
              }
            };
      },
      (op) => this.selectTronFee(op)
    );
  }

  private selectTronFee(op: StoredChainOperation): FeeOption | undefined {
    const quote = op.quote!;
    if (op.maxBurn) {
      if (quote.maxBurn === undefined)
        throw new WalletError(
          'INVALID_RESPONSE',
          'WaaS did not confirm the maxBurn cap; nothing was sent.',
          502
        );
      if (BigInt(quote.maxBurn) > BigInt(op.maxBurn))
        throw new WalletError(
          'FEE_LIMIT_EXCEEDED',
          `The transaction can burn up to ${quote.maxBurn} sun, more than maxBurn.`,
          409
        );
    }
    if (quote.sponsored) return undefined;
    if (!op.maxQuotedFee)
      throw new WalletError(
        'SPONSORSHIP_REQUIRED',
        'Delegated resources do not cover this transaction. Delegate energy and bandwidth to the wallet, or set maxQuotedFee to pay in TRX.',
        409
      );
    const options = quote.feeOptions.filter(
      (option) => option.token.symbol === 'TRX' && option.token.type.toUpperCase() === 'NATIVE'
    );
    if (options.length !== 1 || options[0].value === '0')
      throw new WalletError('INVALID_RESPONSE', 'WaaS quoted no single TRX fee.', 502);
    if (BigInt(options[0].value) > BigInt(op.maxQuotedFee))
      throw new WalletError(
        'FEE_LIMIT_EXCEEDED',
        `The quoted fee of ${options[0].value} sun exceeds maxQuotedFee.`,
        409
      );
    return options[0];
  }

  private async prepareChainLocked(
    id: string,
    family: 'solana' | 'tron',
    kind: StoredChainOperation['kind'],
    input: Record<string, unknown>,
    stored: Partial<StoredChainOperation>,
    submissionMode: SubmissionMode,
    request: (wallet: RemoteWallet) => { method: string; params: Record<string, unknown> },
    selectFee: (op: StoredChainOperation) => FeeOption | undefined
  ): Promise<StoredChainOperation> {
    const { operation, hash } = await this.core.existingAny(
      id,
      kind,
      input,
      family,
      submissionMode
    );
    if (operation) return operation as StoredChainOperation;
    const state = await this.core.load();
    await this.core.ensure(state, [family]);
    const wallet = state.wallets[family]!;
    const { method, params } = request(wallet);
    const op: StoredChainOperation = {
      id,
      family,
      kind,
      inputHash: hash,
      createdAt: new Date(this.core.now()).toISOString(),
      status: 'preparing',
      submissionMode,
      submitted: false,
      ...stored
    };
    await this.core.writeOperation(op);
    try {
      op.quote = parseWaas(
        chainQuoteSchema,
        await this.core.activeCall(state, method, params, [family], {
          minLifetimeMs: this.core.prepareLifetimeMs()
        })
      );
      op.credentialId = state.credential!.credentialId;
      const fee = selectFee(op);
      if (fee) {
        op.fee = fee;
        op.feeIndex = op.quote.feeOptions.indexOf(fee);
      }
      op.reviewId = await this.core.computeReviewId({
        walletId: wallet.id,
        walletAddress: wallet.address,
        family,
        network: op.network,
        kind,
        inputHash: op.inputHash,
        txnId: op.quote.txnId,
        sponsored: op.quote.sponsored,
        fee: op.fee ?? null,
        ...(op.quote.maxBurn === undefined ? {} : { maxBurn: op.quote.maxBurn }),
        expiresAt: op.quote.expiresAt
      });
      op.status = 'quoted';
      await this.core.writeOperation(op);
      return op;
    } catch (error) {
      if (isTransientFailure(error)) {
        op.status = 'preparing';
        op.quote = undefined;
        op.reviewId = undefined;
        op.fee = undefined;
        op.feeIndex = undefined;
      } else {
        op.status = 'failed';
        op.error = (error as WalletError).code;
      }
      await this.core.writeOperation(op);
      throw error;
    }
  }

  /** Execute a quoted operation; `reviewId` is checked when given (`send*` omits it). */
  private async executeChainInternal(
    family: 'solana' | 'tron',
    id: string,
    kinds: readonly StoredChainOperation['kind'][],
    options: { reviewId?: string; onPrepared?: PreparedHook }
  ): Promise<StoredChainOperation> {
    const op = this.core.executable(await this.core.readChainOperation(id, family), kinds);
    if (options.reviewId !== undefined) assertReviewId(op, options.reviewId);
    if (op.status !== 'quoted' || !op.quote) return this.refreshChain(op);
    if (!op.quote.sponsored && !op.fee)
      throw new WalletError('SPONSORSHIP_REQUIRED', 'This transaction is not sponsored.', 409);
    const state = await this.core.load();
    const project = family === 'solana' ? projectSolanaOperation : projectTronOperation;
    const onPrepared = options.onPrepared;
    await this.core.submit(
      state,
      op,
      {
        txnId: op.quote.txnId,
        ...(op.fee ? { feeOption: { token: op.fee.token.symbol, index: op.feeIndex } } : {})
      },
      this.chainStatusSchema(family),
      () => this.chainTransactionStatus(state, op),
      onPrepared && (() => onPrepared(project(op)))
    );
    return op;
  }

  private async refreshChain(op: StoredChainOperation): Promise<StoredChainOperation> {
    if (await this.core.expireIfStale(op)) return op;
    if (!op.quote || !needsRefresh(op)) return op;
    const state = await this.core.load();
    await refreshStatus(op, () => this.chainTransactionStatus(state, op), this.core.now());
    await this.core.writeOperation(op);
    return op;
  }

  private chainStatusSchema(family: 'solana' | 'tron') {
    const valid = family === 'solana' ? isSolanaSignature : isTronTxid;
    return z.object({
      status: z.enum(['quoted', 'pending', 'executed', 'failed']),
      txnHash: z
        .string()
        .refine(valid)
        .optional()
        .or(z.literal('').transform(() => undefined))
    });
  }

  private async cancelChain(
    family: 'solana' | 'tron',
    idempotencyKey: string
  ): Promise<StoredChainOperation> {
    const id = validateIdempotencyKey(idempotencyKey);
    return this.core.config.executor.run(async () => {
      const op = await this.core.readChainOperation(id, family);
      if (!op || op.kind === 'sign' || op.kind === 'signTypedData')
        throw new WalletError('NOT_FOUND', 'Prepared transaction not found.', 404);
      await this.core.cancelOperation(op);
      return op;
    });
  }

  private async transactionStatusByTxnId(
    family: 'solana' | 'tron',
    txnId: string,
    skip?: () => boolean
  ): Promise<TransactionStatusView> {
    const id = validateTxnId(txnId);
    return this.core.config.executor.run(async () => {
      if (skip?.()) return { txnId: id, status: 'unknown' };
      const state = await this.core.load();
      return statusView(id, () =>
        this.core
          .statusCall(state, id)
          .then((raw) => parseWaas(this.chainStatusSchema(family), raw))
      );
    });
  }

  private async chainTransactionStatus(state: State, op: StoredChainOperation) {
    return parseWaas(
      this.chainStatusSchema(op.family),
      await this.core.activeCall(state, 'TransactionStatus', { txnId: op.quote!.txnId }, [
        op.family
      ])
    );
  }

  private async signChainLocked(
    id: string,
    family: 'solana' | 'tron',
    kind: 'sign' | 'signTypedData',
    input: Record<string, unknown>,
    request: ChainSignRequest,
    stored: Partial<StoredChainOperation> = {},
    authorize?: (wallet: RemoteWallet) => Promise<void>
  ): Promise<StoredChainOperation> {
    const { operation, hash } = await this.core.existingAny(id, kind, input, family, 'review');
    if (operation) return operation as StoredChainOperation;
    const state = await this.core.load();
    await this.core.ensure(state, [family]);
    await authorize?.(state.wallets[family]!);
    const op: StoredChainOperation = {
      id,
      family,
      kind,
      inputHash: hash,
      createdAt: new Date(this.core.now()).toISOString(),
      status: 'preparing',
      submissionMode: 'review',
      ...stored
    };
    await this.core.writeOperation(op);
    try {
      op.signature = await requestChainSignature(this.core, state, family, request);
      op.verified = true;
      op.status = 'signed';
    } catch (error) {
      if (isTransientFailure(error)) op.status = 'preparing';
      else {
        op.status = 'failed';
        op.error = (error as WalletError).code;
      }
      await this.core.writeOperation(op);
      throw error;
    }
    await this.core.writeOperation(op);
    return op;
  }
}
