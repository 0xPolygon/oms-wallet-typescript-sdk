import { afterEach, describe, expect, it, vi } from 'vitest';

import { WalletClientImpl } from '../src/clients/walletClient';
import { MemoryStorageManager } from '../src/storageManager';
import { oidcIdTokenHandleHash } from '../src/utils/oidcIdToken';
import { FakeWaas } from './fixtures/fakeWaas.js';
import { MockSigner, testEnvironment, testStorageKeys, fakeJwt } from './fixtures/helpers.js';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const google = 'https://accounts.google.com';

function setup(
  params: {
    identity?: { type: string; iss: string; sub: string };
    redirectAuthStorage?: MemoryStorageManager;
  } = {}
) {
  const waas = new FakeWaas();
  const fetchMock = waas.install();
  const identity = params.identity ?? { type: 'oidc', iss: google, sub: 'google-sub-1' };
  const owned = waas.addWallet(identity);
  const storage = new MemoryStorageManager();
  const wallet = new WalletClientImpl({
    publishableKey: 'publishable-key',
    projectId: 'project-id',
    environment: testEnvironment(),
    storage,
    redirectAuthStorage: params.redirectAuthStorage,
    credentialSigner: new MockSigner(),
    trustedPcr0s: null
  });
  return { waas, fetchMock, wallet, storage, owned, identity };
}

describe('WalletClient OIDC ID-token auth', () => {
  it('signs in with an app-provided OIDC ID token and stores session auth metadata', async () => {
    const { waas, wallet, storage, owned, identity } = setup();
    const idToken = fakeJwt({ ...identity, exp: 1_910_000_100, email: 'user@example.com' });

    const result = await wallet.signInWithOidcIdToken({
      idToken,
      issuer: google,
      audience: 'google-client-id'
    });

    expect(result.wallet.id).toBe(owned.id);
    expect(wallet.session?.auth).toEqual({
      type: 'oidc',
      flow: 'id-token',
      issuer: google,
      provider: 'google',
      providerLabel: 'Google',
      email: 'user@example.com'
    });
    const stored = JSON.parse(storage.get(testStorageKeys.session) ?? 'null');
    expect(stored.auth).toEqual(wallet.session?.auth);
    expect(Date.parse(stored.expiryCeiling)).toBeGreaterThanOrEqual(
      Date.parse(wallet.session!.expiresAt)
    );
    expect(waas.requestsOf('CommitVerifier')[0].body).toMatchObject({
      identityType: 'oidc',
      authMode: 'id-token',
      metadata: { iss: google, aud: 'google-client-id', exp: '1910000100' },
      handle: await oidcIdTokenHandleHash(idToken)
    });
    expect(waas.requestsOf('CompleteAuth')[0].body).toMatchObject({
      answer: idToken,
      lifetime: 15_552_000
    });
  });

  it('returns manual wallet selection and preserves custom provider metadata', async () => {
    const identity = { type: 'oidc', iss: 'https://idp.example', sub: 'oidc-sub-1' };
    const { waas, wallet, owned } = setup({ identity });

    const selection = await wallet.signInWithOidcIdToken({
      idToken: fakeJwt({ ...identity, exp: '1910000100', email: 'custom@example.com' }),
      issuer: identity.iss,
      audience: 'custom-client-id',
      provider: 'enterprise',
      providerLabel: 'Enterprise SSO',
      walletSelection: 'manual'
    });

    expect(selection.wallets.map((candidate) => candidate.id)).toEqual([owned.id]);
    expect(wallet.session?.auth).toBeUndefined();
    expect(waas.requestsOf('CommitVerifier')[0].body.metadata.exp).toBe('1910000100');

    await selection.selectWallet({ walletId: owned.id });

    expect(wallet.session?.auth).toEqual({
      type: 'oidc',
      flow: 'id-token',
      issuer: identity.iss,
      provider: 'enterprise',
      providerLabel: 'Enterprise SSO',
      email: 'custom@example.com'
    });
  });

  it('rejects an ID token without exp before sending auth requests', async () => {
    const { waas, wallet, identity } = setup();

    await expect(
      wallet.signInWithOidcIdToken({
        idToken: fakeJwt(identity),
        issuer: google,
        audience: 'google-client-id'
      })
    ).rejects.toMatchObject({
      code: 'OMS_VALIDATION_ERROR',
      operation: 'wallet.signInWithOidcIdToken',
      message: 'OIDC ID token is missing an exp claim'
    });
    expect(waas.requests).toHaveLength(0);
  });

  it('clears pending OIDC redirect state when starting ID-token auth', async () => {
    const redirectAuthStorage = new MemoryStorageManager();
    redirectAuthStorage.set(
      testStorageKeys.redirectAuth,
      JSON.stringify({ verifier: 'old-verifier' })
    );
    const { wallet, identity } = setup({ redirectAuthStorage });

    await wallet.signInWithOidcIdToken({
      idToken: fakeJwt({ ...identity, exp: 1_910_000_100 }),
      issuer: google,
      audience: 'google-client-id'
    });

    expect(redirectAuthStorage.get(testStorageKeys.redirectAuth)).toBeNull();
  });

  it('sends nothing for a sign-in that a sign-out follows at once', async () => {
    const { waas, wallet, storage, identity } = setup();

    const signIn = wallet.signInWithOidcIdToken({
      idToken: fakeJwt({ ...identity, exp: 1_910_000_100 }),
      issuer: google,
      audience: 'google-client-id'
    });
    const signOut = wallet.signOut();

    await expect(signIn).rejects.toMatchObject({ code: 'OMS_SESSION_MISSING' });
    await signOut;
    expect(waas.requests).toHaveLength(0);
    expect(storage.get(testStorageKeys.session)).toBeNull();
  });

  it.each([
    ['an ID token without exp', { iss: google, sub: 'google-sub-1' }, undefined],
    ['an invalid lifetime', { iss: google, sub: 'google-sub-1', exp: 1_910_000_100 }, 0]
  ])('keeps the current session when refusing %s', async (_, claims, sessionLifetimeSeconds) => {
    const { wallet, identity } = setup();
    const signIn = (idToken: string, lifetime?: number) =>
      wallet.signInWithOidcIdToken({
        idToken,
        issuer: google,
        audience: 'google-client-id',
        ...(lifetime === undefined ? {} : { sessionLifetimeSeconds: lifetime })
      });
    await signIn(fakeJwt({ ...identity, exp: 1_910_000_100 }));
    const session = wallet.session;

    await expect(signIn(fakeJwt(claims), sessionLifetimeSeconds)).rejects.toMatchObject({
      code: 'OMS_VALIDATION_ERROR'
    });

    expect(wallet.session).toBe(session);
  });

  it('does not persist an ID-token auth result that resolves after sign-out', async () => {
    const { fetchMock, wallet, storage, identity } = setup();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      if (input.toString().endsWith('/UseWallet')) await gate;
      return (fetchMock as unknown as typeof fetch)(input, init);
    });

    const signIn = wallet.signInWithOidcIdToken({
      idToken: fakeJwt({ ...identity, exp: 1_910_000_100 }),
      issuer: google,
      audience: 'google-client-id'
    });
    await vi.waitFor(() =>
      expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith('/CompleteAuth'))).toBe(true)
    );
    await wallet.signOut();
    release();

    await expect(signIn).rejects.toMatchObject({
      code: 'OMS_SESSION_MISSING',
      operation: 'wallet.signInWithOidcIdToken',
      message: 'Wallet session changed while auth was in flight'
    });
    expect(wallet.activeWallet).toBeUndefined();
    expect(storage.get(testStorageKeys.session)).toBeNull();
  });
});
