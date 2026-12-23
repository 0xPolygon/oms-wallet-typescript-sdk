import { afterEach, describe, expect, it, vi } from 'vitest';

import { WalletClientImpl } from '../src/clients/walletClient';
import { MemoryStorageManager } from '../src/storageManager';
import { FakeWaas } from './fixtures/fakeWaas.js';
import { testWalletAccount } from './fixtures/walletAccount.js';
import {
  MockSigner,
  fakeJwt,
  holdNext,
  listenToSessionChanges,
  seedSession,
  sessionChangeReasons,
  testEnvironment,
  testStorageKeys
} from './fixtures/helpers.js';
vi.mock('../src/attestedFetch', async (importOriginal) =>
  (await import('./fixtures/signInAttestation')).withoutSignInAttestation(importOriginal)
);

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const firstAddress = '0x1111111111111111111111111111111111111111';
const secondAddress = '0x2222222222222222222222222222222222222222';
const credentialId = '0x04' + '11'.repeat(64);
const otherCredentialId = '0x04' + '33'.repeat(64);
const email = 'user@example.com';

/** A WaaS where `email` owns wallet-1 and wallet-2. */
function installWaas(): FakeWaas {
  const waas = new FakeWaas();
  waas.install();
  waas.addWallet(waas.emailIdentity(email), { id: 'wallet-1', address: firstAddress }, email);
  waas.addWallet(waas.emailIdentity(email), { id: 'wallet-2', address: secondAddress }, email);
  return waas;
}

function newClient(storage = new MemoryStorageManager(), signer = new MockSigner()) {
  return new WalletClientImpl({
    publishableKey: 'publishable-key',
    projectId: 'project-id',
    environment: testEnvironment(),
    storage,
    credentialSigner: signer,
    trustedPcr0s: null
  });
}

/** Completes an email sign-in; `manual` returns the pending wallet selection. */
async function signIn(
  wallet: WalletClientImpl,
  waas: FakeWaas,
  walletSelection: 'automatic' | 'manual' = 'automatic'
): Promise<any> {
  await wallet.startEmailAuth({ email });
  return wallet.completeEmailAuth({ code: waas.sentCodes.get(email)!, walletSelection });
}

async function signedInClient(
  waas: FakeWaas,
  options: { storage?: MemoryStorageManager; signer?: MockSigner } = {}
) {
  const wallet = newClient(options.storage, options.signer);
  await signIn(wallet, waas);
  return wallet;
}

/** A signed-in client whose credential WaaS has ended, so the next call finds the session expired. */
async function expiredSessionWallet() {
  const waas = installWaas();
  const wallet = await signedInClient(waas);
  waas.expireCredential(credentialId);
  return wallet;
}

async function expireNow(wallet: WalletClientImpl) {
  await expect(wallet.listWallets()).rejects.toMatchObject({ code: 'OMS_SESSION_EXPIRED' });
}

describe('session changes', () => {
  it('reports each change of the active wallet or session once, with the state after it', async () => {
    const waas = installWaas();
    const wallet = newClient();
    const onSessionChange = listenToSessionChanges(wallet);

    await signIn(wallet, waas);
    await wallet.useWallet({ walletId: 'wallet-2' });
    // Activating the active wallet again changes nothing.
    await wallet.useWallet({ walletId: 'wallet-2' });
    await wallet.signOut();
    await wallet.signOut();

    const session = {
      expiresAt: waas.credentialOf(credentialId)!.expiresAt,
      auth: { type: 'email', email }
    };
    expect(onSessionChange.mock.calls.map(([event]) => event)).toEqual([
      { reason: 'signedIn', activeWallet: testWalletAccount('wallet-1', firstAddress), session },
      {
        reason: 'walletChanged',
        activeWallet: testWalletAccount('wallet-2', secondAddress),
        session
      },
      { reason: 'signedOut', activeWallet: undefined, session: undefined }
    ]);
  });

  it('reports a manual sign-in once a wallet is chosen', async () => {
    const waas = installWaas();
    const wallet = newClient();
    const onSessionChange = listenToSessionChanges(wallet);

    const selection = await signIn(wallet, waas, 'manual');
    await Promise.resolve();
    expect(sessionChangeReasons(onSessionChange)).toEqual([]);

    await selection.selectWallet({ walletId: 'wallet-2' });
    expect(sessionChangeReasons(onSessionChange)).toEqual(['signedIn']);
  });

  it.each([
    ['signOut', (wallet: WalletClientImpl) => wallet.signOut()],
    ['a new sign-in', (wallet: WalletClientImpl) => wallet.startEmailAuth({ email })]
  ])('reports the end of a pending wallet selection by %s', async (_, end) => {
    const waas = installWaas();
    const wallet = newClient();
    await signIn(wallet, waas, 'manual');
    const onSessionChange = listenToSessionChanges(wallet);

    await end(wallet);

    expect(sessionChangeReasons(onSessionChange)).toEqual(['signedOut']);
  });

  it('reports the end of the session when another sign-in starts', async () => {
    const waas = installWaas();
    const wallet = await signedInClient(waas);
    const onSessionChange = listenToSessionChanges(wallet);

    await wallet.startEmailAuth({ email: 'other@example.com' });

    expect(sessionChangeReasons(onSessionChange)).toEqual(['signedOut']);
  });

  it('reports nothing for the session restored at construction', async () => {
    const waas = installWaas();
    const storage = new MemoryStorageManager();
    await signedInClient(waas, { storage });
    const refreshes = waas.requestsOf('GetCredential').length;

    const restored = newClient(storage);
    const onSessionChange = listenToSessionChanges(restored);
    await vi.waitFor(() =>
      expect(waas.requestsOf('GetCredential').length).toBeGreaterThan(refreshes)
    );
    await Promise.resolve();

    expect(restored.activeWallet?.address).toBe(firstAddress);
    expect(sessionChangeReasons(onSessionChange)).toEqual([]);
  });

  it('delivers a change after the call that made it, never during it', async () => {
    const storage = new MemoryStorageManager();
    // Past its lifetime cap, so it ends on load and subscribing replays the expiry.
    seedSession(storage, { expiresAt: '2000-01-01T00:00:00Z' });
    const wallet = newClient(storage);
    const order: string[] = [];

    wallet.onSessionChange(({ reason }) => {
      order.push(reason);
    });
    order.push('returned');
    await Promise.resolve();

    expect(order).toEqual(['returned', 'expired']);
  });

  it('delivers changes in order to every listener, including one a listener causes', async () => {
    const waas = installWaas();
    const wallet = await signedInClient(waas);
    const order: string[] = [];
    wallet.onSessionChange(({ reason }) => {
      order.push(reason);
      if (reason === 'walletChanged') void wallet.signOut();
    });
    const second = listenToSessionChanges(wallet);

    await wallet.useWallet({ walletId: 'wallet-2' });

    await vi.waitFor(() =>
      expect(sessionChangeReasons(second)).toEqual(['walletChanged', 'signedOut'])
    );
    expect(order).toEqual(['walletChanged', 'signedOut']);
    expect(wallet.activeWallet).toBeUndefined();
  });

  it('leaves no state of the old session when a listener signs out right after a sign-in', async () => {
    const waas = installWaas();
    const wallet = newClient();
    wallet.onSessionChange(({ reason }) => {
      if (reason === 'signedIn') void wallet.signOut();
    });
    const selection = await signIn(wallet, waas, 'manual');

    await selection.selectWallet({ walletId: 'wallet-1' });
    await vi.waitFor(() => expect(wallet.activeWallet).toBeUndefined());

    expect(wallet.session).toBeUndefined();
    // No pending selection is left either: nothing can create a wallet.
    await expect(wallet.createWallet({ walletType: 'ethereum' })).rejects.toMatchObject({
      code: 'OMS_SESSION_MISSING'
    });
  });

  it('reports a sign-out only after the signer cleared its key', async () => {
    const waas = installWaas();
    const signer = new MockSigner();
    const wallet = await signedInClient(waas, { signer });
    let finishClear!: () => void;
    (signer as any).clear = vi.fn(() => new Promise<void>((resolve) => (finishClear = resolve)));
    const onSessionChange = listenToSessionChanges(wallet);

    const signingOut = wallet.signOut();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(wallet.activeWallet).toBeUndefined();
    expect(sessionChangeReasons(onSessionChange)).toEqual([]);

    finishClear();
    await signingOut;
    await Promise.resolve();
    expect(sessionChangeReasons(onSessionChange)).toEqual(['signedOut']);
  });

  it('keeps other listeners and the operation unaffected by a failing listener', async () => {
    const waas = installWaas();
    const wallet = await signedInClient(waas);
    wallet.onSessionChange(() => {
      throw new Error('listener failed');
    });
    wallet.onSessionChange(() => Promise.reject(new Error('listener rejected')));
    const onSessionChange = listenToSessionChanges(wallet);

    await expect(wallet.useWallet({ walletId: 'wallet-2' })).resolves.toBeDefined();
    await Promise.resolve();

    expect(sessionChangeReasons(onSessionChange)).toEqual(['walletChanged']);
  });

  it('delivers nothing more to a listener once it unsubscribes, including queued changes', async () => {
    const waas = installWaas();
    const wallet = await signedInClient(waas);
    const listener = vi.fn();
    const unsubscribe = wallet.onSessionChange(listener);

    void wallet.signOut();
    unsubscribe();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(wallet.activeWallet).toBeUndefined();
    expect(listener).not.toHaveBeenCalled();
  });

  describe('expiry replay', () => {
    it('replays an expiry once to a listener added inside another listener', async () => {
      const wallet = await expiredSessionWallet();
      const late = vi.fn();
      wallet.onSessionChange(({ reason }) => {
        if (reason === 'expired') wallet.onSessionChange(late);
      });

      await expireNow(wallet);
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(late).toHaveBeenCalledOnce();
      expect(late.mock.calls[0][0]).toMatchObject({ reason: 'expired' });
    });

    it.each([
      ['signing out', (wallet: WalletClientImpl) => wallet.signOut()],
      [
        'starting a sign-in',
        (wallet: WalletClientImpl) => wallet.startEmailAuth({ email: 'other@example.com' })
      ]
    ])('stops replaying an expiry after %s, which changes nothing else', async (_, act) => {
      const wallet = await expiredSessionWallet();
      const onSessionChange = listenToSessionChanges(wallet);
      await expireNow(wallet);

      await act(wallet);
      const late = listenToSessionChanges(wallet);
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(sessionChangeReasons(onSessionChange)).toEqual(['expired']);
      expect(late).not.toHaveBeenCalled();
    });
  });
});

/**
 * Browser events for clients created after this: `storage` events from other tabs, and the page
 * becoming visible.
 */
function stubBrowserEvents() {
  const handlers: Array<{ type: string; handler: (event?: { key?: string | null }) => void }> = [];
  const document = {
    visibilityState: 'visible',
    addEventListener: (type: string, handler: () => void) => handlers.push({ type, handler }),
    removeEventListener: () => {}
  };
  vi.stubGlobal('document', document);
  vi.stubGlobal('addEventListener', (type: string, handler: () => void) =>
    handlers.push({ type, handler })
  );
  const fire = (type: string, event?: { key?: string | null }) =>
    handlers.filter((entry) => entry.type === type).forEach(({ handler }) => handler(event));
  return {
    /** Another tab wrote the stored session. */
    storageChanged: () => fire('storage', { key: testStorageKeys.session }),
    pageShown: () => fire('visibilitychange')
  };
}

describe('session changes from other tabs', () => {
  /** Two tabs of one origin: shared storage, and one signing key both see. */
  function twoTabs() {
    const browser = stubBrowserEvents();
    const waas = installWaas();
    const storage = new MemoryStorageManager();
    const signer = new MockSigner();
    const tabA = newClient(storage, signer);
    const tabB = newClient(storage, signer);
    return {
      browser,
      waas,
      storage,
      signer,
      tabA,
      tabB,
      onTabBChange: listenToSessionChanges(tabB)
    };
  }

  it("follows another tab's sign-in, wallet switch and sign-out", async () => {
    const { browser, waas, tabA, tabB, onTabBChange } = twoTabs();

    await signIn(tabA, waas);
    browser.storageChanged();
    await vi.waitFor(() => expect(sessionChangeReasons(onTabBChange)).toEqual(['signedIn']));
    expect(tabB.activeWallet).toEqual(tabA.activeWallet);

    await tabA.useWallet({ walletId: 'wallet-2' });
    browser.storageChanged();
    await vi.waitFor(() =>
      expect(sessionChangeReasons(onTabBChange)).toEqual(['signedIn', 'walletChanged'])
    );
    expect(tabB.activeWallet?.address).toBe(secondAddress);

    await tabA.signOut();
    browser.storageChanged();
    await vi.waitFor(() =>
      expect(sessionChangeReasons(onTabBChange)).toEqual(['signedIn', 'walletChanged', 'signedOut'])
    );
  });

  it("follows another tab's later expiry and ignores an earlier one", async () => {
    const { browser, waas, storage, tabA, tabB, onTabBChange } = twoTabs();
    await signIn(tabA, waas);
    browser.storageChanged();
    await vi.waitFor(() => expect(tabB.activeWallet).toBeDefined());
    const writeExpiry = (expiresAt: string) => {
      const record = JSON.parse(storage.get(testStorageKeys.session)!);
      storage.set(testStorageKeys.session, JSON.stringify({ ...record, expiresAt }));
      browser.storageChanged();
    };

    writeExpiry('2099-06-01T00:00:00Z');
    await vi.waitFor(() => expect(tabB.session?.expiresAt).toBe('2099-06-01T00:00:00Z'));
    writeExpiry('2099-02-01T00:00:00Z');
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(tabB.session?.expiresAt).toBe('2099-06-01T00:00:00Z');
    expect(sessionChangeReasons(onTabBChange)).toEqual(['signedIn', 'expiryUpdated']);
  });

  it("still ends at the local expiry after following another tab's wallet switch", async () => {
    vi.useFakeTimers();
    const { browser, waas, tabA, tabB, onTabBChange } = twoTabs();
    await tabA.startEmailAuth({ email, sessionLifetimeSeconds: 600 });
    await tabA.completeEmailAuth({ code: waas.sentCodes.get(email)! });
    browser.storageChanged();
    await vi.advanceTimersByTimeAsync(0);
    await tabA.useWallet({ walletId: 'wallet-2' });
    browser.storageChanged();
    await vi.advanceTimersByTimeAsync(0);

    await vi.advanceTimersByTimeAsync(600_000);

    expect(sessionChangeReasons(onTabBChange)).toEqual(['signedIn', 'walletChanged', 'expired']);
  });

  it('ignores a sign-in whose key this tab does not hold', async () => {
    const browser = stubBrowserEvents();
    const waas = installWaas();
    const storage = new MemoryStorageManager();
    const tabA = newClient(storage, new MockSigner());
    const tabB = newClient(storage, new MockSigner(otherCredentialId));
    const onTabBChange = listenToSessionChanges(tabB);

    await signIn(tabA, waas);
    browser.storageChanged();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(tabB.activeWallet).toBeUndefined();
    expect(onTabBChange).not.toHaveBeenCalled();
  });

  it('ends a session that ended on its own in another tab once this tab is shown', async () => {
    const { browser, waas, signer, tabA, tabB, onTabBChange } = twoTabs();
    await signIn(tabA, waas);
    browser.storageChanged();
    await vi.waitFor(() => expect(tabB.activeWallet).toBeDefined());

    // WaaS rejected the session in tab A: its key is gone and its record stays, with no storage event.
    vi.spyOn(signer, 'hasCredential').mockResolvedValue(false);
    browser.pageShown();

    await vi.waitFor(() =>
      expect(sessionChangeReasons(onTabBChange)).toEqual(['signedIn', 'expired'])
    );
    expect(tabB.activeWallet).toBeUndefined();
  });

  it('keeps a wallet switch made while a reconcile waited for its signer check', async () => {
    const browser = stubBrowserEvents();
    const waas = installWaas();
    const storage = new MemoryStorageManager();
    const signer = new MockSigner();
    const tab = newClient(storage, signer);
    await signIn(tab, waas);
    let releaseSignerCheck!: (holdsKey: boolean) => void;
    vi.spyOn(signer, 'hasCredential').mockImplementationOnce(
      () => new Promise((resolve) => (releaseSignerCheck = resolve))
    );

    // The reconcile reads the record (wallet 1), then waits for the signer.
    browser.pageShown();
    await vi.waitFor(() => expect(releaseSignerCheck).toBeDefined());
    await tab.useWallet({ walletId: 'wallet-2' });
    releaseSignerCheck(true);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(tab.activeWallet?.address).toBe(secondAddress);
    expect(JSON.parse(storage.get(testStorageKeys.session)!).wallet.address).toBe(secondAddress);
  });

  describe('a sign-out another tab has made but this tab has not heard of yet', () => {
    /** Tab A signed in as a guest, whose key outlives the sign-out tab B then makes. */
    async function signedOutGuest() {
      const waas = installWaas();
      const storage = new MemoryStorageManager();
      const signer = new MockSigner();
      const guestSigner = new MockSigner(otherCredentialId);
      const tab = () =>
        new WalletClientImpl({
          publishableKey: 'publishable-key',
          projectId: 'project-id',
          environment: testEnvironment(),
          storage,
          credentialSigner: signer,
          guestCredentialSigner: guestSigner,
          trustedPcr0s: null
        });
      const tabA = tab();
      await tabA.signInAsGuest();
      const onTabAChange = listenToSessionChanges(tabA);
      const signOutInTabB = () => tab().signOut();
      return { waas, storage, tabA, onTabAChange, signOutInTabB };
    }

    it('is not undone by an expiry read that finishes late', async () => {
      const { waas, storage, tabA, signOutInTabB } = await signedOutGuest();
      const read = holdNext('GetCredential');
      waas.fail('ListWallets', 'Unauthorized');

      // An unexplained 7207 makes the client read the credential.
      await expect(tabA.listWallets()).rejects.toBeDefined();
      await read.requestSent;
      await signOutInTabB();
      read.release();
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(storage.get(testStorageKeys.session)).toBeNull();
    });

    it('is not undone by a wallet activation', async () => {
      const { storage, tabA, onTabAChange, signOutInTabB } = await signedOutGuest();
      await signOutInTabB();

      await expect(tabA.createWallet()).rejects.toMatchObject({ code: 'OMS_SESSION_MISSING' });

      expect(storage.get(testStorageKeys.session)).toBeNull();
      await vi.waitFor(() => expect(sessionChangeReasons(onTabAChange)).toEqual(['signedOut']));
    });

    it('is not undone by a guest upgrade that finishes late', async () => {
      const { storage, tabA, signOutInTabB } = await signedOutGuest();
      const upgrade = holdNext('LinkAndSwitchAccount');
      const google = 'https://accounts.google.com';

      const link = tabA
        .linkOidcIdToken({
          idToken: fakeJwt({ iss: google, sub: 'google-sub-1', exp: 1_910_000_100 }),
          issuer: google,
          audience: 'google-client-id'
        })
        .catch((error: unknown) => error);
      await upgrade.requestSent;
      await signOutInTabB();
      upgrade.release();

      expect(await link).toMatchObject({ code: 'OMS_SESSION_MISSING' });
      expect(storage.get(testStorageKeys.session)).toBeNull();
    });

    it('is not undone by the guest signing in again', async () => {
      const { waas, storage, tabA, onTabAChange, signOutInTabB } = await signedOutGuest();
      await signOutInTabB();
      waas.expireCredential(otherCredentialId);

      await expect(tabA.listWallets()).rejects.toMatchObject({ code: 'OMS_SESSION_EXPIRED' });

      expect(storage.get(testStorageKeys.session)).toBeNull();
      expect(waas.requestsOf('CompleteAuth')).toHaveLength(1);
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(sessionChangeReasons(onTabAChange)).toEqual(['signedOut']);
    });
  });

  it('follows a burst of storage events once, writing nothing', async () => {
    const { browser, waas, storage, tabA, tabB, onTabBChange } = twoTabs();
    await signIn(tabA, waas);
    const set = vi.spyOn(storage, 'set');
    const remove = vi.spyOn(storage, 'delete');

    browser.storageChanged();
    browser.storageChanged();
    browser.storageChanged();
    await vi.waitFor(() => expect(tabB.activeWallet).toBeDefined());
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(sessionChangeReasons(onTabBChange)).toEqual(['signedIn']);
    expect(set).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
  });
});
