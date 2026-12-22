'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type {
  BalancesResult,
  GetBalancesParams,
  IndexerNetworkError,
  OMSWallet,
  OMSWalletError
} from '@polygonlabs/oms-wallet';

import { OMSWalletValidationError } from '@polygonlabs/oms-wallet';

import { useProvidedOMSWallet, useSessionSnapshot } from './context.js';
import { handled } from './promises.js';

export type UseBalancesParams = Omit<GetBalancesParams, 'walletAddress'>;

export interface UseBalancesResult {
  data: BalancesResult | undefined;
  /** Networks that did not answer: their balances are missing from `data`, not zero. */
  errors: IndexerNetworkError[];
  isLoading: boolean;
  error: OMSWalletError | undefined;
  refetch: () => Promise<void>;
}

interface Answer {
  omsWallet: OMSWallet;
  request: string;
  isLoading: boolean;
  data?: BalancesResult;
  error?: OMSWalletError;
}

const noErrors: IndexerNetworkError[] = [];
const nothingToFetch = () => Promise.resolve();

/** Balances of the active Ethereum wallet, fetched again when it or `params` change. */
export function useBalances(params: UseBalancesParams): UseBalancesResult {
  const omsWallet = useProvidedOMSWallet();
  const wallet = useSessionSnapshot(omsWallet, () => omsWallet.wallet.activeWallet);
  const address = wallet?.type === 'ethereum' ? wallet.address : undefined;
  // By value, so params written inline do not fetch on every render.
  const request = JSON.stringify([address, params]);
  const [answer, setAnswer] = useState<Answer>();
  const load = useRef<() => Promise<void>>(nothingToFetch);

  useEffect(() => {
    if (!address) return;
    let latest = 0;
    load.current = async () => {
      const mine = ++latest;
      setAnswer((previous) => ({
        data:
          previous?.omsWallet === omsWallet && previous.request === request
            ? previous.data
            : undefined,
        omsWallet,
        request,
        isLoading: true
      }));
      try {
        const data = await omsWallet.indexer.getBalances({ ...params, walletAddress: address });
        if (mine === latest) setAnswer({ omsWallet, request, data, isLoading: false });
      } catch (error) {
        if (mine === latest) {
          setAnswer(
            (previous) =>
              previous && { ...previous, error: error as OMSWalletError, isLoading: false }
          );
        }
        throw error;
      }
    };
    void handled(load.current());
    return () => {
      latest += 1;
      load.current = nothingToFetch;
    };
  }, [omsWallet, request]);

  const walletType = wallet?.type;
  const unsupported = useMemo(() => {
    if (!walletType || walletType === 'ethereum') return undefined;
    const call = walletType === 'solana' ? 'getSolanaBalances' : 'getTronBalances';
    return new OMSWalletValidationError({
      message: `useBalances reads Ethereum wallets only. For a ${walletType} wallet call omsWallet.indexer.${call}.`
    });
  }, [walletType]);
  const refetch = useCallback(() => handled(load.current()), []);

  // An answer for another wallet or other params is never shown, not even for one render.
  const current =
    address && answer?.omsWallet === omsWallet && answer.request === request ? answer : undefined;
  return {
    data: current?.data,
    errors: current?.data?.errors ?? noErrors,
    isLoading: address !== undefined && (current?.isLoading ?? true),
    error: unsupported ?? current?.error,
    refetch
  };
}
