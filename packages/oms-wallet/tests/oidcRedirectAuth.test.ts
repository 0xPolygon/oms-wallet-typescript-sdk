import { afterEach, describe, expect, it, vi } from 'vitest';

import { WalletClientImpl } from '../src/clients/walletClient';
import type { CredentialSigner } from '../src/credentialSigner';
import { OMSWallet } from '../src/omsWallet';
import { OmsRelayOidcProviders, xOAuthProvider, type CustomOidcProviderConfig } from '../src/oidc';
import { MemoryStorageManager, type StorageManager } from '../src/storageManager';
import { AuthMode, WalletType } from '../src/types/waas';
import {
  decodeOidcState,
  encodeOidcState,
  redirectUriFromCurrentUrl
} from '../src/utils/oidcRedirect';
import { sessionStorageKeys } from '../src/utils/storageKeys';
import { FakeWaas } from './fixtures/fakeWaas.js';
import {
  MockSigner,
  RotatingSigner,
  holdNext,
  jsonResponse,
  restoreClient,
  seedSession,
  testEnvironment,
  testStorageKeys
} from './fixtures/helpers.js';
vi.mock('../src/attestedFetch', async (importOriginal) =>
  (await import('./fixtures/signInAttestation')).withoutSignInAttestation(importOriginal)
);

const googleClientId = '913882656162-7l4ofa0ou2hqo90umlkenhdop1f5inba.apps.googleusercontent.com';
const appleClientId = 'service.oms.polygon.technology';
const googleRelayRedirectUri = 'https://wallet.example/auth/waas/callback/google';
const callbackBase = 'https://app.example/auth/callback';
const google = { type: 'oidc', iss: 'https://accounts.google.com', sub: 'auth-code' };

const customProvider = {
  clientId: 'custom-client',
  issuer: 'https://issuer.example',
  authorizationUrl: 'https://issuer.example/oauth/authorize',
  providerRedirectUri: 'https://app.example/callback'
};

function googleAuth(email: string | undefined) {
  return {
    type: 'oidc' as const,
    flow: 'redirect' as const,
    issuer: 'https://accounts.google.com',
    provider: 'google',
    providerLabel: 'Google',
    email
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function setup() {
  const waas = new FakeWaas();
  const fetchMock = waas.install();
  return { waas, fetchMock, redirectAuthStorage: new MemoryStorageManager() };
}

/** Answers CommitVerifier with a fixed verifier and challenge instead of the fake's. */
function commitWith(waas: FakeWaas, extra: Record<string, unknown> = {}) {
  waas.on('CommitVerifier', () =>
    jsonResponse({ verifier: 'verifier-1', challenge: 'challenge-1', ...extra })
  );
}

function startGoogle(wallet: WalletClientImpl, extra: Record<string, unknown> = {}) {
  return wallet.startOidcRedirectAuth({
    provider: OmsRelayOidcProviders.google,
    omsRelayReturnUri: callbackBase,
    ...extra
  });
}

/** A client signed in with Google as `email`. */
function signedInClient(
  email: string,
  params: Parameters<typeof createWalletClient>[0] & { sessionStorage: MemoryStorageManager }
): Promise<WalletClientImpl> {
  seedSession(params.sessionStorage, { auth: googleAuth(email) });
  return restoreClient(params.sessionStorage, () => createWalletClient(params));
}

describe('WalletClient OIDC redirect auth start', () => {
  it('starts a Google relay flow with the SDK defaults, project ID and PKCE challenge', async () => {
    const { waas, fetchMock, redirectAuthStorage } = setup();
    commitWith(waas);
    const wallet = createWalletClient({ redirectAuthStorage, projectId: 'proj_custom' });

    const result = await startGoogle(wallet);

    const url = new URL(result.authorizationUrl);
    expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      client_id: googleClientId,
      redirect_uri: googleRelayRedirectUri,
      response_type: 'code',
      scope: 'openid email profile',
      state: authorizationState(result),
      code_challenge: 'challenge-1',
      code_challenge_method: 'S256'
    });
    const state = decodeOidcState(authorizationState(result));
    expect(state.scope).toBe('proj_custom');
    expect(state.redirect_uri).toBe(callbackBase);
    expect(waas.requestsOf('CommitVerifier')[0].body).toMatchObject({
      identityType: 'oidc',
      authMode: 'auth-code-pkce',
      metadata: {
        iss: 'https://accounts.google.com',
        aud: googleClientId,
        redirect_uri: googleRelayRedirectUri
      }
    });
    const headers = (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1]
      .headers as Record<string, string>;
    expect(headers['OMS-Wallet-Signature']).toContain('scope="proj_custom"');
    expect(
      redirectAuthStorage.get(
        sessionStorageKeys('proj_custom', testEnvironment().walletApiUrl).redirectAuth
      )
    ).toContain('verifier-1');
  });

  it('derives built-in relay URLs from the publishable key API base', async () => {
    const { fetchMock } = setup();
    const omsWallet = new OMSWallet({
      publishableKey: 'pk_live_project_key',
      redirectAuthStorage: new MemoryStorageManager(),
      credentialSigner: new MockSigner()
    });

    const result = await startGoogle(omsWallet.wallet as WalletClientImpl);

    expect(fetchMock.mock.calls[0][0].toString()).toBe(
      'https://api.polygon.technology/v1/Waas/CommitVerifier'
    );
    expect(new URL(result.authorizationUrl).searchParams.get('redirect_uri')).toBe(
      'https://api.polygon.technology/auth/waas/callback/google'
    );
  });

  it('defaults the return URI from the current browser URL', async () => {
    setup();
    vi.stubGlobal('window', { location: { href: 'https://app.example/login?from=home#section' } });

    const result = await createWalletClient({
      redirectAuthStorage: new MemoryStorageManager()
    }).startOidcRedirectAuth({ provider: OmsRelayOidcProviders.google });

    expect(decodeOidcState(authorizationState(result)).redirect_uri).toBe(
      'https://app.example/login'
    );
  });

  it('starts an Apple form_post flow from the default auth config', async () => {
    const { waas, redirectAuthStorage } = setup();
    const wallet = createWalletClient({ redirectAuthStorage });

    const result = await wallet.startOidcRedirectAuth({
      provider: OmsRelayOidcProviders.apple,
      omsRelayReturnUri: callbackBase
    });

    const url = new URL(result.authorizationUrl);
    expect(url.origin + url.pathname).toBe('https://appleid.apple.com/auth/authorize');
    expect(url.searchParams.get('client_id')).toBe(appleClientId);
    expect(url.searchParams.get('response_mode')).toBe('form_post');
    expect(url.searchParams.get('scope')).toBe('openid email');
    expect(waas.requestsOf('CommitVerifier')[0].body.metadata).toEqual({
      iss: 'https://appleid.apple.com',
      aud: appleClientId,
      redirect_uri: 'https://wallet.example/auth/waas/callback/apple'
    });
  });

  it('starts a custom provider, merging provider and method authorize params', async () => {
    const { waas } = setup();
    const wallet = createWalletClient({ redirectAuthStorage: new MemoryStorageManager() });
    const provider: CustomOidcProviderConfig = {
      ...customProvider,
      scopes: ['openid', 'profile'],
      authorizeParams: { access_type: 'offline', prompt: 'consent' }
    };

    const result = await wallet.startOidcRedirectAuth({
      provider,
      authorizeParams: { prompt: 'select_account', audience: 'wallet' }
    });

    const url = new URL(result.authorizationUrl);
    expect(url.origin + url.pathname).toBe('https://issuer.example/oauth/authorize');
    expect(url.searchParams.get('client_id')).toBe('custom-client');
    expect(url.searchParams.get('scope')).toBe('openid profile');
    expect(url.searchParams.get('access_type')).toBe('offline');
    expect(url.searchParams.get('prompt')).toBe('select_account');
    expect(url.searchParams.get('audience')).toBe('wallet');
    expect(waas.requestsOf('CommitVerifier')[0].body.metadata).toEqual({
      iss: 'https://issuer.example',
      aud: 'custom-client',
      redirect_uri: 'https://app.example/callback'
    });
  });

  it('treats a manually configured Google provider as a custom provider', async () => {
    setup();
    const wallet = createWalletClient({ redirectAuthStorage: new MemoryStorageManager() });

    const result = await wallet.startOidcRedirectAuth({
      provider: {
        clientId: 'custom-google-client',
        issuer: 'https://accounts.google.com',
        authorizationUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
        provider: 'google',
        providerLabel: 'Google',
        providerRedirectUri: 'https://app.example/custom-google/callback'
      }
    });

    expect(new URL(result.authorizationUrl).searchParams.get('redirect_uri')).toBe(
      'https://app.example/custom-google/callback'
    );
    expect(decodeOidcState(authorizationState(result)).redirect_uri).toBeUndefined();
  });

  it.each([
    [
      'omsRelayReturnUri on a custom provider',
      { provider: customProvider, omsRelayReturnUri: 'https://app.example/relay-return' },
      'omsRelayReturnUri is only supported for SDK built-in Google and Apple OIDC providers'
    ],
    [
      'a custom provider without providerRedirectUri',
      { provider: { ...customProvider, providerRedirectUri: undefined } },
      'OIDC provider requires providerRedirectUri'
    ],
    [
      'authorize params on a relay provider',
      {
        provider: OmsRelayOidcProviders.apple,
        omsRelayReturnUri: callbackBase,
        authorizeParams: { response_mode: 'query' }
      },
      'authorization parameters are fixed by the SDK'
    ]
  ])('rejects %s before any request', async (_label, params, message) => {
    const { waas } = setup();
    const wallet = createWalletClient({ redirectAuthStorage: new MemoryStorageManager() });

    await expect(wallet.startOidcRedirectAuth(params as any)).rejects.toThrow(message);
    expect(waas.requests).toHaveLength(0);
  });

  it.each(['google', 'apple'] as const)('exposes frozen %s relay provider defaults', (name) => {
    expect(OmsRelayOidcProviders[name]).toEqual({ provider: name });
    expect(Object.isFrozen(OmsRelayOidcProviders[name])).toBe(true);
  });

  it('keeps provider auth-code mode free of PKCE authorization params', async () => {
    const { waas } = setup();
    const wallet = createWalletClient({ redirectAuthStorage: new MemoryStorageManager() });

    const started = await wallet.startOidcRedirectAuth({
      provider: {
        ...customProvider,
        scopes: [],
        authMode: AuthMode.AuthCode,
        authorizeParams: {
          response_mode: 'query',
          scope: 'openid email',
          code_challenge: 'manual-challenge',
          code_challenge_method: 'plain'
        }
      }
    });

    const url = new URL(started.authorizationUrl);
    for (const name of ['scope', 'code_challenge', 'code_challenge_method']) {
      expect(url.searchParams.get(name)).toBeNull();
    }
    expect(waas.requestsOf('CommitVerifier')[0].body.authMode).toBe('auth-code');
  });

  describe('login hint', () => {
    it('uses an explicit hint and ignores one from WaaS', async () => {
      const { waas } = setup();
      commitWith(waas, { loginHint: 'server@example.com' });
      const wallet = createWalletClient({ redirectAuthStorage: new MemoryStorageManager() });

      const withoutHint = await startGoogle(wallet);
      const withHint = await startGoogle(wallet, { loginHint: 'last@example.com' });

      expect(new URL(withoutHint.authorizationUrl).searchParams.get('login_hint')).toBeNull();
      expect(new URL(withHint.authorizationUrl).searchParams.get('login_hint')).toBe(
        'last@example.com'
      );
    });

    it('falls back to the previous session email unless the caller suppresses it', async () => {
      setup();
      const storage = new MemoryStorageManager();
      const client = () =>
        signedInClient('last@example.com', {
          redirectAuthStorage: new MemoryStorageManager(),
          sessionStorage: storage
        });

      const suppressed = await startGoogle(await client(), { loginHint: '' });
      expect(new URL(suppressed.authorizationUrl).searchParams.get('login_hint')).toBeNull();

      const inherited = await startGoogle(await client());
      expect(new URL(inherited.authorizationUrl).searchParams.get('login_hint')).toBe(
        'last@example.com'
      );
      expect(storage.get(testStorageKeys.session)).toBeNull();
    });

    it('is not added for non-Google providers', async () => {
      setup();
      const wallet = createWalletClient({ redirectAuthStorage: new MemoryStorageManager() });

      const result = await wallet.startOidcRedirectAuth({
        provider: customProvider,
        loginHint: 'caller@example.com'
      });

      expect(new URL(result.authorizationUrl).searchParams.get('login_hint')).toBeNull();
    });
  });

  it('uses browser sessionStorage as the default transient redirect auth storage', async () => {
    const { waas } = setup();
    commitWith(waas);
    const sessionStore = new Map<string, string>();
    vi.stubGlobal('sessionStorage', {
      getItem: (key: string) => sessionStore.get(key) ?? null,
      setItem: (key: string, value: string) => sessionStore.set(key, value),
      removeItem: (key: string) => sessionStore.delete(key)
    });

    await startGoogle(createWalletClient());

    expect(sessionStore.get(testStorageKeys.redirectAuth)).toContain('verifier-1');
  });

  it('does not clear an existing session when redirect storage preflight fails', async () => {
    setup();
    const storage = new MemoryStorageManager();
    const wallet = await signedInClient('last@example.com', { sessionStorage: storage });

    await expect(startGoogle(wallet)).rejects.toThrow(
      'OIDC redirect auth requires redirectAuthStorage or browser sessionStorage'
    );

    expect(wallet.activeWallet?.address).toBe('0x1111111111111111111111111111111111111111');
    expect(JSON.parse(storage.get(testStorageKeys.session) ?? 'null')).toMatchObject({
      wallet: { id: 'wallet-id' }
    });
  });
});

describe('WalletClient OIDC redirect auth completion', () => {
  it('completes a callback: activates the wallet, cleans the URL and clears pending state', async () => {
    const { waas, redirectAuthStorage } = setup();
    const owned = waas.addWallet(google);
    const wallet = createWalletClient({ redirectAuthStorage });
    const started = await startGoogle(wallet);
    const replaceUrl = vi.fn();

    const completed = (await wallet.completeOidcRedirectAuth({
      callbackUrl: `${callbackBase}?code=auth-code&state=${authorizationState(started)}&scope=openid&prompt=consent`,
      cleanUrl: true,
      replaceUrl
    })) as Completed;

    expect(completed.wallet.id).toBe(owned.id);
    expect(wallet.activeWallet?.id).toBe(owned.id);
    expect(wallet.session?.auth).toEqual(googleAuth(undefined));
    expect(wallet.session?.expiresAt).toBe(
      waas.credentialOf(await new MockSigner().credentialId())?.expiresAt
    );
    expect(waas.requestsOf('CompleteAuth')[0].body).toMatchObject({
      authMode: 'auth-code-pkce',
      answer: 'auth-code',
      lifetime: 15_552_000
    });
    expect(redirectAuthStorage.get(testStorageKeys.redirectAuth)).toBeNull();
    expect(replaceUrl).toHaveBeenCalledWith(callbackBase);
  });

  it('completes an auth-code provider callback and stores the lifetime cap', async () => {
    const { waas, redirectAuthStorage } = setup();
    waas.addWallet({ type: 'oidc', iss: 'https://issuer.example', sub: 'auth-code' });
    const sessionStorage = new MemoryStorageManager();
    const wallet = createWalletClient({ redirectAuthStorage, sessionStorage });
    const started = await wallet.startOidcRedirectAuth({
      provider: {
        ...customProvider,
        provider: 'custom',
        providerLabel: 'Custom SSO',
        authMode: AuthMode.AuthCode
      }
    });

    await wallet.completeOidcRedirectAuth({
      callbackUrl: `${customProvider.providerRedirectUri}?code=auth-code&state=${authorizationState(started)}`
    });

    expect(wallet.session?.auth).toEqual({
      type: 'oidc',
      flow: 'redirect',
      issuer: 'https://issuer.example',
      provider: 'custom',
      providerLabel: 'Custom SSO',
      email: undefined
    });
    expect(waas.requestsOf('CompleteAuth')[0].body.authMode).toBe('auth-code');
    const stored = JSON.parse(sessionStorage.get(testStorageKeys.session) ?? 'null');
    expect(Date.parse(stored.expiryCeiling)).toBeGreaterThanOrEqual(
      Date.parse(wallet.session!.expiresAt)
    );
  });

  it('signs in with X as an oauth2 identity, without an email', async () => {
    const { waas, redirectAuthStorage } = setup();
    waas.addWallet({ type: 'oauth2', iss: 'https://x.com', sub: 'x-code' });
    const wallet = createWalletClient({ redirectAuthStorage });

    const started = await wallet.startOidcRedirectAuth({
      provider: xOAuthProvider({
        clientId: 'x-client',
        providerRedirectUri: 'https://app.example/auth/x'
      }),
      loginHint: 'user@example.com'
    });
    const url = new URL(started.authorizationUrl);
    expect(url.origin + url.pathname).toBe('https://x.com/i/oauth2/authorize');
    expect(url.searchParams.get('scope')).toBe('users.read tweet.read users.email');
    expect(url.searchParams.get('login_hint')).toBeNull();
    await wallet.completeOidcRedirectAuth({
      callbackUrl: `https://app.example/auth/x?code=x-code&state=${authorizationState(started)}`
    });

    expect(waas.requestsOf('CommitVerifier')[0].body).toMatchObject({
      identityType: 'oauth2',
      metadata: {
        iss: 'https://x.com',
        aud: 'x-client',
        redirect_uri: 'https://app.example/auth/x'
      }
    });
    expect(wallet.session?.auth).toEqual({
      type: 'oauth2',
      issuer: 'https://x.com',
      provider: 'x',
      providerLabel: 'X',
      email: undefined
    });
  });

  it('defaults callbackUrl from the current browser URL and cleans callback params', async () => {
    const { waas, redirectAuthStorage } = setup();
    const owned = waas.addWallet(google);
    const wallet = createWalletClient({ redirectAuthStorage });
    const started = await startGoogle(wallet);
    vi.stubGlobal('window', {
      location: {
        href: `${callbackBase}?code=auth-code&state=${authorizationState(started)}&scope=openid`
      }
    });
    const replaceUrl = vi.fn();

    const completed = (await wallet.completeOidcRedirectAuth({ replaceUrl })) as Completed;

    expect(completed.wallet.id).toBe(owned.id);
    expect(replaceUrl).toHaveBeenCalledWith(callbackBase);
  });

  it('returns undefined when browser completion runs outside an OIDC callback URL', async () => {
    vi.stubGlobal('window', { location: { href: 'https://app.example/login' } });

    await expect(createWalletClient().completeOidcRedirectAuth()).resolves.toBeUndefined();
  });

  it('signs in through the browser convenience with a requested lifetime and creates a wallet', async () => {
    const { waas, redirectAuthStorage } = setup();
    const wallet = createWalletClient({ redirectAuthStorage });
    const assignUrl = vi.fn();
    const before = Date.now();

    await wallet.signInWithOidcRedirect({
      provider: OmsRelayOidcProviders.google,
      currentUrl: 'https://app.example/login?from=home#section',
      walletSelection: 'automatic',
      sessionLifetimeSeconds: 120,
      assignUrl
    });
    const assigned = new URL(assignUrl.mock.calls[0][0]);
    expect(assigned.searchParams.get('redirect_uri')).toBe(googleRelayRedirectUri);
    expect(redirectUriFromCurrentUrl('http://localhost:5173/?from=home#section')).toBe(
      'http://localhost:5173/'
    );
    const replaceUrl = vi.fn();
    const completed = (await wallet.completeOidcRedirectAuth({
      callbackUrl: `https://app.example/login?code=auth-code&state=${assigned.searchParams.get('state')}`,
      cleanUrl: true,
      replaceUrl
    })) as Completed;

    expect(waas.requestsOf('CompleteAuth')[0].body.lifetime).toBe(120);
    expect(Date.parse(wallet.session!.expiresAt) - before).toBeLessThan(121_000);
    expect(waas.requestsOf('CreateWallet')).toHaveLength(1);
    expect(wallet.activeWallet?.id).toBe(completed.wallet.id);
    expect(replaceUrl).toHaveBeenCalledWith('https://app.example/login');
  });

  it('keeps the session when the browser convenience has nowhere to navigate', async () => {
    const { waas, redirectAuthStorage } = setup();
    const sessionStorage = new MemoryStorageManager();
    const wallet = await signedInClient('user@example.com', {
      redirectAuthStorage,
      sessionStorage
    });
    const before = waas.requests.length;

    await expect(
      wallet.signInWithOidcRedirect({
        provider: OmsRelayOidcProviders.google,
        currentUrl: 'https://app.example/login'
      })
    ).rejects.toThrow('requires assignUrl outside a browser');

    expect(wallet.session).toBeDefined();
    expect(waas.requests).toHaveLength(before);
  });

  it('completes with a pending wallet selection that lists only the wallet type', async () => {
    const { waas, redirectAuthStorage } = setup();
    const evm = waas.addWallet(google);
    waas.addWallet(google, {
      networkFamily: 'solana',
      address: '3gFktQX6vki5M2DzN8Y1ESPUJ4fJ8o6hVQWf8vYvPypD'
    });
    const wallet = createWalletClient({ redirectAuthStorage });
    const started = await startGoogle(wallet, { walletSelection: 'manual' });

    const selection = (await wallet.completeOidcRedirectAuth({
      callbackUrl: `${callbackBase}?code=auth-code&state=${authorizationState(started)}`
    })) as unknown as Selection;

    expect(selection).toMatchObject({
      walletType: WalletType.Ethereum,
      wallets: [{ id: evm.id, type: WalletType.Ethereum, address: evm.address }]
    });
    expect(selection.selectWallet).toEqual(expect.any(Function));
    expect(selection.createAndSelectWallet).toEqual(expect.any(Function));
    expect(wallet.activeWallet).toBeUndefined();
    expect(waas.requestsOf('UseWallet')).toHaveLength(0);
    expect(waas.requestsOf('CreateWallet')).toHaveLength(0);
    expect(redirectAuthStorage.get(testStorageKeys.redirectAuth)).toBeNull();
  });
});

describe('WalletClient OIDC redirect callback checks', () => {
  it('rejects a callback when the signer changed after starting redirect auth', async () => {
    const { waas, redirectAuthStorage } = setup();
    const signer = new MockSigner();
    const wallet = createWalletClient({ redirectAuthStorage, credentialSigner: signer });
    const started = await startGoogle(wallet);
    signer.setCredential('0x04' + '99'.repeat(64));

    await expect(
      wallet.completeOidcRedirectAuth({
        callbackUrl: `${callbackBase}?code=auth-code&state=${authorizationState(started)}`
      })
    ).rejects.toMatchObject({
      code: 'OMS_SESSION_MISSING',
      message: 'OIDC redirect auth signer mismatch'
    });
    expect(waas.requestsOf('CompleteAuth')).toHaveLength(0);
    expect(redirectAuthStorage.get(testStorageKeys.redirectAuth)).toBeNull();
  });

  it('rejects a callback when the signer lost its key after starting redirect auth', async () => {
    const { waas, redirectAuthStorage } = setup();
    const signer = new MockSigner();
    const wallet = createWalletClient({ redirectAuthStorage, credentialSigner: signer });
    const started = await startGoogle(wallet);
    vi.spyOn(signer, 'hasCredential').mockResolvedValue(false);

    await expect(
      wallet.completeOidcRedirectAuth({
        callbackUrl: `${callbackBase}?code=auth-code&state=${authorizationState(started)}`
      })
    ).rejects.toMatchObject({ code: 'OMS_SESSION_MISSING', message: 'No active credential' });
    expect(waas.requestsOf('CompleteAuth')).toHaveLength(0);
  });

  it('cleans the callback URL and pending state when completion fails', async () => {
    const { waas, redirectAuthStorage } = setup();
    waas.fail('CompleteAuth', 'InvalidRequest');
    const wallet = createWalletClient({ redirectAuthStorage });
    const started = await startGoogle(wallet);
    const replaceUrl = vi.fn();

    await expect(
      wallet.completeOidcRedirectAuth({
        callbackUrl: `${callbackBase}?code=auth-code&state=${authorizationState(started)}`,
        cleanUrl: true,
        replaceUrl
      })
    ).rejects.toMatchObject({ operation: 'wallet.completeOidcRedirectAuth' });

    expect(redirectAuthStorage.get(testStorageKeys.redirectAuth)).toBeNull();
    expect(replaceUrl).toHaveBeenCalledWith(callbackBase);
  });

  it.each([
    { field: 'nonce', tampered: { nonce: 'bad-nonce' }, message: 'OIDC state nonce mismatch' },
    { field: 'scope', tampered: { scope: 'other-project' }, message: 'OIDC state scope mismatch' },
    {
      field: 'redirect_uri',
      tampered: { redirect_uri: 'https://other.example/auth/callback' },
      message: 'OIDC state redirect_uri mismatch'
    }
  ])(
    'rejects $field mismatches without clearing pending state or signing in',
    async ({ tampered, message }) => {
      const { waas, redirectAuthStorage } = setup();
      waas.addWallet(google);
      const wallet = createWalletClient({ redirectAuthStorage });
      const started = await startGoogle(wallet);
      const badState = encodeOidcState({
        ...decodeOidcState(authorizationState(started)),
        ...tampered
      });
      const pendingBefore = redirectAuthStorage.get(testStorageKeys.redirectAuth);
      expect(pendingBefore).toBeTruthy();

      await expect(
        wallet.completeOidcRedirectAuth({
          callbackUrl: `${callbackBase}?code=auth-code&state=${badState}`
        })
      ).rejects.toMatchObject({
        code: 'OMS_VALIDATION_ERROR',
        operation: 'wallet.completeOidcRedirectAuth',
        message
      });

      expect(redirectAuthStorage.get(testStorageKeys.redirectAuth)).toBe(pendingBefore);
      expect(wallet.session).toBeUndefined();
      expect(waas.requestsOf('CompleteAuth')).toHaveLength(0);
    }
  );

  it('redeems a callback once when it is completed twice at the same time', async () => {
    const { waas, redirectAuthStorage } = setup();
    waas.addWallet(google);
    const wallet = createWalletClient({ redirectAuthStorage });
    const started = await startGoogle(wallet);
    const complete = () =>
      wallet.completeOidcRedirectAuth({
        callbackUrl: `${callbackBase}?code=auth-code&state=${authorizationState(started)}`
      });

    const [first, second] = await Promise.allSettled([complete(), complete()]);

    expect(first.status).toBe('fulfilled');
    expect(second).toMatchObject({
      status: 'rejected',
      reason: { message: 'No pending OIDC redirect auth found' }
    });
    expect(waas.requestsOf('CompleteAuth')).toHaveLength(1);
  });

  it('keeps a newer redirect pending when an earlier completion finishes', async () => {
    const { waas, redirectAuthStorage } = setup();
    waas.addWallet(google);
    const wallet = createWalletClient({
      redirectAuthStorage,
      credentialSigner: new RotatingSigner()
    });
    const started = await startGoogle(wallet);
    const completeAuth = holdNext('CompleteAuth');

    const older = wallet
      .completeOidcRedirectAuth({
        callbackUrl: `${callbackBase}?code=auth-code&state=${authorizationState(started)}`
      })
      .catch((error: unknown) => error);
    await completeAuth.requestSent;
    await startGoogle(wallet);
    const newer = redirectAuthStorage.get(testStorageKeys.redirectAuth);
    completeAuth.release();

    expect(await older).toMatchObject({ code: 'OMS_SESSION_MISSING' });
    expect(redirectAuthStorage.get(testStorageKeys.redirectAuth)).toBe(newer);
  });

  it('saves no redirect for a start that a sign-out follows at once', async () => {
    const { waas, redirectAuthStorage } = setup();
    const wallet = createWalletClient({ redirectAuthStorage });

    const start = startGoogle(wallet);
    const signOut = wallet.signOut();

    await expect(start).rejects.toMatchObject({ code: 'OMS_SESSION_MISSING' });
    await signOut;
    expect(redirectAuthStorage.get(testStorageKeys.redirectAuth)).toBeNull();
    expect(waas.requests).toHaveLength(0);
  });

  it('does not sign in from a callback that a sign-out follows at once', async () => {
    const { waas, redirectAuthStorage } = setup();
    waas.addWallet(google);
    const wallet = createWalletClient({ redirectAuthStorage });
    const started = await startGoogle(wallet);

    const completion = wallet.completeOidcRedirectAuth({
      callbackUrl: `${callbackBase}?code=auth-code&state=${authorizationState(started)}`
    });
    const signOut = wallet.signOut();

    await expect(completion).rejects.toMatchObject({ code: 'OMS_SESSION_MISSING' });
    await signOut;
    expect(waas.requestsOf('CompleteAuth')).toHaveLength(0);
    expect(wallet.session).toBeUndefined();
  });

  it('names a callback state that is not readable', () => {
    for (const state of ['bogus', btoa('null')]) {
      expect(() => decodeOidcState(state)).toThrow('OIDC state payload is invalid');
    }
  });

  it.each([
    ['access_denied', { code: 'OMS_SIGN_IN_CANCELLED', message: 'The sign-in was cancelled.' }],
    [
      'user_cancelled_authorize',
      { code: 'OMS_SIGN_IN_CANCELLED', message: 'The sign-in was cancelled.' }
    ],
    ['server_error', { code: 'OMS_VALIDATION_ERROR', message: 'Provider said no' }]
  ])(
    'surfaces a %s callback and clears the matching pending state',
    async (providerError, expected) => {
      const { redirectAuthStorage } = setup();
      const wallet = createWalletClient({ redirectAuthStorage });
      const started = await startGoogle(wallet);

      await expect(
        wallet.completeOidcRedirectAuth({
          callbackUrl: `${callbackBase}?error=${providerError}&error_description=Provider%20said%20no&state=${authorizationState(started)}`
        })
      ).rejects.toMatchObject(expected);
      expect(redirectAuthStorage.get(testStorageKeys.redirectAuth)).toBeNull();
    }
  );
});

type Result = Exclude<Awaited<ReturnType<WalletClientImpl['completeOidcRedirectAuth']>>, void>;
type Completed = Extract<Result, { wallet: unknown }>;
type Selection = Extract<Result, { selectWallet: unknown }>;

function createWalletClient(
  params: {
    redirectAuthStorage?: StorageManager;
    sessionStorage?: StorageManager;
    credentialSigner?: CredentialSigner;
    projectId?: string;
  } = {}
): WalletClientImpl {
  return new WalletClientImpl({
    publishableKey: 'publishable-key',
    projectId: params.projectId ?? 'project-id',
    environment: testEnvironment(),
    storage: params.sessionStorage ?? new MemoryStorageManager(),
    redirectAuthStorage: params.redirectAuthStorage,
    credentialSigner: params.credentialSigner ?? new MockSigner(),
    trustedPcr0s: null
  });
}

function authorizationState(result: { authorizationUrl: string }): string {
  const state = new URL(result.authorizationUrl).searchParams.get('state');
  if (!state) throw new Error('Authorization URL is missing state');
  return state;
}
