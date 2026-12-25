import type { OMSWalletError, PendingWalletSelection, WalletClient } from '@polygonlabs/oms-wallet';

/** What completing a redirect sign-in on this page load has produced so far. */
export interface Redirect {
  done: boolean;
  error?: OMSWalletError;
  pendingWalletSelection?: PendingWalletSelection;
}

export const redirectInProgress: Redirect = { done: false };

export type RedirectStore = ReturnType<typeof createRedirectStore>;

/** The failures of a choice that say the selection's session is gone. */
const endedSelectionCodes = new Set([
  'OMS_WALLET_SELECTION_STALE',
  'OMS_SESSION_MISSING',
  'OMS_SESSION_EXPIRED'
]);

/** `selection`, calling `drop` when a choice fails because its session is gone. */
function droppedWhenEnded(
  selection: PendingWalletSelection,
  drop: () => void
): PendingWalletSelection {
  const watched =
    <Args extends unknown[], Result>(choose: (...args: Args) => Promise<Result>) =>
    async (...args: Args): Promise<Result> => {
      try {
        return await choose(...args);
      } catch (error) {
        if (endedSelectionCodes.has((error as OMSWalletError).code)) drop();
        throw error;
      }
    };
  return {
    ...selection,
    selectWallet: watched(selection.selectWallet),
    createAndSelectWallet: watched(selection.createAndSelectWallet),
    claimAndSelectWallet: watched(selection.claimAndSelectWallet)
  };
}

/** Per wallet client, so a remount or a second provider never completes a redirect again. */
const stores = new WeakMap<WalletClient, RedirectStore>();

export function redirectStore(wallet: WalletClient): RedirectStore {
  let store = stores.get(wallet);
  if (!store) stores.set(wallet, (store = createRedirectStore(wallet)));
  return store;
}

function createRedirectStore(wallet: WalletClient) {
  let state = redirectInProgress;
  let started = false;
  const listeners = new Set<() => void>();
  const set = (next: Redirect) => {
    state = next;
    for (const listener of listeners) listener();
  };
  // `done` is kept: dismissing does not end a sign-in that is still completing.
  const dismiss = () => set({ done: state.done });
  const settle = (next: Redirect) => {
    set(next);
    if (!next.error && !next.pendingWalletSelection) return;
    // A wallet made active later supersedes what the redirect returned.
    const stop = wallet.onSessionChange((event) => {
      if (!event.activeWallet) return;
      stop();
      dismiss();
    });
  };

  return {
    get: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    dismiss,
    complete: () => {
      if (started) return;
      started = true;
      void wallet.completeOidcRedirectAuth().then(
        (result) =>
          settle({
            done: true,
            pendingWalletSelection:
              result && 'selectWallet' in result ? droppedWhenEnded(result, dismiss) : undefined
          }),
        (error: OMSWalletError) => settle({ done: true, error })
      );
    }
  };
}
