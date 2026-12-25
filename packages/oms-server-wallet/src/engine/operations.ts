import type { z } from 'zod';

import type { RemoteWallet } from '../protocol.js';
import type { TransactionStatus } from '../settlement.js';
import type { State, StoredOperationRecord } from '../state.js';
import type {
  ListOperationsOptions,
  NetworkFamily,
  OperationPage,
  ResolveReconciliationInput,
  TransactionStatusView,
  WalletOperation
} from '../types.js';
import type { EngineCore } from './core.js';
import type { PreparedHook } from './inputs.js';

import { WalletError } from '../errors.js';
import { refreshStatus, resolveNotBroadcast, statusView } from '../settlement.js';
import { parseWaas } from '../validation.js';
import {
  assertReviewId,
  isTransientFailure,
  needsRefresh,
  PUBLIC_TX_KINDS,
  validateIdempotencyKey,
  validateReviewId,
  validateTxnId
} from './inputs.js';
import { parseListOptions } from './projection.js';

/** What one network family does its own way; `Operations` holds everything else. */
export interface Family<Op extends StoredOperationRecord, View extends WalletOperation> {
  readonly name: NetworkFamily;
  readonly quoteSchema: z.ZodType<NonNullable<Op['quote']>>;
  /** The answer of `TransactionStatus` and `Execute`. */
  readonly statusSchema: z.ZodType<TransactionStatus>;
  /** A record of this family that its public API must neither show nor change. */
  hidden?(op: Op): boolean;
  project(op: Op): View;
  /** The family's part of what a `reviewId` commits to. */
  reviewed(op: Op, wallet: RemoteWallet): Record<string, unknown>;
  /** Refuses a quoted operation that may not be sent, before anything is journaled. */
  beforeExecute?(op: Op, skipGate?: boolean): Promise<void>;
}

/** The lifecycle of one family's stored operations. */
export class Operations<Op extends StoredOperationRecord, View extends WalletOperation> {
  constructor(
    private readonly core: EngineCore,
    private readonly family: Family<Op, View>
  ) {}

  private owns(op: StoredOperationRecord): op is Op {
    return ('family' in op ? op.family : 'evm') === this.family.name;
  }

  private visible(op: StoredOperationRecord): op is Op {
    return this.owns(op) && !this.family.hidden?.(op);
  }

  /** The family's record, hidden from its public API or not. */
  async read(id: string): Promise<Op | null> {
    const op = await this.core.readOperation(id);
    return op && this.owns(op) ? op : null;
  }

  private async readVisible(id: string): Promise<Op | null> {
    const op = await this.core.readOperation(id);
    return op && this.visible(op) ? op : null;
  }

  get(id: string): Promise<View | null> {
    return this.core.config.executor.run(async () => {
      const op = await this.readVisible(id);
      return op ? this.family.project(op) : null;
    });
  }

  /** `skip` lets an abandoned wait return the stored view without a remote call once queued. */
  refresh(id: string, skip?: () => boolean): Promise<View | null> {
    return this.core.config.executor.run(async () => {
      const op = await this.readVisible(id);
      if (!op) return null;
      return this.family.project(skip?.() ? op : await this.settle(op));
    });
  }

  async cancel(idempotencyKey: string): Promise<View> {
    const id = validateIdempotencyKey(idempotencyKey);
    return this.core.config.executor.run(async () => {
      const op = await this.readVisible(id);
      if (!op || !PUBLIC_TX_KINDS.includes(op.kind))
        throw new WalletError('NOT_FOUND', 'Prepared transaction not found.', 404);
      await this.core.cancelOperation(op);
      return this.family.project(op);
    });
  }

  async resolve(input: ResolveReconciliationInput): Promise<View> {
    const { idempotencyKey, txnId } = this.core.validateResolveInput(input);
    return this.core.config.executor.run(async () =>
      this.family.project(await this.resolveLocked(await this.readVisible(idempotencyKey), txnId))
    );
  }

  /** Settle an operation the operator has confirmed was never broadcast. */
  async resolveLocked(op: Op | null, txnId: string): Promise<Op> {
    if (!op) throw new WalletError('NOT_FOUND', 'Operation not found.', 404);
    const state = await this.core.load();
    await resolveNotBroadcast(
      op,
      txnId,
      () => this.status(state, op),
      () => this.core.now()
    );
    await this.core.writeOperation(op);
    return op;
  }

  async transactionStatus(txnId: string, skip?: () => boolean): Promise<TransactionStatusView> {
    const id = validateTxnId(txnId);
    return this.core.config.executor.run(async () => {
      if (skip?.()) return { txnId: id, status: 'unknown' };
      const state = await this.core.load();
      return statusView(id, () =>
        this.core.statusCall(state, id).then((raw) => parseWaas(this.family.statusSchema, raw))
      );
    });
  }

  list(options?: ListOperationsOptions): Promise<OperationPage<View>> {
    const { status, limit, offset } = parseListOptions(options);
    const project = (op: StoredOperationRecord) =>
      this.visible(op) ? this.family.project(op) : null;
    return this.core.config.executor.run(async () => {
      if (status === 'all')
        return this.core.listIndexedOperations(this.family.name, offset, limit, project);
      return this.core.listOpenOperations(offset, limit, project);
    });
  }

  /** Bring a stored operation up to date with what has happened since it was written. */
  async settle(op: Op): Promise<Op> {
    if (await this.core.expireIfStale(op)) return op;
    if (!op.quote || !needsRefresh(op)) return op;
    const state = await this.core.load();
    await refreshStatus(op, () => this.status(state, op), this.core.now());
    await this.core.writeOperation(op);
    return op;
  }

  async execute(idempotencyKey: string, reviewId: string): Promise<View> {
    const id = validateIdempotencyKey(idempotencyKey);
    const rev = validateReviewId(reviewId);
    return this.core.config.executor.run(async () =>
      this.family.project(await this.executeLocked(id, PUBLIC_TX_KINDS, { reviewId: rev }))
    );
  }

  /**
   * Execute a quoted operation. `reviewId` is checked when given; `send*` executes the operation
   * it prepared itself.
   */
  async executeLocked(
    id: string,
    kinds: readonly StoredOperationRecord['kind'][],
    options: { reviewId?: string; onPrepared?: PreparedHook; skipGate?: boolean } = {}
  ): Promise<Op> {
    const op = this.core.executable(await this.read(id), kinds);
    if (options.reviewId !== undefined) assertReviewId(op, options.reviewId);
    if (op.status !== 'quoted' || !op.quote) return this.settle(op);
    await this.family.beforeExecute?.(op, options.skipGate);
    const state = await this.core.load();
    const onPrepared = options.onPrepared;
    await this.core.submit(
      state,
      op,
      {
        txnId: op.quote.txnId,
        ...('fee' in op && op.fee
          ? { feeOption: { token: op.fee.token.symbol, index: op.feeIndex } }
          : {})
      },
      this.family.statusSchema,
      () => this.status(state, op),
      onPrepared && (() => onPrepared(this.family.project(op)))
    );
    return op;
  }

  /**
   * Quote a new transaction: record it `preparing`, then add the quote, whatever `accept` takes
   * from it, and the `reviewId`.
   */
  async quote(
    op: Op,
    state: State,
    request: { method: string; params: Record<string, unknown> },
    accept: (op: Op) => void
  ): Promise<Op> {
    await this.core.writeOperation(op);
    await this.attempt(op, async () => {
      const quote = parseWaas(
        this.family.quoteSchema,
        await this.core.activeCall(state, request.method, request.params, [this.family.name], {
          minLifetimeMs: this.core.prepareLifetimeMs()
        })
      );
      op.quote = quote;
      op.credentialId = state.credential!.credentialId;
      accept(op);
      const wallet = state.wallets[this.family.name]!;
      op.reviewId = await this.core.computeReviewId({
        walletId: wallet.id,
        family: this.family.name,
        kind: op.kind,
        inputHash: op.inputHash,
        txnId: quote.txnId,
        sponsored: quote.sponsored,
        expiresAt: quote.expiresAt,
        ...this.family.reviewed(op, wallet)
      });
      op.status = 'quoted';
      await this.core.writeOperation(op);
    });
    return op;
  }

  /** Record a new signature operation `preparing`, then add the verified signature. */
  async sign(op: Op, signature: () => Promise<string>): Promise<Op> {
    await this.core.writeOperation(op);
    await this.attempt(op, async () => {
      op.signature = await signature();
      op.verified = true;
      op.status = 'signed';
    });
    await this.core.writeOperation(op);
    return op;
  }

  /**
   * Run the request that completes a `preparing` operation. A transient failure leaves it
   * `preparing`, holding nothing of the request, so repeating the key runs it again; any other
   * failure is final. Either outcome is written before the error reaches the caller.
   */
  private async attempt(op: Op, request: () => Promise<void>): Promise<void> {
    try {
      await request();
    } catch (error) {
      const record: StoredOperationRecord = op;
      record.signature = undefined;
      record.verified = undefined;
      if (isTransientFailure(error)) {
        record.status = 'preparing';
        record.quote = undefined;
        record.reviewId = undefined;
        if ('family' in record) {
          record.fee = undefined;
          record.feeIndex = undefined;
        }
      } else {
        record.status = 'failed';
        record.error = (error as WalletError).code;
      }
      await this.core.writeOperation(record);
      throw error;
    }
  }

  private async status(state: State, op: Op): Promise<TransactionStatus> {
    return parseWaas(
      this.family.statusSchema,
      await this.core.activeCall(state, 'TransactionStatus', { txnId: op.quote!.txnId }, [
        this.family.name
      ])
    );
  }
}
