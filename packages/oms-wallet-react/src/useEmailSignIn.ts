'use client';

import { useCallback, useRef, useState } from 'react';

import type {
  OMSWallet,
  OMSWalletError,
  OMSWalletErrorCode,
  StartEmailAuthParams,
  WalletClient
} from '@polygonlabs/oms-wallet';

import { useProvidedOMSWallet } from './context.js';
import { handled, refused } from './promises.js';

export interface UseEmailSignInResult {
  /** `email`: call `start`. `code`: a code was emailed, call `complete`. */
  step: 'email' | 'code';
  isPending: boolean;
  /** The last failure; show `error.message`. A wrong code can be entered again. */
  error: OMSWalletError | undefined;
  /** Emails a code. */
  start: (params: StartEmailAuthParams) => Promise<void>;
  /** Signs in with the emailed code. */
  complete: WalletClient['completeEmailAuth'];
  /** Goes back to `email`, ignoring a request still in flight. */
  reset: () => void;
}

type State = Pick<UseEmailSignInResult, 'step' | 'isPending' | 'error'>;

const initial: State = { step: 'email', isPending: false, error: undefined };

/** The core no longer holds the sign-in after these, so only a new code can help. */
const attemptEnded: ReadonlySet<OMSWalletErrorCode> = new Set([
  'OMS_CODE_EXPIRED',
  'OMS_SESSION_MISSING',
  'OMS_AUTH_COMMITMENT_CONSUMED',
  'OMS_ATTESTATION_VERIFICATION_FAILED',
  // The code was accepted and the wallet request that followed may have taken effect.
  'OMS_WALLET_OUTCOME_UNCONFIRMED'
]);

/** Email sign-in in two steps. Call it once, in the component that renders both. */
export function useEmailSignIn(): UseEmailSignInResult {
  const omsWallet = useProvidedOMSWallet();
  const [held, setHeld] = useState<State & { omsWallet: OMSWallet }>({ ...initial, omsWallet });
  const state = held.omsWallet === omsWallet ? held : initial;
  /** The request whose answer still counts. */
  const inFlight = useRef<{ omsWallet: OMSWallet }>(undefined);

  const run = useCallback(
    <T>(action: () => Promise<T>, stepAfter: (error?: OMSWalletError) => State['step']) => {
      if (inFlight.current?.omsWallet === omsWallet) {
        return refused('An email sign-in request is already in progress.');
      }
      const request = { omsWallet };
      inFlight.current = request;
      setHeld((previous) => ({
        step: previous.omsWallet === omsWallet ? previous.step : 'email',
        isPending: true,
        error: undefined,
        omsWallet
      }));
      const finish = (error?: OMSWalletError) => {
        if (inFlight.current !== request) return;
        inFlight.current = undefined;
        setHeld({ step: stepAfter(error), isPending: false, error, omsWallet });
      };
      return handled(
        action().then(
          (result) => {
            finish();
            return result;
          },
          (error: OMSWalletError) => {
            finish(error);
            throw error;
          }
        )
      );
    },
    [omsWallet]
  );

  const start = useCallback(
    (params: StartEmailAuthParams) =>
      run(
        () => omsWallet.wallet.startEmailAuth(params),
        (error) => (error ? 'email' : 'code')
      ),
    [omsWallet, run]
  );
  const complete = useCallback(
    (params: Parameters<WalletClient['completeEmailAuth']>[0]) =>
      run(
        () => omsWallet.wallet.completeEmailAuth(params),
        (error) => (!error || attemptEnded.has(error.code) ? 'email' : 'code')
      ),
    [omsWallet, run]
  ) as WalletClient['completeEmailAuth'];
  const reset = useCallback(() => {
    inFlight.current = undefined;
    setHeld({ ...initial, omsWallet });
  }, [omsWallet]);

  return {
    step: state.step,
    isPending: state.isPending,
    error: state.error,
    start,
    complete,
    reset
  };
}
