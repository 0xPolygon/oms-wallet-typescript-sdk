'use client';

import { createContext, useCallback, useContext, useSyncExternalStore } from 'react';

import type { OMSWallet, WalletAccount } from '@polygonlabs/oms-wallet';

export const OMSWalletContext = createContext<OMSWallet | undefined>(undefined);

export function useProvidedOMSWallet(): OMSWallet {
  const omsWallet = useContext(OMSWalletContext);
  if (!omsWallet) throw new Error('useOMSWallet must be used inside <OMSWalletProvider>.');
  return omsWallet;
}

/** The server, and the hydrating render, know of no session. */
const signedOut = () => undefined;

/** A value of the core's session snapshot, read again after every session change. */
export function useSessionSnapshot<T extends WalletAccount | object>(
  omsWallet: OMSWallet,
  read: () => T | undefined
): T | undefined {
  const subscribe = useCallback(
    (onChange: () => void) => omsWallet.wallet.onSessionChange(onChange),
    [omsWallet]
  );
  return useSyncExternalStore<T | undefined>(subscribe, read, signedOut);
}
