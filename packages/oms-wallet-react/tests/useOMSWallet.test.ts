import { OMSWalletSessionError, type PendingWalletSelection } from '@polygonlabs/oms-wallet';
import { act, cleanup, render, renderHook, waitFor } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, describe, expect, it } from 'vitest';

import { OMSWalletProvider, useOMSWallet, type UseOMSWalletResult } from '../src/index.js';
import { alice, bob, deferred, fakeOMSWallet } from './fake.js';

afterEach(cleanup);

describe('useOMSWallet', () => {
  it('narrows a destructured wallet after returning on loading and on signedOut', () => {
    const address = ({ status, wallet }: UseOMSWalletResult) => {
      if (status === 'loading') return 'loading';
      if (status === 'signedOut') return 'signedOut';
      return wallet.address;
    };
    const { wrapper } = fakeOMSWallet(alice);
    const { result } = renderHook(() => useOMSWallet(), { wrapper });
    expect(address(result.current)).toBe(alice.address);
  });

  it('throws outside the provider', () => {
    expect(() => renderHook(() => useOMSWallet())).toThrow(
      'useOMSWallet must be used inside <OMSWalletProvider>.'
    );
  });

  it('says what is wrong with a publishable key that was never set', () => {
    const publishableKey = undefined as unknown as string;
    const wrapper = () => createElement(OMSWalletProvider, { publishableKey });
    expect(() => renderHook(() => useOMSWallet(), { wrapper })).toThrow('Invalid publishableKey');
  });

  it('completes a redirect once, through StrictMode and a second provider', async () => {
    const { client, wallet, activate, wrapper } = fakeOMSWallet();
    const redirect = deferred<unknown>();
    wallet.completeOidcRedirectAuth.mockReturnValue(redirect.promise);
    const { result } = renderHook(() => useOMSWallet(), { wrapper, reactStrictMode: true });
    render(createElement(OMSWalletProvider, { client }));
    expect(result.current.status).toBe('loading');

    await act(async () => {
      activate(alice);
      redirect.resolve({ wallet: alice });
    });

    expect(result.current).toMatchObject({ status: 'signedIn', wallet: alice });
    expect(wallet.completeOidcRedirectAuth).toHaveBeenCalledTimes(1);
  });

  it('follows sign-in, wallet switch and sign-out', async () => {
    const { activate, wrapper } = fakeOMSWallet();
    const { result } = renderHook(() => useOMSWallet(), { wrapper });
    await waitFor(() => expect(result.current.status).toBe('signedOut'));

    act(() => activate(alice));
    expect(result.current.wallet).toBe(alice);
    act(() => activate(bob));
    expect(result.current.wallet).toBe(bob);
    act(() => activate(undefined));
    expect(result.current).toMatchObject({ status: 'signedOut', session: undefined });
  });

  it('keeps a redirect error until it is dismissed or a wallet is active', async () => {
    const { wallet, activate, wrapper } = fakeOMSWallet();
    const error = new OMSWalletSessionError({
      code: 'OMS_SIGN_IN_CANCELLED',
      message: 'The sign-in was cancelled.'
    });
    wallet.completeOidcRedirectAuth.mockRejectedValue(error);
    const { result } = renderHook(() => useOMSWallet(), { wrapper });
    await waitFor(() => expect(result.current.redirectError).toBe(error));
    expect(result.current.status).toBe('signedOut');

    act(() => activate(alice));
    act(() => activate(undefined));
    expect(result.current.redirectError).toBeUndefined();
  });

  it('returns the wallet selection a redirect asked for', async () => {
    const { wallet, wrapper } = fakeOMSWallet();
    const selection = { selectWallet: async () => ({ wallet: alice }) };
    wallet.completeOidcRedirectAuth.mockResolvedValue(
      selection as unknown as PendingWalletSelection
    );
    const { result } = renderHook(() => useOMSWallet(), { wrapper });
    await waitFor(() => expect(result.current.pendingWalletSelection).toBe(selection));

    act(() => result.current.dismissRedirect());
    expect(result.current.pendingWalletSelection).toBeUndefined();
  });

  it('drops a wallet selection that a sign-out or another sign-in ended', async () => {
    const { wallet, wrapper, activate } = fakeOMSWallet();
    const selection = { selectWallet: async () => ({ wallet: alice }) };
    wallet.completeOidcRedirectAuth.mockResolvedValue(
      selection as unknown as PendingWalletSelection
    );
    const { result } = renderHook(() => useOMSWallet(), { wrapper });
    await waitFor(() => expect(result.current.pendingWalletSelection).toBe(selection));

    act(() => activate(undefined));

    expect(result.current.pendingWalletSelection).toBeUndefined();
  });

  it('stays loading when dismissed before the redirect has completed', async () => {
    const { wallet, wrapper } = fakeOMSWallet();
    const redirect = deferred<unknown>();
    wallet.completeOidcRedirectAuth.mockReturnValue(redirect.promise);
    const { result } = renderHook(() => useOMSWallet(), { wrapper });

    act(() => result.current.dismissRedirect());
    expect(result.current.status).toBe('loading');

    await act(async () => redirect.resolve(undefined));
    expect(result.current.status).toBe('signedOut');
  });

  it('creates one client from a publishable key, through StrictMode', async () => {
    const publishableKey = 'pk_sdbx_01m2mwxcn8p59_01m2n33tshe52vt5jyjyt0kc6g';
    const { result, rerender } = renderHook(() => useOMSWallet(), {
      reactStrictMode: true,
      wrapper: ({ children }) =>
        createElement(OMSWalletProvider, { publishableKey, options: {} }, children)
    });
    const { omsWallet } = result.current;
    await waitFor(() => expect(result.current.status).toBe('signedOut'));
    rerender();
    expect(result.current.omsWallet).toBe(omsWallet);
  });
});
