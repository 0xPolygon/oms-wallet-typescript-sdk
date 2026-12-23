import type { RecoveryTransaction } from './authorization.js';
import type { WalletEngineConfig } from './engine/core.js';
import type { CoordinatorGate } from './internal/swapsBridge.js';
import type { StoredEvmOperation, StoredOperationRecord } from './state.js';
import type { EvmTransfer } from './types.js';

import { requireRecoveryPermit } from './authorization.js';
import { ChainEngine } from './engine/chain.js';
import { EngineCore } from './engine/core.js';
import { EvmEngine } from './engine/evm.js';
import { OPEN_STATUSES } from './engine/inputs.js';

export { parseAmount } from './engine/inputs.js';

/**
 * Internal wallet engine: one `EngineCore` (identity state, credential, operation store) shared by
 * the EVM and Solana/Tron engines, plus the locked primitives given to the Trails coordinator.
 */
export class WalletEngine {
  readonly core: EngineCore;
  readonly evm: EvmEngine;
  readonly chain: ChainEngine;

  constructor(config: WalletEngineConfig) {
    this.core = new EngineCore(config);
    this.evm = new EvmEngine(this.core);
    this.chain = new ChainEngine(this.core);
  }

  /** Attach the swaps debit gate before exposing any public wallet facade. */
  attachGate(gate: CoordinatorGate): void {
    this.core.gate = gate;
  }

  /**
   * What the swaps coordinator may do with the wallet. Only `runLocked` takes the identity lock;
   * every other method is for a caller already holding it.
   */
  lockedPrimitives() {
    return {
      namespace: this.core.config.namespace,
      runLocked: <T>(task: () => Promise<T>) => this.core.config.executor.run(task),
      inspectLocked: async () => {
        const state = await this.core.load();
        return {
          wallet: state.wallets.evm,
          disabled: state.disabled,
          // Only a credential that can still execute what it prepared.
          credentialId: this.core.credentialValid(state, 0)
            ? state.credential?.credentialId
            : undefined,
          storedCredentialId: state.credential?.credentialId
        };
      },
      markSwapsCoordinatedLocked: async () => {
        const state = await this.core.load();
        if (!state.swapsCoordinated) {
          state.swapsCoordinated = true;
          await this.core.save(state);
        }
      },
      /**
       * Store copies of a swap's internal operations that this wallet store lacks (an in-memory
       * handle, or another worker's store), so they can be refreshed by `txnId`.
       */
      adoptEvmOperationsLocked: async (ops: readonly StoredEvmOperation[]) => {
        for (const op of ops) {
          const local = await this.core.readEvmOperation(op.id);
          // The swap record's copy wins only when it shows more progress, for example another
          // process journaled, observed pending, or executed the submission this store lacks.
          if (
            !local ||
            operationProgress(op) > operationProgress(local) ||
            supersedesUnsent(op, local) ||
            (op.status === 'executed' &&
              local.status === 'executed' &&
              !!op.txnHash &&
              !local.txnHash)
          )
            await this.core.writeOperation(op);
        }
      },
      resolveEvmReconciliationLocked: async (id: string, txnId: string) =>
        this.evm.operations.resolveLocked(await this.evm.operations.read(id), txnId),
      readEvmOperationsLocked: async (ids: readonly string[]) => {
        const out: StoredEvmOperation[] = [];
        for (const id of new Set(ids)) {
          const op = await this.core.readEvmOperation(id);
          if (op) out.push(op);
        }
        return out;
      },
      listOpenEvmOperationsLocked: async () => {
        const out: StoredEvmOperation[] = [];
        const stale: string[] = [];
        for (const id of await this.core.openOperationIds()) {
          const op = await this.core.readOperation(id);
          // A missing record is an orphan from a crash before its first write; prune it too.
          if (!op || !OPEN_STATUSES.has(op.status)) stale.push(id);
          else if (!('family' in op)) out.push(op);
        }
        await this.core.pruneOpenOperations(stale);
        return out;
      },
      refreshEvmOperationLocked: async (id: string) => {
        const op = await this.core.readEvmOperation(id);
        return op ? this.evm.operations.settle(op) : null;
      },
      prepareEvmTransferLocked: (
        id: string,
        transfer: EvmTransfer,
        options: { allowSwapsPrefix: true; skipGate: true }
      ) => this.evm.prepareEvmTransferInternal(id, transfer, 'immediate', options),
      executeEvmOperationLocked: (
        id: string,
        kinds: readonly ('transfer' | 'call' | 'deployment' | 'recovery')[],
        options: { skipGate: true }
      ) => this.evm.operations.executeLocked(id, kinds, options),
      /** Run `task` with `observe` told of every operation record before the store has it. */
      mirroredLocked: <T>(
        observe: (op: StoredOperationRecord) => Promise<void>,
        task: () => Promise<T>
      ) => this.core.mirrored(observe, task),
      prepareDeploymentLocked: (id: string, chainId: number) =>
        this.evm.prepareInternalEvm(id, chainId, 'deployment'),
      prepareRecoveryLocked: (id: string, transaction: RecoveryTransaction) => {
        requireRecoveryPermit(transaction);
        return this.evm.prepareInternalEvm(id, transaction.chainId, 'recovery', transaction);
      },
      signEvmTypedDataLocked: (
        id: string,
        chainId: number,
        typedData: unknown,
        options: { allowSwapsPrefix: true }
      ) => this.evm.signEvmTypedDataInternal(id, chainId, typedData, options)
    };
  }
}

export type LockedEnginePrimitives = ReturnType<WalletEngine['lockedPrimitives']>;

/**
 * Whether `op` holds another worker's quote under the ID of a local attempt that ended unsent, such
 * as a slower prepare refused after that worker's succeeded.
 */
function supersedesUnsent(op: StoredEvmOperation, local: StoredEvmOperation): boolean {
  return (
    !local.submitted &&
    (local.status === 'failed' || local.status === 'expired') &&
    !!op.quote &&
    op.quote.txnId !== local.quote?.txnId
  );
}

/** How far an operation has got: preparing, quoted, submitting, unknown, pending, settled. */
function operationProgress(op: StoredEvmOperation): number {
  switch (op.status) {
    case 'preparing':
      return 0;
    case 'quoted':
      return 1;
    case 'submitting':
      return 2;
    case 'unknown':
      return 3;
    case 'pending':
      return 4;
    default:
      return 5;
  }
}
