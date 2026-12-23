import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { WalletClientImpl } from '../src/clients/walletClient';
import { Networks } from '../src/networks';
import { OMSWallet } from '../src/omsWallet';
import { MemoryStorageManager } from '../src/storageManager';
import { sessionStorageKeys } from '../src/utils/storageKeys';
import { WalletType } from '../src/types/waas';
import { testWalletAccount } from './fixtures/walletAccount.js';
import { FakeWaas } from './fixtures/fakeWaas.js';
import {
  MockSigner as FixtureMockSigner,
  RotatingSigner,
  fakeJwt,
  holdNext,
  jsonResponse,
  testCredential,
  listenToSessionChanges,
  sessionChangeReasons,
  testEnvironment,
  testStoredExpiryBounds,
  waasErrorResponse,
  testStorageKeys
} from './fixtures/helpers.js';
vi.mock('../src/attestedFetch', async (importOriginal) =>
  (await import('./fixtures/signInAttestation')).withoutSignInAttestation(importOriginal)
);
vi.mock('../src/internal/protocol/attestation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/internal/protocol/attestation')>()),
  verifyAttestationDocument: vi.fn(async () => undefined)
}));

/** Fixture signer with a `clear` spy for sign-out and expiry cleanup assertions. */
class MockSigner extends FixtureMockSigner {
  clear = vi.fn(async () => {});

  constructor(available = true) {
    super(undefined, available);
  }
}

const CREDENTIAL = '0x04' + '11'.repeat(64);
const ADDRESS_1 = '0x' + '11'.repeat(20);
const ADDRESS_2 = '0x' + '22'.repeat(20);
const SOLANA_ADDRESS = '3gFktQX6vki5M2DzN8Y1ESPUJ4fJ8o6hVQWf8vYvPypD';

beforeEach(() => {
  // Default WaaS for tests that seed storage and send no request of their own: a server without
  // GetCredential, so a restored session's background expiry refresh keeps the local expiry.
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => waasErrorResponse('WebrpcBadRoute'))
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function emailAuth(email = 'user@example.com') {
  return { type: 'email' as const, email };
}

function googleAuth(email = 'user@example.com') {
  return {
    type: 'oidc' as const,
    flow: 'redirect' as const,
    issuer: 'https://accounts.google.com',
    provider: 'google',
    providerLabel: 'Google',
    email
  };
}

const directSessionScope = {
  projectId: 'project-id',
  walletApiUrl: 'https://wallet.example',
  indexerGatewayUrl: 'https://indexer.example'
};

const omsSessionScope = {
  projectId: 'prj_project',
  walletApiUrl: 'https://sandbox-api.dev.polygon-dev.technology',
  indexerGatewayUrl: 'https://sandbox-api.dev.polygon-dev.technology/v1/IndexerGateway/'
};

/** The storage keys of the project `OMSWallet` derives from `pk_dev_sdbx_project_key`. */
const omsStorageKeys = sessionStorageKeys(omsSessionScope.projectId, omsSessionScope.walletApiUrl);

function seedStoredSession(
  storage: MemoryStorageManager,
  params: {
    walletId?: string;
    expiresAt?: string;
    auth?: ReturnType<typeof emailAuth> | ReturnType<typeof googleAuth>;
    scope?: typeof directSessionScope;
    signerCredentialId?: string;
    wallet?: unknown;
    record?: Record<string, unknown>;
    /** Where the record is stored; by default, under its scope's key. */
    key?: string;
  } = {}
): void {
  const scope = params.scope ?? directSessionScope;
  storage.set(
    params.key ?? sessionStorageKeys(scope.projectId, scope.walletApiUrl).session,
    JSON.stringify({
      version: 2,
      scope,
      wallet: params.wallet ?? testWalletAccount(params.walletId ?? 'wallet-id', ADDRESS_1),
      expiresAt: params.expiresAt ?? '2099-01-01T00:00:00Z',
      auth: params.auth ?? emailAuth(),
      signerCredentialId: params.signerCredentialId ?? CREDENTIAL,
      signerKeyType: 'ecdsa-p256-sha256',
      ...testStoredExpiryBounds(params.expiresAt ?? '2099-01-01T00:00:00Z'),
      ...params.record
    })
  );
}

function storedSession(
  storage: MemoryStorageManager,
  key = testStorageKeys.session
): Record<string, any> | null {
  return JSON.parse(storage.get(key) ?? 'null');
}

function installWaas(): FakeWaas {
  const waas = new FakeWaas();
  waas.install();
  return waas;
}

function createClient(
  options: {
    storage?: MemoryStorageManager;
    redirectAuthStorage?: MemoryStorageManager;
    signer?: FixtureMockSigner;
    trustedPcr0s?: string[] | null;
  } = {}
) {
  return new WalletClientImpl({
    publishableKey: 'publishable-key',
    projectId: 'project-id',
    environment: testEnvironment(),
    storage: options.storage ?? new MemoryStorageManager(),
    redirectAuthStorage: options.redirectAuthStorage,
    credentialSigner: options.signer ?? new MockSigner(),
    trustedPcr0s: options.trustedPcr0s === undefined ? null : options.trustedPcr0s
  });
}

/** Adds a wallet the email's identity owns. */
function addEmailWallet(
  waas: FakeWaas,
  email: string,
  id: string,
  wallet: { address?: string; networkFamily?: string } = {}
) {
  return waas.addWallet(waas.emailIdentity(email), { id, ...wallet }, email);
}

/** Sends the email code and answers it; `walletSelection: 'manual'` returns the pending selection. */
async function signIn(
  wallet: WalletClientImpl,
  waas: FakeWaas,
  options: {
    email?: string;
    walletSelection?: 'automatic' | 'manual';
    walletType?: WalletType;
    sessionLifetimeSeconds?: number;
  } = {}
): Promise<any> {
  const email = options.email ?? 'user@example.com';
  await wallet.startEmailAuth({
    email,
    ...(options.sessionLifetimeSeconds
      ? { sessionLifetimeSeconds: options.sessionLifetimeSeconds }
      : {})
  });
  return wallet.completeEmailAuth({
    code: waas.sentCodes.get(email)!,
    ...(options.walletSelection ? { walletSelection: options.walletSelection } : {}),
    ...(options.walletType ? { walletType: options.walletType } : {})
  });
}

/** Holds the first request of `method` after `arm()` until `release()`; install before the client. */
function holdRequest(method: string) {
  const realFetch = fetch;
  let armed = false;
  let release!: () => void;
  let sent!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const requestSent = new Promise<void>((resolve) => (sent = resolve));
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (armed && input.toString().endsWith(`/${method}`)) {
        armed = false;
        sent();
        await gate;
      }
      return realFetch(input, init);
    })
  );
  return {
    arm: () => void (armed = true),
    requestSent,
    release: () => release()
  };
}

const expiredEvent = (wallet: unknown, expiresAt: string, auth = emailAuth()) => ({
  reason: 'expired',
  activeWallet: undefined,
  session: undefined,
  expiredSession: { wallet, session: { expiresAt, auth }, expiredAt: expiresAt }
});

describe('WalletClient session storage', () => {
  it.each([
    {
      label: 'an Ethereum wallet with OIDC auth',
      wallet: testWalletAccount('wallet-id', ADDRESS_1),
      auth: googleAuth()
    },
    {
      label: 'an imported Tron wallet with email auth',
      wallet: {
        id: 'wallet-tron',
        type: 'tron',
        address: 'TNPeeaaFB7K9cmo4uQpcU32zGK8G1NYqeL',
        reference: 'primary',
        keyOrigin: 'imported'
      },
      auth: emailAuth()
    }
  ])('restores the full active wallet and session for $label from storage', ({ wallet, auth }) => {
    const storage = new MemoryStorageManager();
    seedStoredSession(storage, { auth, scope: omsSessionScope, wallet });

    const client = new OMSWallet({
      publishableKey: 'pk_dev_sdbx_project_key',
      storage,
      credentialSigner: new MockSigner()
    });

    expect(client.wallet.activeWallet).toEqual(wallet);
    expect(client.wallet.session).toEqual({ expiresAt: '2099-01-01T00:00:00Z', auth });
  });

  it.each([
    { label: 'a version 1 record from SDK 0.3.x', record: { version: 1 } },
    {
      label: 'an unknown wallet type',
      record: { wallet: { id: 'w', type: 'bitcoin', address: 'bc1', keyOrigin: 'enclave' } }
    },
    {
      label: 'a malformed address',
      record: { wallet: { id: 'w', type: 'ethereum', address: 'not-hex', keyOrigin: 'enclave' } }
    },
    {
      label: 'a wallet without a key origin',
      record: { wallet: { id: 'w', type: 'tron', address: 'TNPeeaaFB7K9cmo4uQpcU32zGK8G1NYqeL' } }
    },
    { label: 'no completed auth', record: { auth: undefined } },
    {
      label: 'a different projectId',
      record: { scope: { ...omsSessionScope, projectId: 'prj_other' } }
    },
    {
      label: 'a different walletApiUrl',
      record: { scope: { ...omsSessionScope, walletApiUrl: 'https://wallet.other.example' } }
    },
    {
      label: 'a different indexerGatewayUrl',
      record: { scope: { ...omsSessionScope, indexerGatewayUrl: 'https://indexer.other.example/' } }
    }
  ])('discards a stored session with $label', ({ record }) => {
    const storage = new MemoryStorageManager();
    seedStoredSession(storage, { scope: omsSessionScope, record });

    const client = new OMSWallet({
      publishableKey: 'pk_dev_sdbx_project_key',
      storage,
      credentialSigner: new MockSigner()
    });

    expect(client.wallet.activeWallet).toBeUndefined();
    expect(client.wallet.session).toBeUndefined();
    expect(storage.get(omsStorageKeys.session)).toBeFalsy();
  });

  it('keeps the sessions of other projects and environments on the same storage apart', () => {
    const storage = new MemoryStorageManager();
    const otherProject = { ...omsSessionScope, projectId: 'prj_other' };
    const otherEnvironment = {
      projectId: 'prj_project',
      walletApiUrl: 'https://sandbox-api.polygon.technology',
      indexerGatewayUrl: 'https://sandbox-api.polygon.technology/v1/IndexerGateway/'
    };
    seedStoredSession(storage, { scope: otherProject, walletId: 'wallet-other-project' });
    seedStoredSession(storage, { scope: otherEnvironment, walletId: 'wallet-other-environment' });
    seedStoredSession(storage, { scope: omsSessionScope });
    const keysOf = (scope: typeof omsSessionScope) =>
      sessionStorageKeys(scope.projectId, scope.walletApiUrl).session;
    const otherProjectRecord = storage.get(keysOf(otherProject));
    const otherEnvironmentRecord = storage.get(keysOf(otherEnvironment));

    const client = new OMSWallet({
      publishableKey: 'pk_dev_sdbx_project_key',
      storage,
      credentialSigner: new MockSigner()
    });

    expect(client.wallet.activeWallet?.id).toBe('wallet-id');
    expect(storage.get(keysOf(otherProject))).toBe(otherProjectRecord);
    expect(storage.get(keysOf(otherEnvironment))).toBe(otherEnvironmentRecord);
    expect(keysOf(otherProject)).not.toBe(keysOf(otherEnvironment));
  });

  it('returns the same frozen active wallet and session until they change', async () => {
    // The restore reads the expiry; its answer is the only change this test makes.
    const expiresAt = '2099-02-01T00:00:00Z';
    let answerReads!: () => void;
    const answered = new Promise<void>((resolve) => (answerReads = resolve));
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        await answered;
        return jsonResponse({ credential: { ...testCredential(), expiresAt } });
      })
    );
    const storage = new MemoryStorageManager();
    seedStoredSession(storage, { scope: omsSessionScope });
    const wallet = new OMSWallet({
      publishableKey: 'pk_dev_sdbx_project_key',
      storage,
      credentialSigner: new MockSigner()
    }).wallet;
    const activeWallet = wallet.activeWallet;
    const session = wallet.session;

    expect(wallet.activeWallet).toBe(activeWallet);
    expect(wallet.session).toBe(session);
    expect(Object.isFrozen(activeWallet)).toBe(true);
    expect(Object.isFrozen(session)).toBe(true);
    expect(Object.isFrozen(session?.auth)).toBe(true);
    expect(() => {
      (activeWallet as any).address = ADDRESS_2;
    }).toThrow(TypeError);

    answerReads();
    await vi.waitFor(() => expect(wallet.session?.expiresAt).toBe(expiresAt));

    // Only the expiry changed: the wallet keeps its object, the session gets a new one.
    expect(wallet.activeWallet).toBe(activeWallet);
    expect(wallet.session).not.toBe(session);
    expect(wallet.session?.expiresAt).toBe('2099-02-01T00:00:00Z');
  });

  it('rejects a restored session when the configured signer does not match', async () => {
    const storage = new MemoryStorageManager();
    seedStoredSession(storage, { signerCredentialId: '0x04' + '33'.repeat(64) });
    const signer = new MockSigner();
    const wallet = createClient({ storage, signer });

    await expect(
      wallet.signMessage({ network: Networks.polygon, message: 'hello' })
    ).rejects.toMatchObject({ code: 'OMS_SESSION_MISSING', operation: 'wallet.signMessage' });
    expect(wallet.activeWallet).toBeUndefined();
    expect(storage.get(testStorageKeys.session)).toBeNull();
    expect(signer.clear).toHaveBeenCalledOnce();
  });

  it('restores a session signed in with email auth and signs with it', async () => {
    const waas = installWaas();
    const storage = new MemoryStorageManager();
    const wallet = createClient({ storage });
    const added = addEmailWallet(waas, 'user@example.com', 'wallet-id', { address: ADDRESS_1 });

    const result = await signIn(wallet, waas, { sessionLifetimeSeconds: 120 });

    expect(result).toMatchObject({
      wallet: { id: 'wallet-id', type: WalletType.Ethereum, address: added.address },
      wallets: [{ id: 'wallet-id' }]
    });
    expect(waas.requestsOf('CompleteAuth')[0].body).toMatchObject({ lifetime: 120 });
    const expiresAt = waas.credentialOf(CREDENTIAL)!.expiresAt;
    expect(Date.parse(expiresAt) - Date.now()).toBeLessThanOrEqual(120_000);
    expect(wallet.session).toEqual({ expiresAt, auth: emailAuth() });
    expect(storedSession(storage)).toMatchObject({
      expiresAt,
      auth: emailAuth(),
      signerCredentialId: CREDENTIAL,
      signerKeyType: 'ecdsa-p256-sha256'
    });

    const restored = createClient({ storage });
    expect(restored.activeWallet?.id).toBe('wallet-id');
    await expect(restored.signMessage({ network: Networks.amoy, message: 'test' })).resolves.toBe(
      '0x' + 'ab'.repeat(65)
    );
  });

  it('shares one completion between concurrent calls for the same auth attempt', async () => {
    const waas = installWaas();
    const wallet = createClient();
    addEmailWallet(waas, 'user@example.com', 'wallet-id');
    await wallet.startEmailAuth({ email: 'user@example.com' });
    const code = waas.sentCodes.get('user@example.com')!;

    const [first, second] = await Promise.all([
      wallet.completeEmailAuth({ code }),
      wallet.completeEmailAuth({ code })
    ]);

    expect(waas.requestsOf('CompleteAuth')).toHaveLength(1);
    expect(first.wallet.id).toBe('wallet-id');
    expect(second.wallet.id).toBe('wallet-id');
  });

  it('allows retrying email auth completion after a failed request', async () => {
    const waas = installWaas();
    const wallet = createClient();
    addEmailWallet(waas, 'user@example.com', 'wallet-id');
    let failed = false;
    waas.on('CompleteAuth', () => {
      if (failed) return undefined;
      failed = true;
      throw new Error('temporary CompleteAuth failure');
    });
    await wallet.startEmailAuth({ email: 'user@example.com' });
    const code = waas.sentCodes.get('user@example.com')!;

    await expect(wallet.completeEmailAuth({ code })).rejects.toMatchObject({
      operation: 'wallet.completeEmailAuth'
    });
    await expect(wallet.completeEmailAuth({ code })).resolves.toMatchObject({
      wallet: { id: 'wallet-id' }
    });
  });

  it('does not persist a stale email auth after a newer email auth starts', async () => {
    const waas = installWaas();
    const hold = holdRequest('CompleteAuth');
    const signer = new MockSigner();
    // A new auth flow replaces the signing key, as the default WebCrypto signer does, so its
    // requests do not wait for the old credential's request in flight.
    let keys = 0;
    signer.clear = vi.fn(async () => signer.setCredential('0x04' + `${++keys + 1}`.repeat(128)));
    const wallet = createClient({ signer });
    addEmailWallet(waas, 'old@example.com', 'wallet-old');
    addEmailWallet(waas, 'new@example.com', 'wallet-new', { address: ADDRESS_2 });
    await wallet.startEmailAuth({ email: 'old@example.com' });
    const staleCode = waas.sentCodes.get('old@example.com')!;
    hold.arm();

    const stale = wallet.completeEmailAuth({ code: staleCode });
    await hold.requestSent;
    await wallet.startEmailAuth({ email: 'new@example.com' });
    hold.release();

    await expect(stale).rejects.toMatchObject({
      code: 'OMS_SESSION_MISSING',
      operation: 'wallet.completeEmailAuth',
      message: 'Email auth attempt is no longer active'
    });
    expect(wallet.activeWallet).toBeUndefined();
    await expect(
      wallet.completeEmailAuth({ code: waas.sentCodes.get('new@example.com')! })
    ).resolves.toMatchObject({ wallet: { id: 'wallet-new' } });
    expect(wallet.activeWallet?.address).toBe(ADDRESS_2);
    expect(wallet.session?.auth).toEqual(emailAuth('new@example.com'));
  });

  it('finds a requested wallet type on a later wallet page instead of creating one', async () => {
    const waas = installWaas();
    waas.walletPageSize = 1;
    addEmailWallet(waas, 'user@example.com', 'wallet-1');
    addEmailWallet(waas, 'user@example.com', 'wallet-2', {
      networkFamily: 'solana',
      address: SOLANA_ADDRESS
    });

    const result = await signIn(createClient(), waas, { walletType: WalletType.Solana });

    expect(result.wallet).toMatchObject({ id: 'wallet-2', address: SOLANA_ADDRESS });
    expect(result.wallets.map((wallet: { id: string }) => wallet.id)).toEqual([
      'wallet-1',
      'wallet-2'
    ]);
    expect(waas.requestsOf('CreateWallet')).toHaveLength(0);
  });

  it('lists every wallet page from an active session', async () => {
    const waas = installWaas();
    waas.walletPageSize = 1;
    const wallet = createClient();
    addEmailWallet(waas, 'user@example.com', 'wallet-1');
    addEmailWallet(waas, 'user@example.com', 'wallet-2');
    addEmailWallet(waas, 'user@example.com', 'wallet-3');
    await signIn(wallet, waas);

    expect((await wallet.listWallets()).map((account) => account.id)).toEqual([
      'wallet-1',
      'wallet-2',
      'wallet-3'
    ]);
  });

  it('switches to an existing wallet and creates a new one from an active session', async () => {
    const waas = installWaas();
    const storage = new MemoryStorageManager();
    const wallet = createClient({ storage });
    addEmailWallet(waas, 'user@example.com', 'wallet-1');
    addEmailWallet(waas, 'user@example.com', 'wallet-2', { address: ADDRESS_2 });
    await signIn(wallet, waas);

    await expect(wallet.useWallet({ walletId: 'wallet-2' })).resolves.toEqual({
      wallet: expect.objectContaining({ id: 'wallet-2', address: ADDRESS_2 })
    });
    expect(storedSession(storage)).toMatchObject({ wallet: { id: 'wallet-2' } });
    await wallet.signMessage({ network: Networks.polygon, message: 'hello' });
    expect(waas.requestsOf('SignMessage')[0].body).toMatchObject({ walletId: 'wallet-2' });

    const created = await wallet.createWallet({
      walletType: WalletType.Ethereum,
      reference: 'fresh'
    });

    expect(wallet.activeWallet?.id).toBe(created.wallet.id);
    expect(waas.ownersOf(created.wallet.id)).toEqual([waas.emailIdentity('user@example.com')]);
    expect(waas.requestsOf('CreateWallet')[0].body).toMatchObject({
      networkFamily: 'evm',
      reference: 'fresh'
    });
  });

  it('keeps a newer sign-in when a wallet switch of the earlier one finishes late', async () => {
    const waas = installWaas();
    addEmailWallet(waas, 'user@example.com', 'wallet-1');
    addEmailWallet(waas, 'user@example.com', 'wallet-2');
    const storage = new MemoryStorageManager();
    const wallet = createClient({ storage, signer: new RotatingSigner() });
    await signIn(wallet, waas);
    const useWallet = holdNext('UseWallet');

    const late = wallet.useWallet({ walletId: 'wallet-2' }).catch((error: unknown) => error);
    await useWallet.requestSent;
    await wallet.signOut();
    await signIn(wallet, waas);
    const record = storedSession(storage);
    useWallet.release();

    expect(await late).toMatchObject({
      code: 'OMS_SESSION_MISSING',
      operation: 'wallet.useWallet'
    });
    expect(storedSession(storage)).toEqual(record);
    expect(wallet.activeWallet?.id).toBe('wallet-1');
  });

  it('keeps the newest email attempt when an earlier start is answered late', async () => {
    const waas = installWaas();
    const wallet = createClient({ signer: new RotatingSigner() });
    const commit = holdNext('CommitVerifier');

    const older = wallet
      .startEmailAuth({ email: 'older@example.com' })
      .catch((error: unknown) => error);
    await commit.requestSent;
    await wallet.startEmailAuth({ email: 'newer@example.com' });
    commit.release();

    expect(await older).toMatchObject({
      code: 'OMS_SESSION_MISSING',
      operation: 'wallet.startEmailAuth'
    });
    await wallet.completeEmailAuth({ code: waas.sentCodes.get('newer@example.com')! });
    expect(wallet.session?.auth.email).toBe('newer@example.com');
  });

  it('forgets an email start that a sign-out overtakes', async () => {
    installWaas();
    const wallet = createClient({ signer: new RotatingSigner() });
    const commit = holdNext('CommitVerifier');

    const start = wallet
      .startEmailAuth({ email: 'user@example.com' })
      .catch((error: unknown) => error);
    await commit.requestSent;
    await wallet.signOut();
    commit.release();

    expect(await start).toMatchObject({ code: 'OMS_SESSION_MISSING' });
    await expect(wallet.completeEmailAuth({ code: '000000' })).rejects.toMatchObject({
      message: 'No email sign-in in progress. Call startEmailAuth first.'
    });
  });

  it('drops an active wallet switch that sign-out invalidated while in flight', async () => {
    const waas = installWaas();
    const hold = holdRequest('UseWallet');
    const storage = new MemoryStorageManager();
    const wallet = createClient({ storage });
    addEmailWallet(waas, 'user@example.com', 'wallet-1');
    addEmailWallet(waas, 'user@example.com', 'wallet-2');
    await signIn(wallet, waas);
    hold.arm();

    const staleUse = wallet.useWallet({ walletId: 'wallet-2' });
    await hold.requestSent;
    await wallet.signOut();
    hold.release();

    await expect(staleUse).rejects.toMatchObject({
      code: 'OMS_SESSION_MISSING',
      operation: 'wallet.useWallet',
      message: 'No active wallet session. Sign in first with startEmailAuth or signInAsGuest.'
    });
    expect(wallet.activeWallet).toBeUndefined();
    expect(storage.get(testStorageKeys.session)).toBeNull();
  });
});

describe('WalletClient sign-out and session expiry', () => {
  it('clears wallet, signer, stored and pending state on sign-out', async () => {
    const waas = installWaas();
    const signer = new MockSigner();
    const storage = new MemoryStorageManager();
    const redirectAuthStorage = new MemoryStorageManager();
    const wallet = createClient({ storage, redirectAuthStorage, signer });
    await signIn(wallet, waas);
    redirectAuthStorage.set(testStorageKeys.redirectAuth, '{"verifier":"old"}');
    signer.clear.mockClear();

    await wallet.signOut();

    expect(wallet.activeWallet).toBeUndefined();
    expect(wallet.session).toBeUndefined();
    expect(storage.get(testStorageKeys.session)).toBeNull();
    expect(redirectAuthStorage.get(testStorageKeys.redirectAuth)).toBeNull();
    expect(signer.clear).toHaveBeenCalledOnce();

    await wallet.startEmailAuth({ email: 'user@example.com' });
    await wallet.signOut();
    await expect(wallet.completeEmailAuth({ code: '123456' })).rejects.toMatchObject({
      code: 'OMS_SESSION_MISSING',
      operation: 'wallet.completeEmailAuth',
      message: 'No email sign-in in progress. Call startEmailAuth first.'
    });
  });

  it('clears an existing session before starting email auth', async () => {
    const waas = installWaas();
    const signer = new MockSigner();
    const storage = new MemoryStorageManager();
    const redirectAuthStorage = new MemoryStorageManager();
    const wallet = createClient({ storage, redirectAuthStorage, signer });
    await signIn(wallet, waas, { email: 'old@example.com' });
    redirectAuthStorage.set(testStorageKeys.redirectAuth, '{"verifier":"old"}');
    signer.clear.mockClear();

    await wallet.startEmailAuth({ email: 'new@example.com' });

    expect(wallet.activeWallet).toBeUndefined();
    expect(storage.get(testStorageKeys.session)).toBeNull();
    expect(redirectAuthStorage.get(testStorageKeys.redirectAuth)).toBeNull();
    expect(signer.clear).toHaveBeenCalledOnce();
  });

  it('ends a stored session whose signing key is gone as expired, keeping its record', async () => {
    const storage = new MemoryStorageManager();
    seedStoredSession(storage);

    const wallet = createClient({ storage, signer: new MockSigner(false) });
    const onSessionChange = listenToSessionChanges(wallet);

    await vi.waitFor(() => expect(sessionChangeReasons(onSessionChange)).toEqual(['expired']));
    expect(wallet.activeWallet).toBeUndefined();
    expect(storage.get(testStorageKeys.session)).not.toBeNull();
  });

  it.each([
    { label: 'clears the key', cleanupFails: false },
    { label: 'fails to clear the key', cleanupFails: true }
  ])(
    'ends a session WaaS reports expired, retains its metadata and notifies when WaaS $label',
    async ({ cleanupFails }) => {
      const waas = installWaas();
      const storage = new MemoryStorageManager();
      const signer = new MockSigner();
      const wallet = createClient({ storage, signer });
      addEmailWallet(waas, 'user@example.com', 'wallet-id', { address: ADDRESS_1 });
      await signIn(wallet, waas);
      const onSessionChange = listenToSessionChanges(wallet);
      const expiresAt = wallet.session!.expiresAt;
      signer.clear.mockClear();
      if (cleanupFails) signer.clear.mockRejectedValueOnce(new Error('clear failed'));
      waas.expireCredential(CREDENTIAL);

      await expect(
        wallet.signMessage({ network: Networks.polygon, message: 'hello' })
      ).rejects.toMatchObject({
        code: 'OMS_SESSION_EXPIRED',
        operation: 'wallet.signMessage',
        message: 'Wallet session expired'
      });

      expect(wallet.session).toBeUndefined();
      expect(storedSession(storage)).toMatchObject({
        wallet: { id: 'wallet-id', address: ADDRESS_1 },
        auth: emailAuth()
      });
      expect(signer.clear).toHaveBeenCalledOnce();
      const event = expiredEvent(
        expect.objectContaining({ id: 'wallet-id', address: ADDRESS_1 }),
        expiresAt
      );
      expect(onSessionChange).toHaveBeenLastCalledWith(event);

      const lateListener = listenToSessionChanges(wallet);
      await vi.waitFor(() => expect(lateListener).toHaveBeenCalled());
      expect(lateListener).toHaveBeenLastCalledWith(event);
    }
  );

  it('does not restore an expired stored session, replays its expiry until sign-out and keeps the record', async () => {
    const storage = new MemoryStorageManager();
    const signer = new MockSigner();
    seedStoredSession(storage, { expiresAt: '2000-01-01T00:00:00Z', scope: omsSessionScope });
    const create = () =>
      new OMSWallet({
        publishableKey: 'pk_dev_sdbx_project_key',
        storage,
        credentialSigner: signer
      }).wallet;

    const client = create();
    const onSessionChange = listenToSessionChanges(client);

    expect(client.session).toBeUndefined();
    expect(storedSession(storage, omsStorageKeys.session)).toMatchObject({
      wallet: { id: 'wallet-id' },
      expiresAt: '2000-01-01T00:00:00Z'
    });
    await vi.waitFor(() => expect(onSessionChange).toHaveBeenCalled());
    expect(signer.clear).toHaveBeenCalledOnce();
    const expected = expiredEvent(
      testWalletAccount('wallet-id', ADDRESS_1),
      '2000-01-01T00:00:00Z'
    );
    expect(onSessionChange).toHaveBeenLastCalledWith(expected);

    const next = listenToSessionChanges(create());
    await vi.waitFor(() => expect(next).toHaveBeenCalled());
    expect(next).toHaveBeenLastCalledWith(expected);

    await client.signOut();
    const afterSignOut = listenToSessionChanges(client);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(afterSignOut).not.toHaveBeenCalled();
  });

  it('expires an active session when its expiry time is reached', async () => {
    const waas = installWaas();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    const signer = new MockSigner();
    const storage = new MemoryStorageManager();
    const wallet = createClient({ storage, signer });
    addEmailWallet(waas, 'user@example.com', 'wallet-id', { address: ADDRESS_1 });
    await signIn(wallet, waas, { sessionLifetimeSeconds: 120 });
    const onSessionChange = listenToSessionChanges(wallet);
    signer.clear.mockClear();

    await vi.advanceTimersByTimeAsync(119_999);
    expect(sessionChangeReasons(onSessionChange)).toEqual([]);
    expect(wallet.activeWallet?.address).toBe(ADDRESS_1);
    await vi.advanceTimersByTimeAsync(1);

    expect(wallet.session).toBeUndefined();
    expect(storedSession(storage)).toMatchObject({
      wallet: { id: 'wallet-id' },
      expiresAt: '2026-01-01T00:02:00.000Z'
    });
    expect(signer.clear).toHaveBeenCalledOnce();
    expect(onSessionChange).toHaveBeenLastCalledWith(
      expiredEvent(expect.objectContaining({ id: 'wallet-id' }), '2026-01-01T00:02:00.000Z')
    );
  });

  it('reports a sign-out once and cancels the session expiry timer', async () => {
    const waas = installWaas();
    vi.useFakeTimers();
    const wallet = createClient();
    await signIn(wallet, waas, { sessionLifetimeSeconds: 120 });
    const onSessionChange = listenToSessionChanges(wallet);

    await wallet.signOut();
    await vi.advanceTimersByTimeAsync(120_000);

    expect(sessionChangeReasons(onSessionChange)).toEqual(['signedOut']);
  });

  it('does not let an old expiry timer clear a replacement session', async () => {
    const waas = installWaas();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    const signer = new MockSigner();
    const wallet = createClient({ signer });
    await signIn(wallet, waas, { email: 'old@example.com', sessionLifetimeSeconds: 120 });
    await signIn(wallet, waas, { email: 'new@example.com', sessionLifetimeSeconds: 240 });
    const onSessionChange = listenToSessionChanges(wallet);
    const newWalletId = wallet.activeWallet!.id;

    await vi.advanceTimersByTimeAsync(120_000);
    expect(wallet.activeWallet?.id).toBe(newWalletId);
    expect(wallet.session?.auth).toEqual(emailAuth('new@example.com'));
    expect(sessionChangeReasons(onSessionChange)).toEqual([]);

    await vi.advanceTimersByTimeAsync(120_000);
    expect(wallet.activeWallet).toBeUndefined();
    expect(onSessionChange).toHaveBeenLastCalledWith(
      expiredEvent(
        expect.objectContaining({ id: newWalletId }),
        '2026-01-01T00:04:00.000Z',
        emailAuth('new@example.com')
      )
    );
  });

  it('expires a pending manual wallet selection with its session', async () => {
    const waas = installWaas();
    vi.useFakeTimers();
    const signer = new MockSigner();
    const wallet = createClient({ signer });
    addEmailWallet(waas, 'user@example.com', 'wallet-1');
    addEmailWallet(waas, 'user@example.com', 'wallet-2');
    const selection = await signIn(wallet, waas, {
      walletSelection: 'manual',
      sessionLifetimeSeconds: 120
    });
    const onSessionChange = listenToSessionChanges(wallet);
    signer.clear.mockClear();

    await vi.advanceTimersByTimeAsync(120_000);

    expect(wallet.session).toBeUndefined();
    expect(signer.clear).toHaveBeenCalledOnce();
    expect(onSessionChange).toHaveBeenLastCalledWith(
      expect.objectContaining({
        reason: 'expired',
        expiredSession: expect.objectContaining({ wallet: undefined })
      })
    );
    await expect(selection.selectWallet({ walletId: 'wallet-1' })).rejects.toMatchObject({
      code: 'OMS_WALLET_SELECTION_STALE'
    });
  });
});

describe('PendingWalletSelection', () => {
  it('offers only the wallets of the requested type and activates a listed one', async () => {
    const waas = installWaas();
    waas.walletPageSize = 1;
    const storage = new MemoryStorageManager();
    const wallet = createClient({ storage });
    addEmailWallet(waas, 'user@example.com', 'wallet-1');
    addEmailWallet(waas, 'user@example.com', 'wallet-other', {
      networkFamily: 'solana',
      address: SOLANA_ADDRESS
    });
    addEmailWallet(waas, 'user@example.com', 'wallet-2', { address: ADDRESS_2 });

    const selection = await signIn(wallet, waas, { walletSelection: 'manual' });

    expect(selection.walletType).toBe(WalletType.Ethereum);
    expect(selection.wallets.map((account: { id: string }) => account.id)).toEqual([
      'wallet-1',
      'wallet-2'
    ]);
    expect(wallet.activeWallet).toBeUndefined();

    selection.wallets.push({ ...selection.wallets[0], id: 'wallet-forged' });
    selection.wallets[0].id = 'wallet-forged';
    const requestsBefore = waas.requests.length;
    for (const walletId of ['wallet-forged', 'wallet-other']) {
      await expect(selection.selectWallet({ walletId })).rejects.toMatchObject({
        code: 'OMS_WALLET_SELECTION_UNAVAILABLE',
        operation: 'wallet.pendingWalletSelection.selectWallet'
      });
    }
    expect(waas.requests).toHaveLength(requestsBefore);

    const activated = await selection.selectWallet({ walletId: 'wallet-2' });

    expect(activated.wallet.address).toBe(ADDRESS_2);
    expect(wallet.activeWallet?.address).toBe(ADDRESS_2);
    expect(wallet.session?.auth).toEqual(emailAuth());
    expect(storedSession(storage)).toMatchObject({ wallet: { id: 'wallet-2' }, auth: emailAuth() });
  });

  it('creates a wallet of the requested type', async () => {
    const waas = installWaas();
    const wallet = createClient();
    const created = {
      id: 'wallet-new',
      networkFamily: 'solana',
      keyOrigin: 'enclave',
      address: SOLANA_ADDRESS,
      reference: 'fresh'
    };
    waas.on('CreateWallet', () => Response.json({ wallet: created }));
    const selection = await signIn(wallet, waas, {
      walletType: WalletType.Solana,
      walletSelection: 'manual'
    });

    const result = await selection.createAndSelectWallet({ reference: 'fresh' });

    expect(result.wallet).toMatchObject({ id: 'wallet-new', type: WalletType.Solana });
    expect(waas.requestsOf('CreateWallet')[0].body).toMatchObject({
      networkFamily: 'solana',
      reference: 'fresh'
    });
    expect(wallet.activeWallet?.address).toBe(SOLANA_ADDRESS);
  });

  it.each(['manual', 'automatic'] as const)(
    'refuses a stale selection, before any request, after a newer %s sign-in',
    async (secondSelection) => {
      const waas = installWaas();
      const wallet = createClient();
      addEmailWallet(waas, 'first@example.com', 'wallet-first');
      addEmailWallet(waas, 'second@example.com', 'wallet-second', { address: ADDRESS_2 });
      const stale = await signIn(wallet, waas, {
        email: 'first@example.com',
        walletSelection: 'manual'
      });
      await signIn(wallet, waas, { email: 'second@example.com', walletSelection: secondSelection });
      const requestsBefore = waas.requests.length;

      await expect(stale.selectWallet({ walletId: 'wallet-first' })).rejects.toMatchObject({
        code: 'OMS_WALLET_SELECTION_STALE'
      });
      await expect(stale.createAndSelectWallet({ reference: 'stale' })).rejects.toMatchObject({
        code: 'OMS_WALLET_SELECTION_STALE'
      });

      expect(waas.requests).toHaveLength(requestsBefore);
      expect(wallet.activeWallet?.id).toBe(
        secondSelection === 'manual' ? undefined : 'wallet-second'
      );
    }
  );

  it.each<[string, (signer: MockSigner) => unknown, string]>([
    [
      'holds no key',
      (signer) => vi.spyOn(signer, 'hasCredential').mockResolvedValue(false),
      'OMS_SESSION_MISSING'
    ],
    [
      'holds another key',
      (signer) => signer.setCredential('0x04' + '99'.repeat(64)),
      'OMS_WALLET_SELECTION_STALE'
    ],
    [
      'signs with another algorithm',
      (signer) => Object.assign(signer, { signingAlgorithm: 'ecdsa-p256k-eip191' }),
      'OMS_WALLET_SELECTION_STALE'
    ]
  ])(
    'refuses a selection, before any request, when the signer %s',
    async (_label, change, code) => {
      const waas = installWaas();
      addEmailWallet(waas, 'user@example.com', 'wallet-1');
      const signer = new MockSigner();
      const selection = await signIn(createClient({ signer }), waas, { walletSelection: 'manual' });
      const requestsBefore = waas.requests.length;
      change(signer);

      await expect(selection.selectWallet({ walletId: 'wallet-1' })).rejects.toMatchObject({
        code
      });
      expect(waas.requests).toHaveLength(requestsBefore);
    }
  );

  it('refuses a selection that was already used, before any request', async () => {
    const waas = installWaas();
    addEmailWallet(waas, 'user@example.com', 'wallet-1');
    const selection = await signIn(createClient(), waas, { walletSelection: 'manual' });
    await selection.selectWallet({ walletId: 'wallet-1' });
    const requestsBefore = waas.requests.length;

    await expect(selection.createAndSelectWallet({ reference: 'again' })).rejects.toMatchObject({
      code: 'OMS_WALLET_SELECTION_STALE'
    });
    expect(waas.requests).toHaveLength(requestsBefore);
  });

  it('sends one create request for concurrent calls', async () => {
    const waas = installWaas();
    const hold = holdRequest('CreateWallet');
    const selection = await signIn(createClient(), waas, { walletSelection: 'manual' });
    hold.arm();

    const first = selection.createAndSelectWallet({ reference: 'fresh' });
    const second = selection.createAndSelectWallet({ reference: 'fresh' });

    await expect(second).rejects.toMatchObject({ code: 'OMS_WALLET_SELECTION_IN_FLIGHT' });
    await hold.requestSent;
    hold.release();
    await expect(first).resolves.toMatchObject({ wallet: { type: WalletType.Ethereum } });
    expect(waas.requestsOf('CreateWallet')).toHaveLength(1);
  });

  it('can retry a failed create, as the selection was not consumed', async () => {
    const waas = installWaas();
    const selection = await signIn(createClient(), waas, { walletSelection: 'manual' });
    let failed = false;
    waas.on('CreateWallet', () => {
      if (failed) return undefined;
      failed = true;
      throw new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } });
    });

    await expect(selection.createAndSelectWallet({ reference: 'fresh' })).rejects.toMatchObject({
      code: 'OMS_REQUEST_FAILED'
    });
    await expect(selection.createAndSelectWallet({ reference: 'fresh' })).resolves.toMatchObject({
      wallet: { type: WalletType.Ethereum }
    });
  });

  it('drops a create that a newer sign-in invalidated while in flight', async () => {
    const waas = installWaas();
    const hold = holdRequest('CreateWallet');
    const signer = new MockSigner();
    const wallet = createClient({ signer });
    addEmailWallet(waas, 'second@example.com', 'wallet-second', { address: ADDRESS_2 });
    const selection = await signIn(wallet, waas, {
      email: 'first@example.com',
      walletSelection: 'manual'
    });
    hold.arm();

    const staleCreate = selection.createAndSelectWallet({ reference: 'stale' });
    await hold.requestSent;
    // A new email auth starts with a new signing key, so its requests do not wait for the old one.
    signer.setCredential('0x04' + '22'.repeat(64));
    await signIn(wallet, waas, { email: 'second@example.com' });
    hold.release();

    await expect(staleCreate).rejects.toMatchObject({ code: 'OMS_WALLET_SELECTION_STALE' });
    expect(wallet.activeWallet?.address).toBe(ADDRESS_2);
  });

  it('stays usable when a sign-in it replaced finishes late', async () => {
    const waas = installWaas();
    addEmailWallet(waas, 'user@example.com', 'wallet-1');
    const wallet = createClient({ signer: new RotatingSigner() });
    const completeAuth = holdNext('CompleteAuth');
    const issuer = 'https://accounts.google.com';

    const older = wallet
      .signInWithOidcIdToken({
        idToken: fakeJwt({ iss: issuer, sub: 'google-sub-1', exp: 1_910_000_100 }),
        issuer,
        audience: 'google-client-id'
      })
      .catch((error: unknown) => error);
    await completeAuth.requestSent;
    const selection = await signIn(wallet, waas, { walletSelection: 'manual' });
    completeAuth.release();

    expect(await older).toMatchObject({ code: 'OMS_SESSION_MISSING' });
    await expect(selection.selectWallet({ walletId: 'wallet-1' })).resolves.toMatchObject({
      wallet: { id: 'wallet-1' }
    });
  });

  it('refuses the public activation methods while a manual selection is pending', async () => {
    const waas = installWaas();
    const wallet = createClient();
    addEmailWallet(waas, 'user@example.com', 'wallet-1');
    await signIn(wallet, waas, { walletSelection: 'manual' });

    await expect(wallet.listWallets()).resolves.toHaveLength(1);
    await expect(wallet.useWallet({ walletId: 'wallet-1' })).rejects.toMatchObject({
      code: 'OMS_SESSION_MISSING',
      operation: 'wallet.useWallet',
      message: 'No active wallet session. Sign in first with startEmailAuth or signInAsGuest.'
    });
    await expect(
      wallet.createWallet({ walletType: WalletType.Ethereum, reference: 'fresh' })
    ).rejects.toMatchObject({
      code: 'OMS_SESSION_MISSING',
      operation: 'wallet.createWallet'
    });
    expect(waas.requestsOf('UseWallet')).toHaveLength(0);
    expect(waas.requestsOf('CreateWallet')).toHaveLength(0);
  });

  it('serializes an import with every pending selection action', async () => {
    const waas = installWaas();
    const wallet = createClient({ trustedPcr0s: ['1'.repeat(96)] });
    addEmailWallet(waas, 'user@example.com', 'wallet-1');
    const selection = await signIn(wallet, waas, { walletSelection: 'manual' });
    let finishImport!: (response: Response) => void;
    waas.on('ImportWallet', () => new Promise<Response>((resolve) => (finishImport = resolve)));
    const importParams = {
      walletType: WalletType.Ethereum,
      keyMaterial: {
        keyId: 'key-1',
        cipherSuite: 'p256-sha256-aes256gcm' as const,
        encapsulatedKey: 'AQID',
        ciphertext: 'BAUG'
      }
    };

    const firstImport = wallet.importEncryptedWallet(importParams);
    await vi.waitFor(() => expect(waas.requestsOf('ImportWallet')).toHaveLength(1));

    await expect(wallet.importEncryptedWallet(importParams)).rejects.toMatchObject({
      code: 'OMS_WALLET_SELECTION_IN_FLIGHT',
      operation: 'wallet.importEncryptedWallet'
    });
    await expect(selection.selectWallet({ walletId: 'wallet-1' })).rejects.toMatchObject({
      code: 'OMS_WALLET_SELECTION_IN_FLIGHT',
      operation: 'wallet.pendingWalletSelection.selectWallet'
    });
    await expect(selection.createAndSelectWallet()).rejects.toMatchObject({
      code: 'OMS_WALLET_SELECTION_IN_FLIGHT',
      operation: 'wallet.pendingWalletSelection.createAndSelectWallet'
    });
    expect(waas.requestsOf('ImportWallet')).toHaveLength(1);
    expect(waas.requestsOf('UseWallet')).toHaveLength(0);
    expect(waas.requestsOf('CreateWallet')).toHaveLength(0);

    const imported = {
      id: 'wallet-imported',
      networkFamily: 'evm',
      keyOrigin: 'imported',
      address: ADDRESS_2
    };
    finishImport(
      new Response(JSON.stringify({ wallet: imported }), {
        headers: { 'Content-Type': 'application/json', 'X-Attestation-Document': 'document' }
      })
    );
    await expect(firstImport).resolves.toMatchObject({ wallet: { id: 'wallet-imported' } });
  });
});

describe('the key a sign-in is recorded under', () => {
  it('is the one that signed it, even if the signer holds another once WaaS answers', async () => {
    const waas = installWaas();
    const signer = new MockSigner();
    const wallet = createClient({ signer });
    addEmailWallet(waas, 'user@example.com', 'wallet-1');
    waas.on('CompleteAuth', () => {
      signer.setCredential('0x04' + '77'.repeat(64));
      return undefined;
    });
    const selection = await signIn(wallet, waas, { walletSelection: 'manual' });

    await expect(selection.selectWallet({ walletId: 'wallet-1' })).rejects.toMatchObject({
      code: 'OMS_WALLET_SELECTION_STALE'
    });
    expect(waas.requestsOf('UseWallet')).toHaveLength(0);
  });
});
