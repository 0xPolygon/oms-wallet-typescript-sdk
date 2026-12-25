import type {
  OMSWallet,
  OMSWalletSession,
  OMSWalletSessionChangeListener,
  WalletAccount
} from '@polygonlabs/oms-wallet';

import { createElement, type ReactNode } from 'react';
import { vi, type Mock } from 'vitest';

import { OMSWalletProvider } from '../src/index.js';

export const alice: WalletAccount = {
  id: 'wallet-a',
  type: 'ethereum',
  address: '0x1111111111111111111111111111111111111111',
  keyOrigin: 'enclave'
};
export const bob: WalletAccount = {
  ...alice,
  id: 'wallet-b',
  address: '0x2222222222222222222222222222222222222222'
};
export const solana: WalletAccount = { ...alice, id: 'wallet-s', type: 'solana', address: 'So1' };

type Call =
  | 'completeOidcRedirectAuth'
  | 'startEmailAuth'
  | 'completeEmailAuth'
  | 'sendTransaction'
  | 'callContract'
  | 'getTransactionStatus';

interface FakeOMSWallet {
  client: OMSWallet;
  wallet: Record<Call, Mock>;
  indexer: { getBalances: Mock };
  activate: (next: WalletAccount | undefined) => void;
  wrapper: (props: { children?: ReactNode }) => ReactNode;
}

/** The part of the public `OMSWallet` interface the hooks call. */
export function fakeOMSWallet(initial?: WalletAccount): FakeOMSWallet {
  const listeners = new Set<OMSWalletSessionChangeListener>();
  const session: OMSWalletSession = {
    expiresAt: '2030-01-01T00:00:00Z',
    auth: { type: 'email', email: 'a@example.com' }
  };
  const wallet = {
    activeWallet: initial as WalletAccount | undefined,
    session: initial ? session : (undefined as OMSWalletSession | undefined),
    onSessionChange: (listener: OMSWalletSessionChangeListener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    completeOidcRedirectAuth: vi.fn(async (): Promise<unknown> => undefined),
    startEmailAuth: vi.fn(async () => {}),
    completeEmailAuth: vi.fn(async (): Promise<unknown> => ({})),
    sendTransaction: vi.fn(),
    callContract: vi.fn(),
    getTransactionStatus: vi.fn()
  };
  const indexer = { getBalances: vi.fn() };
  const activate = (next: WalletAccount | undefined) => {
    wallet.activeWallet = next;
    wallet.session = next ? session : undefined;
    for (const listener of listeners) {
      listener(
        next
          ? { reason: 'signedIn', activeWallet: next, session }
          : { reason: 'signedOut', activeWallet: undefined, session: undefined }
      );
    }
  };
  const client = { wallet, indexer } as unknown as OMSWallet;
  const wrapper = ({ children }: { children?: ReactNode }) =>
    createElement(OMSWalletProvider, { client }, children);

  return { client, wallet, indexer, activate, wrapper };
}

/** A promise settled by the test. */
export function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}
