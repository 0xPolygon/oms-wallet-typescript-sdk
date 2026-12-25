import { afterEach, describe, expect, it, vi } from 'vitest';

import { WalletClientImpl } from '../src/clients/walletClient';
import { Networks } from '../src/networks';
import { OmsRelayOidcProviders } from '../src/oidc';
import { MemoryStorageManager } from '../src/storageManager';
import { WalletImportCipherSuite, WalletType } from '../src/types/waas';
import { FakeWaas } from './fixtures/fakeWaas.js';
import {
  MockSigner,
  fakeJwt,
  holdNext,
  testEnvironment,
  testStorageKeys,
  waasErrorResponse
} from './fixtures/helpers.js';
vi.mock('../src/attestedFetch', async (importOriginal) =>
  (await import('./fixtures/signInAttestation')).withoutSignInAttestation(importOriginal)
);

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const MAIN_CREDENTIAL = '0x04' + '11'.repeat(64);
const GUEST_CREDENTIAL = '0x04' + '33'.repeat(64);

class ClearableSigner extends MockSigner {
  cleared = 0;

  async clear(): Promise<void> {
    this.cleared += 1;
  }
}

function installWaas(): FakeWaas {
  const waas = new FakeWaas();
  waas.install();
  return waas;
}

function createWallet(
  options: {
    storage?: MemoryStorageManager;
    main?: ClearableSigner;
    guest?: ClearableSigner | null;
    trustedPcr0s?: string[];
  } = {}
) {
  const main = options.main ?? new ClearableSigner(MAIN_CREDENTIAL);
  const guest =
    options.guest === null ? undefined : (options.guest ?? new ClearableSigner(GUEST_CREDENTIAL));
  const wallet = new WalletClientImpl({
    publishableKey: 'publishable-key',
    projectId: 'project-id',
    environment: testEnvironment(),
    storage: options.storage ?? new MemoryStorageManager(),
    redirectAuthStorage: new MemoryStorageManager(),
    credentialSigner: main,
    guestCredentialSigner: guest,
    trustedPcr0s: options.trustedPcr0s ?? null
  });
  return { wallet, main, guest };
}

/** Starts a guest's Google redirect link and returns the callback URL that completes it. */
async function startGoogleLink(wallet: WalletClientImpl): Promise<string> {
  const { authorizationUrl } = await wallet.startOidcRedirectLink({
    provider: OmsRelayOidcProviders.google,
    omsRelayReturnUri: 'https://app.example/callback'
  });
  const state = new URL(authorizationUrl).searchParams.get('state')!;
  return `https://app.example/callback?code=google-code&state=${encodeURIComponent(state)}`;
}

function signedWith(signer: MockSigner): number {
  return signer.preimages.length;
}

describe('guest mode', () => {
  it('signs in with the guest key, creating the wallet once and reusing it after sign-out', async () => {
    const waas = installWaas();
    const storage = new MemoryStorageManager();
    const { wallet, main, guest } = createWallet({ storage });

    const first = await wallet.signInAsGuest();

    expect(wallet.session?.auth).toEqual({ type: 'guest', email: undefined });
    expect(waas.credentialOf(GUEST_CREDENTIAL)?.identity.type).toBe('device');
    expect(signedWith(main)).toBe(0);
    expect(JSON.parse(storage.get(testStorageKeys.session)!)).toMatchObject({
      signerSlot: 'guest'
    });

    await wallet.signOut();
    expect(guest!.cleared).toBe(0);
    expect(main.cleared).toBe(2);

    const second = await wallet.signInAsGuest();
    expect(second.wallet.id).toBe(first.wallet.id);
    expect(waas.requestsOf('CreateWallet')).toHaveLength(1);
  });

  it('lets only the later of two guest sign-ins started together create a wallet', async () => {
    const waas = installWaas();
    const { wallet } = createWallet();

    const [first, second] = await Promise.allSettled([
      wallet.signInAsGuest(),
      wallet.signInAsGuest()
    ]);

    expect(first).toMatchObject({ status: 'rejected', reason: { code: 'OMS_SESSION_MISSING' } });
    expect(second.status).toBe('fulfilled');
    expect(waas.requestsOf('CreateWallet')).toHaveLength(1);
    expect(wallet.session?.auth.type).toBe('guest');
  });

  it('signs a sign-in started right after a guest sign-in with the main key only', async () => {
    const waas = installWaas();
    const storage = new MemoryStorageManager();
    const { wallet, guest } = createWallet({ storage });
    const google = 'https://accounts.google.com';

    const [first, second] = await Promise.allSettled([
      wallet.signInAsGuest(),
      wallet.signInWithOidcIdToken({
        idToken: fakeJwt({ iss: google, sub: 'google-sub-1', exp: 1_910_000_100 }),
        issuer: google,
        audience: 'google-client-id'
      })
    ]);

    expect(first).toMatchObject({ status: 'rejected', reason: { code: 'OMS_SESSION_MISSING' } });
    expect(second.status).toBe('fulfilled');
    expect(signedWith(guest!)).toBe(0);
    expect(waas.requestsOf('CreateWallet')).toHaveLength(1);
    expect(JSON.parse(storage.get(testStorageKeys.session)!).signerSlot).toBeUndefined();
  });

  it('restores a stored guest session signing with the guest key', async () => {
    installWaas();
    const storage = new MemoryStorageManager();
    const signedIn = await createWallet({ storage }).wallet.signInAsGuest();

    const { wallet, main } = createWallet({ storage });
    expect(wallet.session?.auth).toEqual({ type: 'guest', email: undefined });
    expect((await wallet.listWallets()).map((account) => account.id)).toEqual([signedIn.wallet.id]);
    expect(signedWith(main)).toBe(0);
  });

  it('never replaces a guest wallet the key no longer reaches', async () => {
    const waas = installWaas();
    const storage = new MemoryStorageManager();
    await createWallet({ storage }).wallet.signInAsGuest();
    waas.fail('UseWallet', 'AccountNotFound');

    const { wallet } = createWallet({ storage });
    await wallet.signOut();
    await expect(wallet.signInAsGuest()).rejects.toMatchObject({
      code: 'OMS_GUEST_WALLET_UNREACHABLE',
      operation: 'wallet.signInAsGuest'
    });
    expect(waas.requestsOf('CreateWallet')).toHaveLength(1);
    expect(wallet.session).toBeUndefined();
  });

  it('fails a guest sign-in WaaS could not answer without giving up the guest wallet', async () => {
    const waas = installWaas();
    const storage = new MemoryStorageManager();
    const first = await createWallet({ storage }).wallet.signInAsGuest();
    let offline = true;
    waas.on('UseWallet', () =>
      offline ? Promise.reject(new TypeError('fetch failed')) : undefined
    );

    const { wallet } = createWallet({ storage });
    await wallet.signOut();
    const failure = await wallet.signInAsGuest().catch((error: unknown) => error);
    expect(failure).toMatchObject({ operation: 'wallet.signInAsGuest' });
    expect(failure).not.toMatchObject({ code: 'OMS_GUEST_WALLET_UNREACHABLE' });
    expect(storage.get(testStorageKeys.guest)).not.toBeNull();

    offline = false;
    expect((await wallet.signInAsGuest()).wallet.id).toBe(first.wallet.id);
    expect(waas.requestsOf('CreateWallet')).toHaveLength(1);
  });

  it('fails a guest sign-in when the stored wallet IDs cannot be read', async () => {
    const waas = installWaas();
    const storage = new MemoryStorageManager();
    const { wallet } = createWallet({ storage });
    await wallet.signInAsGuest();
    await wallet.signOut();
    const stored = storage.get(testStorageKeys.guest);
    const sent = waas.requests.length;
    const read = storage.get.bind(storage);
    vi.spyOn(storage, 'get').mockImplementation((key) => {
      if (key === testStorageKeys.guest) throw new Error('read failed');
      return read(key);
    });

    await expect(wallet.signInAsGuest()).rejects.toMatchObject({
      code: 'OMS_STORAGE_ERROR',
      operation: 'wallet.signInAsGuest'
    });
    expect(waas.requests).toHaveLength(sent);
    expect(read(testStorageKeys.guest)).toBe(stored);
  });

  it('needs a guest signer next to a custom credential signer', async () => {
    const { wallet } = createWallet({ guest: null });
    await expect(wallet.signInAsGuest()).rejects.toMatchObject({
      name: 'OMSWalletValidationError',
      operation: 'wallet.signInAsGuest'
    });
  });

  it('signs in again with the guest key when WaaS ends the credential', async () => {
    const waas = installWaas();
    const { wallet } = createWallet();
    const signedIn = await wallet.signInAsGuest();
    waas.expireCredential(GUEST_CREDENTIAL);

    await expect(wallet.listAccounts()).rejects.toMatchObject({ status: 400 });

    expect(wallet.session?.auth).toEqual({ type: 'guest', email: undefined });
    expect(wallet.activeWallet?.id).toBe(signedIn.wallet.id);
    expect(await wallet.listAccounts()).toHaveLength(1);
  });

  it('adopts a guest sign-in another tab stored instead of signing in again', async () => {
    const waas = installWaas();
    const storage = new MemoryStorageManager();
    const { wallet } = createWallet({ storage });
    await wallet.signInAsGuest();
    waas.fail('ListAccounts', 'KeyExpired');
    const stored = JSON.parse(storage.get(testStorageKeys.session)!);
    const renewedAt = new Date(Date.parse(stored.expiresAt) + 60_000).toISOString();
    storage.set(testStorageKeys.session, JSON.stringify({ ...stored, expiresAt: renewedAt }));

    await expect(wallet.listAccounts()).rejects.toMatchObject({ status: 400 });

    expect(waas.requestsOf('CompleteAuth')).toHaveLength(1);
    expect(wallet.session?.expiresAt).toBe(renewedAt);
  });

  it('follows an upgrade another tab finished instead of signing the guest in again', async () => {
    const waas = installWaas();
    const storage = new MemoryStorageManager();
    const { wallet, guest } = createWallet({ storage });
    await wallet.signInAsGuest();
    const other = createWallet({ storage, guest: guest! }).wallet;
    await wallet.startEmailLink({ email: 'user@example.com' });
    await wallet.completeEmailLink({ code: waas.sentCodes.get('user@example.com')! });
    const signIns = waas.requestsOf('CompleteAuth').length;
    waas.fail('ListAccounts', 'KeyExpired');

    await expect(other.listAccounts()).rejects.toMatchObject({ status: 400 });

    expect(waas.requestsOf('CompleteAuth')).toHaveLength(signIns);
    expect(waas.credentialOf(GUEST_CREDENTIAL)?.identity.type).toBe('email');
    expect(other.session?.auth).toEqual({ type: 'email', email: 'user@example.com' });
  });

  it('waits with an upgrade while another tab signs the guest in again', async () => {
    const waas = installWaas();
    const storage = new MemoryStorageManager();
    const { wallet, guest } = createWallet({ storage });
    await wallet.signInAsGuest();
    await wallet.startEmailLink({ email: 'user@example.com' });
    const other = createWallet({ storage, guest: guest! }).wallet;
    let upgrade: Promise<void> | undefined;
    waas.on('CommitVerifier', async () => {
      upgrade ??= wallet.completeEmailLink({ code: waas.sentCodes.get('user@example.com')! });
      await new Promise((resolve) => setTimeout(resolve, 20));
      return undefined;
    });
    waas.fail('ListAccounts', 'KeyExpired');

    await expect(other.listAccounts()).rejects.toMatchObject({ status: 400 });
    await upgrade;

    expect(waas.credentialOf(GUEST_CREDENTIAL)?.identity.type).toBe('email');
    expect(wallet.session?.auth.type).toBe('email');
  });

  it('upgrades by linking an email: the account takes over the guest wallet and session', async () => {
    const waas = installWaas();
    const storage = new MemoryStorageManager();
    const { wallet, guest } = createWallet({ storage });
    const guestWallet = (await wallet.signInAsGuest()).wallet;
    waas.requireStepUp(GUEST_CREDENTIAL);

    await wallet.startEmailLink({ email: 'user@example.com' });
    await wallet.completeEmailLink({ code: waas.sentCodes.get('user@example.com')! });

    expect(wallet.session?.auth).toEqual({ type: 'email', email: 'user@example.com' });
    expect(wallet.activeWallet?.id).toBe(guestWallet.id);
    expect(waas.ownersOf(guestWallet.id)).toContainEqual(waas.emailIdentity('user@example.com'));
    expect(storage.get(testStorageKeys.guest)).toBeNull();

    // The guest key signs the linked account's session until it ends.
    await wallet.signOut();
    expect(guest!.cleared).toBe(1);
  });

  it('upgrades every wallet the guest owns, also ones it created that are not active', async () => {
    const waas = installWaas();
    const { wallet } = createWallet();
    const first = (await wallet.signInAsGuest()).wallet;
    const created = (await wallet.createWallet({ walletType: WalletType.Solana })).wallet;
    await wallet.useWallet({ walletId: first.id });

    await wallet.startEmailLink({ email: 'user@example.com' });
    await wallet.completeEmailLink({ code: waas.sentCodes.get('user@example.com')! });

    expect(waas.requestsOf('LinkAndSwitchAccount')[0].body.walletIds).toEqual(
      expect.arrayContaining([first.id, created.id])
    );
    expect(waas.ownersOf(created.id)).toContainEqual(waas.emailIdentity('user@example.com'));
  });

  it('upgrades a wallet created between sending and entering the code', async () => {
    const waas = installWaas();
    const { wallet } = createWallet();
    const first = (await wallet.signInAsGuest()).wallet;
    await wallet.startEmailLink({ email: 'user@example.com' });
    const created = (await wallet.createWallet({ walletType: WalletType.Solana })).wallet;

    await wallet.completeEmailLink({ code: waas.sentCodes.get('user@example.com')! });

    expect(waas.requestsOf('LinkAndSwitchAccount')[0].body.walletIds).toEqual(
      expect.arrayContaining([first.id, created.id])
    );
    expect(waas.ownersOf(created.id)).toEqual([waas.emailIdentity('user@example.com')]);
  });

  it('upgrades a wallet created while a redirect link was away', async () => {
    const waas = installWaas();
    const { wallet } = createWallet();
    await wallet.signInAsGuest();
    const { authorizationUrl } = await wallet.startOidcRedirectLink({
      provider: OmsRelayOidcProviders.google,
      omsRelayReturnUri: 'https://app.example/callback'
    });
    const created = (await wallet.createWallet({ walletType: WalletType.Solana })).wallet;
    const state = new URL(authorizationUrl).searchParams.get('state')!;

    await expect(
      wallet.completeOidcRedirectLink({
        callbackUrl: `https://app.example/callback?code=google-code&state=${encodeURIComponent(state)}`
      })
    ).resolves.toBe(true);

    expect(waas.requestsOf('LinkAndSwitchAccount')[0].body.walletIds).toContain(created.id);
  });

  it.each([
    ['createWallet', 'CreateWallet'],
    ['claimWallet', 'ClaimWallet'],
    ['importEncryptedWallet', 'ImportWallet']
  ] as const)(
    'makes a guest %s wait for a link that is listing the wallets',
    async (call, sent) => {
      const waas = installWaas();
      // Import is offered only where WaaS answers are attested.
      const { wallet } = createWallet({ trustedPcr0s: ['1'.repeat(96)] });
      await wallet.signInAsGuest();
      const state = await startGoogleLink(wallet);
      // The sign-in that lists the guest's wallets, right before they are moved.
      const listing = holdNext('CompleteAuth');
      const linked = wallet.completeOidcRedirectLink({ callbackUrl: state }).catch(() => {});
      await listing.requestSent;

      const calls = {
        createWallet: () => wallet.createWallet(),
        claimWallet: () => wallet.claimWallet({ walletId: 'preallocated' }),
        importEncryptedWallet: () =>
          wallet.importEncryptedWallet({
            walletType: WalletType.Ethereum,
            keyMaterial: {
              keyId: 'key-1',
              cipherSuite: WalletImportCipherSuite.P256Sha256Aes256Gcm,
              encapsulatedKey: 'AQID',
              ciphertext: 'AQID'
            }
          })
      };
      const added = calls[call]().catch(() => {});
      await new Promise((resolve) => setTimeout(resolve, 20));
      listing.release();
      await Promise.all([linked, added]);

      const methods = waas.methods();
      expect(methods.lastIndexOf(sent)).toBeGreaterThan(methods.indexOf('LinkAndSwitchAccount'));
      expect(methods.indexOf('LinkAndSwitchAccount')).toBeGreaterThan(-1);
    }
  );

  it('makes a guest sign-in wait for a guest link that is running', async () => {
    const waas = installWaas();
    const { wallet } = createWallet();
    const guestWallet = (await wallet.signInAsGuest()).wallet;
    await wallet.startEmailLink({ email: 'user@example.com' });
    const upgrade = holdNext('LinkAndSwitchAccount');
    const linked = wallet.completeEmailLink({ code: waas.sentCodes.get('user@example.com')! });
    await upgrade.requestSent;
    const signedIn = wallet.signInAsGuest();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(wallet.session?.auth.type).toBe('guest');
    expect(wallet.activeWallet?.id).toBe(guestWallet.id);

    upgrade.release();

    await expect(linked).resolves.toBeUndefined();
    await signedIn.catch(() => {});
    expect(waas.ownersOf(guestWallet.id)).toContainEqual(waas.emailIdentity('user@example.com'));
  });

  it('drops a guest sign-in that a sign-out overtook while it waited for its turn', async () => {
    const waas = installWaas();
    const { wallet } = createWallet();
    await wallet.signInAsGuest();
    const signedIn = wallet.signInAsGuest();
    await wallet.signOut();

    await expect(signedIn).rejects.toMatchObject({ code: 'OMS_SESSION_MISSING' });
    expect(wallet.session).toBeUndefined();
  });

  it('completes a guest sign-in asked for while one is running', async () => {
    const waas = installWaas();
    const { wallet } = createWallet();
    const completeAuth = holdNext('CompleteAuth');
    const first = wallet.signInAsGuest();
    await completeAuth.requestSent;
    const second = wallet.signInAsGuest();

    completeAuth.release();

    await first;
    await expect(second).resolves.toMatchObject({ wallet: { type: WalletType.Ethereum } });
    expect(waas.requestsOf('CreateWallet')).toHaveLength(1);
  });

  it('fails a guest link when a guest wallet cannot be bound, keeping the guest', async () => {
    const waas = installWaas();
    const storage = new MemoryStorageManager();
    const { wallet } = createWallet({ storage });
    const first = (await wallet.signInAsGuest()).wallet;
    const created = (await wallet.createWallet({ walletType: WalletType.Solana })).wallet;
    await wallet.useWallet({ walletId: first.id });
    waas.on('UseWallet', (request) =>
      request.body.walletId === created.id
        ? Promise.reject(new TypeError('fetch failed'))
        : undefined
    );

    await expect(wallet.startEmailLink({ email: 'user@example.com' })).rejects.toMatchObject({
      operation: 'wallet.startEmailLink'
    });
    expect(waas.requestsOf('LinkAndSwitchAccount')).toHaveLength(0);
    expect(wallet.session?.auth).toEqual({ type: 'guest', email: undefined });
    expect(storage.get(testStorageKeys.guest)).not.toBeNull();
    expect(waas.ownersOf(created.id)).toHaveLength(1);
  });

  it('leaves out of a guest link a wallet WaaS no longer finds the guest on', async () => {
    const waas = installWaas();
    const { wallet } = createWallet();
    const first = (await wallet.signInAsGuest()).wallet;
    const created = (await wallet.createWallet({ walletType: WalletType.Solana })).wallet;
    await wallet.useWallet({ walletId: first.id });
    waas.on('UseWallet', (request) =>
      request.body.walletId === created.id ? waasErrorResponse('AccountNotFound') : undefined
    );

    await wallet.startEmailLink({ email: 'user@example.com' });
    await wallet.completeEmailLink({ code: waas.sentCodes.get('user@example.com')! });

    expect(waas.requestsOf('LinkAndSwitchAccount')[0].body.walletIds).toEqual([first.id]);
    expect(wallet.session?.auth).toEqual({ type: 'email', email: 'user@example.com' });
  });

  describe('when the answer to an upgrade is lost', () => {
    /** With `askFails`, the first request that would settle what happened does not get through. */
    async function lostUpgrade({ committed = true, askFails = false } = {}) {
      const waas = installWaas();
      const storage = new MemoryStorageManager();
      const { wallet } = createWallet({ storage });
      const guestWallet = (await wallet.signInAsGuest()).wallet;
      await wallet.startEmailLink({ email: 'user@example.com' });
      const code = waas.sentCodes.get('user@example.com')!;
      if (askFails) {
        waas.on('LinkAndSwitchAccount', () => {
          waas.failToSend('UseWallet', 1);
          return undefined;
        });
      }
      if (committed) waas.loseAnswer('LinkAndSwitchAccount');
      else waas.on('LinkAndSwitchAccount', () => new Response(null, { status: 502 }));
      const expectUpgraded = async () => {
        expect(wallet.session?.auth).toEqual({ type: 'email', email: 'user@example.com' });
        expect(storage.get(testStorageKeys.guest)).toBeNull();
        expect(JSON.parse(storage.get(testStorageKeys.session)!).auth.type).toBe('email');
        expect(wallet.activeWallet?.id).toBe(guestWallet.id);
        expect(await wallet.listAccounts()).toHaveLength(1);
      };
      return { waas, storage, wallet, code, expectUpgraded };
    }

    it('finishes the upgrade WaaS committed', async () => {
      const { wallet, code, expectUpgraded } = await lostUpgrade();
      await wallet.completeEmailLink({ code });
      await expectUpgraded();
    });

    it.each(['completing the same link', 'starting the link'])(
      'finishes it on %s again when WaaS could not be asked at first',
      async (retry) => {
        const { waas, storage, wallet, code, expectUpgraded } = await lostUpgrade({
          askFails: true
        });
        await expect(wallet.completeEmailLink({ code })).rejects.toMatchObject({
          code: 'OMS_REQUEST_FAILED',
          retryable: true
        });
        expect(wallet.session?.auth.type).toBe('guest');
        expect(storage.get(testStorageKeys.guest)).not.toBeNull();
        const signIns = waas.requestsOf('CompleteAuth').length;

        if (retry === 'starting the link') {
          await wallet.startEmailLink({ email: 'user@example.com' });
        } else {
          await wallet.completeEmailLink({ code });
        }

        await expectUpgraded();
        // A guest sign-in would have taken the key back from the account.
        expect(waas.requestsOf('CompleteAuth')).toHaveLength(signIns);
      }
    );

    it.each([
      { upgrade: 'committed', ask: 'answers', session: 'email', identity: 'email', signIns: 0 },
      {
        upgrade: 'not committed',
        ask: 'answers',
        session: 'guest',
        identity: 'device',
        signIns: 1
      },
      { upgrade: 'committed', ask: 'fails', session: undefined, identity: 'email', signIns: 0 },
      {
        upgrade: 'not committed',
        ask: 'says ended',
        session: 'guest',
        identity: 'device',
        signIns: 1
      }
    ])(
      'renews the guest after an upgrade that was $upgrade, when asking WaaS $ask',
      async ({ upgrade, ask, session, identity, signIns }) => {
        const { waas, wallet, code } = await lostUpgrade({
          committed: upgrade === 'committed',
          askFails: true
        });
        await wallet.completeEmailLink({ code }).catch(() => {});
        expect(wallet.session?.auth.type).toBe('guest');
        const before = waas.requestsOf('CompleteAuth').length;
        if (ask === 'fails') waas.failToSend('UseWallet', 1);
        if (ask === 'says ended') waas.fail('UseWallet', 'KeyExpired');
        waas.fail('ListAccounts', 'KeyExpired');

        await wallet.listAccounts().catch(() => {});

        expect(waas.requestsOf('CompleteAuth')).toHaveLength(before + signIns);
        expect(waas.credentialOf(GUEST_CREDENTIAL)?.identity.type).toBe(identity);
        expect(wallet.session?.auth.type).toBe(session);
      }
    );

    it('reports the guest wallet as unreachable when the page was reloaded before', async () => {
      const { storage, wallet, code } = await lostUpgrade({ askFails: true });
      await wallet.completeEmailLink({ code }).catch(() => {});

      const reloaded = createWallet({ storage }).wallet;
      await expect(reloaded.startEmailLink({ email: 'user@example.com' })).rejects.toMatchObject({
        code: 'OMS_GUEST_WALLET_UNREACHABLE'
      });
    });
  });

  it('keeps the guest when WaaS did not commit the upgrade, so the code can be sent again', async () => {
    const waas = installWaas();
    const { wallet } = createWallet();
    await wallet.signInAsGuest();
    await wallet.startEmailLink({ email: 'user@example.com' });
    const code = waas.sentCodes.get('user@example.com')!;
    waas.failToSend('LinkAndSwitchAccount', 1);

    await expect(wallet.completeEmailLink({ code })).rejects.toMatchObject({ retryable: true });
    expect(wallet.session?.auth.type).toBe('guest');

    await wallet.completeEmailLink({ code });
    expect(wallet.session?.auth.type).toBe('email');
  });

  it('keeps an upgrade whose wallet could not be bound, and useWallet binds it', async () => {
    const waas = installWaas();
    const { wallet } = createWallet();
    const guestWallet = (await wallet.signInAsGuest()).wallet;
    await wallet.startEmailLink({ email: 'user@example.com' });
    // Past the pauses between the binding retries.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let bindings = 0;
    waas.on('LinkAndSwitchAccount', () => {
      bindings = waas.requestsOf('UseWallet').length;
      waas.failToSend('UseWallet', 3);
      return undefined;
    });
    const reasons: string[] = [];
    wallet.onSessionChange((event) => {
      reasons.push(event.reason);
    });

    const completing = expect(
      wallet.completeEmailLink({ code: waas.sentCodes.get('user@example.com')! })
    ).rejects.toMatchObject({ retryable: true });
    for (const attempt of [1, 2]) {
      await vi.waitFor(() => expect(waas.requestsOf('UseWallet')).toHaveLength(bindings + attempt));
      await vi.advanceTimersByTimeAsync(1_500);
    }
    await completing;

    expect(wallet.session?.auth.type).toBe('email');
    await vi.waitFor(() => expect(reasons).toEqual(['expiryUpdated', 'signedIn']));
    await wallet.useWallet({ walletId: guestWallet.id });
    expect(await wallet.listAccounts()).toHaveLength(1);
  });

  it('does not sign the guest in again when WaaS refuses the wallet after an upgrade', async () => {
    const waas = installWaas();
    const { wallet } = createWallet();
    await wallet.signInAsGuest();
    await wallet.startEmailLink({ email: 'user@example.com' });
    waas.on('LinkAndSwitchAccount', () => {
      waas.fail('UseWallet', 'Unauthorized');
      return undefined;
    });

    await expect(
      wallet.completeEmailLink({ code: waas.sentCodes.get('user@example.com')! })
    ).rejects.toMatchObject({ status: 401 });

    expect(waas.credentialOf(GUEST_CREDENTIAL)?.identity.type).toBe('email');
    expect(wallet.session?.auth.type).toBe('email');
  });

  it('finishes an upgrade the storage could not save once the link is tried again', async () => {
    const waas = installWaas();
    const storage = new MemoryStorageManager();
    const { wallet } = createWallet({ storage });
    await wallet.signInAsGuest();
    await wallet.startEmailLink({ email: 'user@example.com' });
    const code = waas.sentCodes.get('user@example.com')!;
    const full = vi.spyOn(storage, 'set').mockImplementation(() => {
      throw new Error('quota exceeded');
    });
    await expect(wallet.completeEmailLink({ code })).rejects.toMatchObject({
      code: 'OMS_STORAGE_ERROR'
    });
    expect(wallet.session?.auth.type).toBe('guest');

    full.mockRestore();
    await wallet.completeEmailLink({ code });
    expect(wallet.session?.auth.type).toBe('email');
  });

  it('upgrades every wallet after a guest sign-in between sending and entering the code', async () => {
    const waas = installWaas();
    const { wallet } = createWallet();
    await wallet.signInAsGuest();
    const created = (await wallet.createWallet({ walletType: WalletType.Solana })).wallet;
    await wallet.startEmailLink({ email: 'user@example.com' });
    waas.expireCredential(GUEST_CREDENTIAL);
    await expect(wallet.listAccounts()).rejects.toMatchObject({ status: 400 });

    await wallet.completeEmailLink({ code: waas.sentCodes.get('user@example.com')! });

    expect(waas.ownersOf(created.id)).toEqual([waas.emailIdentity('user@example.com')]);
    expect(wallet.session?.auth.type).toBe('email');
  });

  it('does not sign the guest in again over an upgrade that runs at the same time', async () => {
    const waas = installWaas();
    const { wallet } = createWallet();
    await wallet.signInAsGuest();
    await wallet.startEmailLink({ email: 'user@example.com' });
    let upgrade: Promise<void> | undefined;
    waas.on('CommitVerifier', async () => {
      upgrade ??= wallet.completeEmailLink({ code: waas.sentCodes.get('user@example.com')! });
      await new Promise((resolve) => setTimeout(resolve, 20));
      return undefined;
    });
    waas.fail('ListAccounts', 'KeyExpired');

    await expect(wallet.listAccounts()).rejects.toMatchObject({ status: 400 });
    await upgrade;

    expect(waas.credentialOf(GUEST_CREDENTIAL)?.identity.type).toBe('email');
    expect(wallet.session?.auth.type).toBe('email');
    expect(await wallet.listAccounts()).toHaveLength(1);
  });

  it('keeps a wallet switched to while the guest signs in again', async () => {
    const waas = installWaas();
    const storage = new MemoryStorageManager();
    const { wallet } = createWallet({ storage });
    const first = (await wallet.signInAsGuest()).wallet;
    const second = (await wallet.createWallet({ walletType: WalletType.Solana })).wallet;
    let switched: Promise<unknown> | undefined;
    expect(wallet.activeWallet?.id).toBe(second.id);
    waas.on('CommitVerifier', () => {
      switched ??= wallet.useWallet({ walletId: first.id });
      return undefined;
    });
    waas.fail('ListAccounts', 'KeyExpired');

    await expect(wallet.listAccounts()).rejects.toMatchObject({ status: 400 });
    await switched;

    expect(wallet.activeWallet?.id).toBe(first.id);
    expect(JSON.parse(storage.get(testStorageKeys.session)!).wallet.id).toBe(first.id);
    expect(await wallet.listAccounts()).toHaveLength(1);
  });

  it('does not end a newer session when a guest sign-in fails late', async () => {
    const waas = installWaas();
    const { wallet } = createWallet();
    await wallet.signInAsGuest();
    let release!: () => void;
    const held = new Promise<Response>((_, reject) => {
      release = () => reject(new TypeError('fetch failed'));
    });
    waas.fail('ListAccounts', 'KeyExpired');
    let hold = true;
    waas.on('CompleteAuth', () => {
      if (!hold) return undefined;
      hold = false;
      return held;
    });
    const listing = wallet.listAccounts().catch(() => {});
    await vi.waitFor(() => expect(hold).toBe(false));

    await wallet.signOut();
    await wallet.startEmailAuth({ email: 'user@example.com' });
    await wallet.completeEmailAuth({ code: waas.sentCodes.get('user@example.com')! });
    release();
    await listing;

    expect(wallet.session?.auth.type).toBe('email');
  });

  it('signs in again once when a locally expired guest credential has ended', async () => {
    const waas = installWaas();
    const storage = new MemoryStorageManager();
    await createWallet({ storage }).wallet.signInAsGuest();
    const stored = JSON.parse(storage.get(testStorageKeys.session)!);
    storage.set(
      testStorageKeys.session,
      JSON.stringify({ ...stored, expiresAt: new Date(Date.now() - 1000).toISOString() })
    );
    waas.expireCredential(GUEST_CREDENTIAL);

    const { wallet } = createWallet({ storage });
    expect(await wallet.listAccounts()).toHaveLength(1);
    expect(waas.requestsOf('CompleteAuth')).toHaveLength(2);
  });

  it('refuses an email link code that does not answer the challenge', async () => {
    const waas = installWaas();
    const { wallet } = createWallet();
    const guestWallet = (await wallet.signInAsGuest()).wallet;

    await wallet.startEmailLink({ email: 'user@example.com' });
    const code = waas.sentCodes.get('user@example.com')!;
    await expect(
      wallet.completeEmailLink({ code: code === '000000' ? '111111' : '000000' })
    ).rejects.toMatchObject({ operation: 'wallet.completeEmailLink' });

    expect(wallet.session?.auth).toEqual({ type: 'guest', email: undefined });
    expect(waas.ownersOf(guestWallet.id)).toHaveLength(1);
  });

  it('deletes the guest key and wallet IDs, signing the guest out', async () => {
    installWaas();
    const storage = new MemoryStorageManager();
    const { wallet, guest } = createWallet({ storage });
    await wallet.signInAsGuest();

    await wallet.deleteGuestAccount();

    expect(wallet.session).toBeUndefined();
    expect(guest!.cleared).toBe(1);
    expect(storage.get(testStorageKeys.guest)).toBeNull();
  });

  it('keeps a pending account wallet selection when the guest is deleted', async () => {
    const waas = installWaas();
    const storage = new MemoryStorageManager();
    const { wallet, guest } = createWallet({ storage });
    await wallet.signInAsGuest();
    await wallet.signOut();
    await wallet.startEmailAuth({ email: 'user@example.com' });
    const selection = await wallet.completeEmailAuth({
      code: waas.sentCodes.get('user@example.com')!,
      walletSelection: 'manual'
    });

    await wallet.deleteGuestAccount();

    expect(guest!.cleared).toBe(1);
    expect(storage.get(testStorageKeys.guest)).toBeNull();
    await expect(selection.createAndSelectWallet()).resolves.toBeDefined();
    expect(wallet.session?.auth.type).toBe('email');
  });

  it('ends a guest sign-in that is still running when the guest is deleted', async () => {
    const waas = installWaas();
    const storage = new MemoryStorageManager();
    const { wallet, guest } = createWallet({ storage });
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    waas.on('CompleteAuth', () => held.then(() => undefined));

    const signingIn = wallet.signInAsGuest();
    const ended = expect(signingIn).rejects.toMatchObject({ code: 'OMS_SESSION_MISSING' });
    await vi.waitFor(() => expect(waas.requestsOf('CompleteAuth')).toHaveLength(1));
    await wallet.deleteGuestAccount();
    release();

    await ended;
    expect(wallet.session).toBeUndefined();
    expect(guest!.cleared).toBe(1);
    expect(storage.get(testStorageKeys.guest)).toBeNull();
  });

  it('refuses to revoke the guest key binding, which would lose the wallet', async () => {
    const waas = installWaas();
    const { wallet } = createWallet();
    await wallet.signInAsGuest();
    const guestKey = waas.credentialOf(GUEST_CREDENTIAL)!.credentialId;

    await expect(wallet.revokeAccess({ credentialId: guestKey })).rejects.toMatchObject({
      code: 'OMS_VALIDATION_ERROR',
      operation: 'wallet.revokeAccess'
    });
    expect(waas.requestsOf('RevokeAccess')).toHaveLength(0);
    expect(await wallet.listWallets()).toHaveLength(1);

    await wallet.revokeAccess({ credentialId: '0x' + '22'.repeat(32), sessionId: 'session-1' });
    expect(waas.requestsOf('RevokeAccess')).toHaveLength(1);
  });

  it('refuses reserved messages in a guest session', async () => {
    installWaas();
    const { wallet } = createWallet();
    await wallet.signInAsGuest();
    await expect(
      wallet.signReservedMessage({
        network: Networks.polygon,
        message: 'OMS Wallet reserved message: test'
      })
    ).rejects.toMatchObject({
      message: 'A guest session cannot sign OMS Wallet extension messages'
    });
  });
});
