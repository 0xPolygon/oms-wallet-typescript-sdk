'use client';

import { useCallback, useRef, useState } from 'react';

import type {
  OMSWallet,
  OMSWalletError,
  OMSWalletErrorCode,
  SendTransactionParams,
  SendTransactionResponse,
  TransactionStatusResponse,
  WalletClient
} from '@polygonlabs/oms-wallet';

import { useProvidedOMSWallet, useSessionSnapshot } from './context.js';
import { handled, refused } from './promises.js';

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
      error?: OMSWalletError;
      /** Reads the status again; never resends. */
      check: () => Promise<void>;
    };

export interface UseSendTransactionResult {
  /** The last transaction, while the wallet that sent it is active (`pending` shows for any). */
  state: SendTransactionState;
  /** `wallet.sendTransaction` of the core, tracked in `state`. */
  send: WalletClient['sendTransaction'];
  /** `wallet.callContract` of the core, tracked in `state`. */
  callContract: WalletClient['callContract'];
  /** Back to `idle`, also from `unknown`; does nothing while `pending`. */
  reset: () => void;
}

const idle: SendTransactionState = { status: 'idle' };

/** After these the transaction may still execute. Both carry `txnId`. */
const outcomeUnknown: ReadonlySet<OMSWalletErrorCode> = new Set([
  'OMS_TRANSACTION_EXECUTION_UNCONFIRMED',
  'OMS_TRANSACTION_STATUS_LOOKUP_FAILED'
]);

interface Run {
  omsWallet: OMSWallet;
  walletId: string | undefined;
  isPending: boolean;
  isFinal: boolean;
}

/** One transaction at a time: a call while the last one is `pending` or `unknown` is refused. */
export function useSendTransaction(): UseSendTransactionResult {
  const omsWallet = useProvidedOMSWallet();
  const walletId = useSessionSnapshot(omsWallet, () => omsWallet.wallet.activeWallet)?.id;
  const [held, setHeld] = useState<{ run: Run; state: SendTransactionState }>();
  // Another wallet, or another user of this tab, does not see it. A second send stays refused.
  const state =
    held?.run.omsWallet === omsWallet &&
    (held.state.status === 'pending' || held.run.walletId === walletId)
      ? held.state
      : idle;
  /** The send that owns `state`. */
  const latest = useRef<Run>(undefined);

  const track = useCallback(
    (submit: (prepared: (txnId: string) => void) => Promise<SendTransactionResponse>) => {
      if (latest.current?.isPending && latest.current.omsWallet === omsWallet) {
        return refused('A transaction is already being sent. Wait for it before sending another.');
      }
      const walletId = omsWallet.wallet.activeWallet?.id;
      if (
        latest.current?.omsWallet === omsWallet &&
        latest.current.walletId === walletId &&
        !latest.current.isFinal
      ) {
        return refused(
          'The last transaction may still execute. Call state.check() to read its status, or reset() to send another anyway.'
        );
      }
      const run: Run = {
        omsWallet,
        walletId,
        isPending: true,
        isFinal: false
      };
      latest.current = run;

      const show = (next: SendTransactionState) => {
        // A late status read must not undo a final outcome.
        if (latest.current !== run || run.isFinal) return;
        run.isFinal = next.status === 'succeeded' || next.status === 'failed';
        setHeld({ run, state: next });
      };
      const unknown = (txnId: string, error?: OMSWalletError): SendTransactionState => ({
        status: 'unknown',
        txnId,
        error,
        check: () =>
          handled(
            omsWallet.wallet.getTransactionStatus({ txnId }).then(
              (response) => show(outcome(txnId, response, error)),
              (lookupError: OMSWalletError) => {
                show(unknown(txnId, lookupError));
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
        return unknown(txnId, error);
      };

      show({ status: 'pending' });
      return handled(
        submit((txnId) => show({ status: 'pending', txnId })).then(
          (response) => {
            run.isPending = false;
            show(outcome(response.txnId, response));
            return response;
          },
          (error: OMSWalletError) => {
            run.isPending = false;
            show(
              outcomeUnknown.has(error.code)
                ? unknown(error.txnId as string, error)
                : { status: 'failed', error }
            );
            throw error;
          }
        )
      );
    },
    [omsWallet]
  );

  const send = useCallback(
    (params: SendTransactionParams) =>
      track((prepared) =>
        omsWallet.wallet.sendTransaction({
          ...params,
          onPrepared: async (txnId) => {
            prepared(txnId);
            await params.onPrepared?.(txnId);
          }
        })
      ),
    [omsWallet, track]
  ) as WalletClient['sendTransaction'];
  const callContract = useCallback(
    (params: Parameters<WalletClient['callContract']>[0]) =>
      track(() => omsWallet.wallet.callContract(params)),
    [omsWallet, track]
  );
  const reset = useCallback(() => {
    if (latest.current?.isPending) return;
    latest.current = undefined;
    setHeld(undefined);
  }, []);

  return { state, send, callContract, reset };
}
