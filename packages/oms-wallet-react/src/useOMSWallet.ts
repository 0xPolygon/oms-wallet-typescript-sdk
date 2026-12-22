'use client';

import { useSyncExternalStore } from 'react';

import type {
  OMSWallet,
  OMSWalletError,
  OMSWalletSession,
  PendingWalletSelection,
  WalletAccount
} from '@polygonlabs/oms-wallet';

import { useProvidedOMSWallet, useSessionSnapshot } from './context.js';
import { redirectInProgress, redirectStore } from './redirect.js';

export type UseOMSWalletResult = {
  /** The client, for every call the hooks do not wrap, such as `omsWallet.wallet.signOut()`. */
  omsWallet: OMSWallet;
  /** Why a redirect sign-in did not complete, for example `OMS_SIGN_IN_CANCELLED`. */
  redirectError: OMSWalletError | undefined;
  /** Set after a redirect sign-in with `walletSelection: 'manual'`: choose a wallet with it. */
  pendingWalletSelection: PendingWalletSelection | undefined;
  /** Clears `redirectError` and `pendingWalletSelection`. */
  dismissRedirect: () => void;
} & (
  | { status: 'signedIn'; wallet: WalletAccount; session: OMSWalletSession }
  // Two members, so that returning early on each narrows a destructured `wallet`.
  /** `loading` while a redirect sign-in may still complete. */
  | { status: 'loading'; wallet: undefined; session: undefined }
  | { status: 'signedOut'; wallet: undefined; session: undefined }
);

/** The sign-in state; render by `status`. Changes made in other tabs arrive too. */
export function useOMSWallet(): UseOMSWalletResult {
  const omsWallet = useProvidedOMSWallet();
  const wallet = useSessionSnapshot(omsWallet, () => omsWallet.wallet.activeWallet);
  const session = useSessionSnapshot(omsWallet, () => omsWallet.wallet.session);
  const store = redirectStore(omsWallet.wallet);
  const redirect = useSyncExternalStore(store.subscribe, store.get, () => redirectInProgress);

  const result = {
    omsWallet,
    redirectError: redirect.error,
    pendingWalletSelection: wallet ? undefined : redirect.pendingWalletSelection,
    dismissRedirect: store.dismiss
  };
  return wallet && session
    ? { ...result, status: 'signedIn', wallet, session }
    : {
        ...result,
        status: redirect.done ? 'signedOut' : 'loading',
        wallet: undefined,
        session: undefined
      };
}
