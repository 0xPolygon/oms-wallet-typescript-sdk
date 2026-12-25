import type {
  OMSWalletError,
  OMSWalletErrorCode,
  SendTransactionResponse,
  TransactionStatusResponse,
  WalletClient
} from '@polygonlabs/oms-wallet';

import type { SendTransactionState } from './useSendTransaction.js';

import { handled, refused } from './promises.js';

export const idle: SendTransactionState = { status: 'idle' };

/** After these the transaction may still execute. Both carry `txnId`. */
const outcomeUnknown: ReadonlySet<OMSWalletErrorCode> = new Set([
  'OMS_TRANSACTION_EXECUTION_UNCONFIRMED',
  'OMS_TRANSACTION_STATUS_LOOKUP_FAILED'
]);

interface Run {
  walletId: string | undefined;
  /** The hook that sent it, until it unmounts. */
  owner: object | undefined;
  state: SendTransactionState;
}

export type SendStore = ReturnType<typeof createSendStore>;

/** Per wallet client, so neither a remount nor a second hook can send past an unknown outcome. */
const stores = new WeakMap<WalletClient, SendStore>();

export function sendStore(wallet: WalletClient): SendStore {
  let store = stores.get(wallet);
  if (!store) stores.set(wallet, (store = createSendStore(wallet)));
  return store;
}

const isFinal = ({ state }: Run) => state.status === 'succeeded' || state.status === 'failed';

function createSendStore(wallet: WalletClient) {
  /** The last transaction of each wallet. */
  const runs = new Map<string | undefined, Run>();
  let pending: Run | undefined;
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of listeners) listener();
  };

  /** What a hook shows: its own transaction, or one whose hook is gone. */
  const visible = (owner: object) => {
    const run = pending ?? runs.get(wallet.activeWallet?.id);
    return run && (run.owner ?? owner) === owner ? run : undefined;
  };

  return {
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    get: (owner: object) => visible(owner)?.state ?? idle,
    reset: (owner: object) => {
      const run = visible(owner);
      if (!run || run === pending) return;
      runs.delete(run.walletId);
      notify();
    },
    /** The hook unmounted: another one takes over a transaction that is not final. */
    leave: (owner: object) => {
      for (const [walletId, run] of runs) {
        if (run.owner !== owner) continue;
        run.owner = undefined;
        if (isFinal(run)) runs.delete(walletId);
      }
      notify();
    },
    track: (
      owner: object,
      submit: (prepared: (txnId: string) => void) => Promise<SendTransactionResponse>
    ) => {
      if (pending) {
        return refused('A transaction is already being sent. Wait for it before sending another.');
      }
      const walletId = wallet.activeWallet?.id;
      const last = runs.get(walletId);
      if (last && !isFinal(last)) {
        return refused(
          'The last transaction may still execute. Call state.check() to read its status, or reset() to send another anyway, in the component that sent it.'
        );
      }
      const run: Run = { walletId, owner, state: { status: 'pending' } };
      runs.set(walletId, run);
      pending = run;
      notify();

      const show = (next: SendTransactionState) => {
        // A late status read must not undo a final outcome.
        if (runs.get(walletId) !== run || isFinal(run)) return;
        run.state = next;
        notify();
      };
      const unknown = (
        txnId: string,
        error?: OMSWalletError,
        txnHash?: string
      ): SendTransactionState => ({
        status: 'unknown',
        txnId,
        txnHash,
        error,
        check: () =>
          handled(
            wallet.getTransactionStatus({ txnId }).then(
              (response) => show(outcome(txnId, response, error)),
              (lookupError: OMSWalletError) => {
                show(unknown(txnId, lookupError, txnHash));
                throw lookupError;
              }
            )
          )
      });
      const outcome = (
        txnId: string,
        response: TransactionStatusResponse,
        error?: OMSWalletError
      ): SendTransactionState => {
        if (response.status === 'failed') return { status: 'failed', txnId, response };
        if (response.status === 'executed' && response.txnHash) {
          return { status: 'succeeded', txnId, txnHash: response.txnHash };
        }
        return unknown(txnId, error, response.txnHash);
      };

      return handled(
        submit((txnId) => show({ status: 'pending', txnId })).then(
          (response) => {
            pending = undefined;
            show(outcome(response.txnId, response));
            return response;
          },
          (error: OMSWalletError) => {
            pending = undefined;
            show(
              outcomeUnknown.has(error.code)
                ? unknown(error.txnId as string, error)
                : { status: 'failed', error }
            );
            throw error;
          }
        )
      );
    }
  };
}
