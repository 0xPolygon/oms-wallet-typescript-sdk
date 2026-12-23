'use client';

import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';

import type {
  OMSWalletError,
  SendTransactionParams,
  TransactionStatusResponse,
  WalletClient
} from '@polygonlabs/oms-wallet';

import { useProvidedOMSWallet, useSessionSnapshot } from './context.js';
import { idle, sendStore } from './sendStore.js';

export type SendTransactionState =
  | { status: 'idle' }
  /** `txnId` is known once a `send` is prepared. */
  | { status: 'pending'; txnId?: string }
  | { status: 'succeeded'; txnId: string; txnHash: string }
  /** With `response` it failed on chain; with `error` nothing was submitted. */
  | {
      status: 'failed';
      error?: OMSWalletError;
      txnId?: string;
      response?: TransactionStatusResponse;
    }
  /** It may still execute: do not send it again. */
  | {
      status: 'unknown';
      txnId: string;
      /** Set once the transaction is on its way to the chain. */
      txnHash?: string;
      error?: OMSWalletError;
      /** Reads the status again; never resends. */
      check: () => Promise<void>;
    };

export interface UseSendTransactionResult {
  /**
   * The last transaction this hook sent, while the wallet that sent it is active (`pending` shows for
   * any). It also shows one that was unfinished when the component that sent it unmounted.
   */
  state: SendTransactionState;
  /** `wallet.sendTransaction` of the core, tracked in `state`. */
  send: WalletClient['sendTransaction'];
  /** `wallet.callContract` of the core, tracked in `state`. */
  callContract: WalletClient['callContract'];
  /** Back to `idle`, also from `unknown`; does nothing while `pending`. */
  reset: () => void;
}

/** `params`, with the transaction ID also reported to the hook. */
function reportingId<P extends Pick<SendTransactionParams, 'onPrepared'>>(
  params: P,
  prepared: (txnId: string) => void
): P {
  return {
    ...params,
    onPrepared: async (txnId: string) => {
      prepared(txnId);
      await params.onPrepared?.(txnId);
    }
  };
}

/**
 * One transaction at a time for each wallet client, across components: a call is refused while one is
 * `pending`, or while the wallet's last one is `unknown`. Reloading the page forgets this.
 */
export function useSendTransaction(): UseSendTransactionResult {
  const omsWallet = useProvidedOMSWallet();
  // Render again when the active wallet changes: `store.get` reads it.
  useSessionSnapshot(omsWallet, () => omsWallet.wallet.activeWallet);
  const store = sendStore(omsWallet.wallet);
  const [owner] = useState(() => ({}));
  const state = useSyncExternalStore(
    store.subscribe,
    () => store.get(owner),
    () => idle
  );
  useEffect(() => () => store.leave(owner), [store, owner]);

  const send = useCallback(
    (params: SendTransactionParams) =>
      store.track(owner, (prepared) =>
        omsWallet.wallet.sendTransaction(reportingId(params, prepared))
      ),
    [omsWallet, store, owner]
  ) as WalletClient['sendTransaction'];
  const callContract = useCallback(
    (params: Parameters<WalletClient['callContract']>[0]) =>
      store.track(owner, (prepared) =>
        omsWallet.wallet.callContract(reportingId(params, prepared))
      ),
    [omsWallet, store, owner]
  );
  const reset = useCallback(() => store.reset(owner), [store, owner]);

  return { state, send, callContract, reset };
}
