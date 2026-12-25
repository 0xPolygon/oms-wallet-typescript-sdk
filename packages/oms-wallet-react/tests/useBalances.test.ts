import type { BalancesResult } from '@polygonlabs/oms-wallet';

import { Networks } from '@polygonlabs/oms-wallet';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { afterEach, describe, expect, it } from 'vitest';

import { OMSWalletProvider, useBalances } from '../src/index.js';
import { alice, bob, deferred, fakeOMSWallet, solana } from './fake.js';

afterEach(cleanup);

const balances = (status: number): BalancesResult => ({
  status,
  nativeBalances: [],
  balances: [],
  errors: []
});

function setup() {
  const fake = fakeOMSWallet(alice);
  const answers: ReturnType<typeof deferred<BalancesResult>>[] = [];
  fake.indexer.getBalances.mockImplementation(() => {
    const answer = deferred<BalancesResult>();
    answers.push(answer);
    return answer.promise;
  });
  const hook = renderHook(() => useBalances({ networks: [Networks.amoy] }), {
    wrapper: fake.wrapper
  });
  return { ...fake, ...hook, answers };
}

describe('useBalances', () => {
  it('never shows the answer for a previous wallet', async () => {
    const { result, activate, indexer, answers } = setup();
    expect(result.current).toMatchObject({ isLoading: true, data: undefined });

    act(() => activate(bob));
    await act(async () => answers[0]!.resolve(balances(1)));
    expect(result.current).toMatchObject({ isLoading: true, data: undefined });

    await act(async () => answers[1]!.resolve(balances(2)));
    expect(result.current).toMatchObject({ isLoading: false, data: balances(2) });
    expect(indexer.getBalances).toHaveBeenLastCalledWith({
      networks: [Networks.amoy],
      walletAddress: bob.address
    });

    act(() => activate(undefined));
    expect(result.current).toMatchObject({ isLoading: false, data: undefined });
  });

  it('never shows the answer of a previous client', async () => {
    const first = fakeOMSWallet(alice);
    const second = fakeOMSWallet(alice);
    first.indexer.getBalances.mockResolvedValue(balances(1));
    second.indexer.getBalances.mockReturnValue(deferred<BalancesResult>().promise);
    let client = first.client;
    const { result, rerender } = renderHook(() => useBalances({ networks: [Networks.amoy] }), {
      wrapper: ({ children }: { children?: ReactNode }) =>
        createElement(OMSWalletProvider, { client }, children)
    });
    await waitFor(() => expect(result.current.data).toEqual(balances(1)));

    client = second.client;
    rerender();
    expect(result.current).toMatchObject({ isLoading: true, data: undefined });
  });

  it('keeps the data while refetching, and reports a failed refetch', async () => {
    const { result, answers } = setup();
    await act(async () => answers[0]!.resolve(balances(1)));

    let refetched!: Promise<void>;
    act(() => {
      refetched = result.current.refetch();
    });
    expect(result.current).toMatchObject({ isLoading: true, data: balances(1) });
    const error = new Error('offline');
    await act(async () => {
      answers[1]!.reject(error);
      await expect(refetched).rejects.toBe(error);
    });
    expect(result.current).toMatchObject({ isLoading: false, data: balances(1), error });
  });

  it('names the call to use for a Solana wallet', async () => {
    const { result, activate, indexer } = setup();
    indexer.getBalances.mockClear();
    act(() => activate(solana));

    await waitFor(() =>
      expect(result.current.error?.message).toContain('omsWallet.indexer.getSolanaBalances')
    );
    expect(result.current.isLoading).toBe(false);
    expect(indexer.getBalances).not.toHaveBeenCalled();
  });
});
