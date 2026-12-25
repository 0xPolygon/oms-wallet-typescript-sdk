import { afterEach, describe, expect, it, vi } from 'vitest';

import { WalletClientImpl } from '../src/clients/walletClient';
import { Networks } from '../src/networks';
import { MemoryStorageManager } from '../src/storageManager';
import { FakeWaas } from './fixtures/fakeWaas.js';
import {
  MockSigner,
  createLocallyExpiredWallet,
  createWalletWithSession,
  seedSession,
  jsonResponse,
  listenToSessionChanges,
  requestCount,
  sessionChangeReasons,
  testCredential,
  testEnvironment,
  waasErrorResponse,
  testStorageKeys,
  quoteResponse
} from './fixtures/helpers.js';
import { testWalletAccount } from './fixtures/walletAccount.js';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const walletAddress = '0x1111111111111111111111111111111111111111';
const otherCredentialId = '0x04' + '33'.repeat(64);
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

function credentialResponse(expiresAt: string): Response {
  return jsonResponse({ credential: { ...testCredential(), expiresAt } });
}

type Handler = () => Response | Promise<Response> | undefined;

/**
 * Routes each WaaS request by endpoint to `handlers`; an unknown endpoint rejects. A handler
 * returning `undefined` leaves the request unanswered until it is aborted, as `fetch` does.
 */
function stubWaas(handlers: Record<string, Handler>) {
  const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const endpoint = '/' + input.toString().split('/').pop();
    const handler = handlers[endpoint];
    if (!handler) return Promise.reject(new Error(`Unexpected request: ${endpoint}`));
    let response: Response | Promise<Response> | undefined;
    try {
      response = handler();
    } catch (error) {
      return Promise.reject(error);
    }
    if (response) return Promise.resolve(response);
    return new Promise<Response>((_, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
    });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function storedExpiresAt(storage: MemoryStorageManager): string | undefined {
  return JSON.parse(storage.get(testStorageKeys.session) ?? 'null')?.expiresAt;
}

function signMessage(wallet: WalletClientImpl) {
  return wallet.signMessage({ network: Networks.polygon, message: 'hello' });
}

function newClient(storage: MemoryStorageManager, signer = new MockSigner()): WalletClientImpl {
  return new WalletClientImpl({
    publishableKey: 'publishable-key',
    projectId: 'project-id',
    environment: testEnvironment(),
    storage,
    credentialSigner: signer,
    trustedPcr0s: null
  });
}

/** A session stored as a sign-in would leave it. */
function storedSession(
  expiresAt?: string,
  edit?: (record: Record<string, unknown>) => void
): MemoryStorageManager {
  const storage = new MemoryStorageManager();
  seedSession(storage, { expiresAt });
  if (edit) {
    const record = JSON.parse(storage.get(testStorageKeys.session) ?? '{}');
    edit(record);
    storage.set(testStorageKeys.session, JSON.stringify(record));
  }
  return storage;
}

/** Lets an expiry read started now complete. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

async function signedInWithFake() {
  const waas = new FakeWaas();
  waas.install();
  const owned = waas.addWallet(waas.emailIdentity('user@example.com'));
  const signer = new MockSigner();
  const wallet = newClient(new MemoryStorageManager(), signer);
  await wallet.startEmailAuth({ email: 'user@example.com' });
  await wallet.completeEmailAuth({ code: waas.sentCodes.get('user@example.com')! });
  return { waas, wallet, owned, credentialId: await signer.credentialId() };
}

describe('WalletClient sliding credential expiry', () => {
  it('extends, persists, and reschedules the expiry when the expiry timer finds it extended', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    let getCredential = () => credentialResponse('2026-01-01T00:10:00Z');
    const fetchMock = stubWaas({ '/GetCredential': () => getCredential() });
    const storage = new MemoryStorageManager();
    const wallet = await createWalletWithSession(walletAddress, undefined, {
      expiresAt: '2026-01-01T00:02:00Z',
      storage
    });
    const onSessionChange = listenToSessionChanges(wallet);

    await vi.advanceTimersByTimeAsync(2 * MINUTE - 1);
    expect(requestCount(fetchMock, '/GetCredential')).toBe(0);
    await vi.advanceTimersByTimeAsync(1);

    expect(requestCount(fetchMock, '/GetCredential')).toBe(1);
    expect(wallet.session?.expiresAt).toBe('2026-01-01T00:10:00Z');
    expect(storedExpiresAt(storage)).toBe('2026-01-01T00:10:00Z');
    expect(sessionChangeReasons(onSessionChange)).toEqual(['expiryUpdated']);

    // The rescheduled timer reads again at the new expiry.
    getCredential = () => waasErrorResponse('KeyExpired');
    await vi.advanceTimersByTimeAsync(8 * MINUTE - 1);
    expect(requestCount(fetchMock, '/GetCredential')).toBe(1);
    await vi.advanceTimersByTimeAsync(1);

    expect(wallet.session).toBeUndefined();
    expect(sessionChangeReasons(onSessionChange)).toEqual(['expiryUpdated', 'expired']);
  });

  it('keeps a refreshed expiry in memory when storage fails', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    stubWaas({ '/GetCredential': () => credentialResponse('2026-01-01T00:10:00Z') });
    const storage = new MemoryStorageManager();
    const wallet = await createWalletWithSession(walletAddress, undefined, {
      expiresAt: '2026-01-01T00:02:00Z',
      storage
    });
    vi.spyOn(storage, 'set').mockImplementation(() => {
      throw new Error('quota exceeded');
    });
    const onSessionChange = listenToSessionChanges(wallet);
    const unhandledRejection = vi.fn();
    process.on('unhandledRejection', unhandledRejection);

    try {
      await vi.advanceTimersByTimeAsync(2 * MINUTE);
      await vi.advanceTimersByTimeAsync(0);

      expect(wallet.session?.expiresAt).toBe('2026-01-01T00:10:00Z');
      expect(storedExpiresAt(storage)).toBe('2026-01-01T00:02:00Z');
      expect(sessionChangeReasons(onSessionChange)).toEqual(['expiryUpdated']);
      expect(unhandledRejection).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandledRejection);
    }
  });

  it.each(['expire', 'revoke'] as const)(
    'ends the session once when WaaS reports the credential %sd on concurrent calls',
    async (how) => {
      const { waas, wallet, credentialId } = await signedInWithFake();
      const onSessionChange = listenToSessionChanges(wallet);
      if (how === 'expire') waas.expireCredential(credentialId);
      else waas.credentialOf(credentialId)!.revoked = true;

      const results = await Promise.allSettled([signMessage(wallet), signMessage(wallet)]);

      for (const result of results) {
        expect(result).toMatchObject({
          status: 'rejected',
          reason: {
            name: 'OMSWalletSessionError',
            code: 'OMS_SESSION_EXPIRED',
            operation: 'wallet.signMessage'
          }
        });
        expect((result as PromiseRejectedResult).reason.upstreamError).toBeUndefined();
      }
      expect(wallet.session).toBeUndefined();
      expect(sessionChangeReasons(onSessionChange)).toEqual(['expired']);
      expect(onSessionChange).toHaveBeenLastCalledWith(
        expect.objectContaining({
          expiredSession: expect.objectContaining({
            session: expect.objectContaining({
              auth: { type: 'email', email: 'user@example.com' }
            })
          })
        })
      );
    }
  );

  it('ends the session when Execute is rejected for the session credential', async () => {
    let execute = () => waasErrorResponse('KeyExpired');
    const fetchMock = stubWaas({
      '/PrepareEthereumTransaction': () => quoteResponse(),
      '/Execute': () => execute(),
      '/TransactionStatus': () => waasErrorResponse('KeyExpired')
    });
    const send = (wallet: WalletClientImpl) =>
      wallet.sendTransaction({ network: Networks.polygon, to: walletAddress, value: 0n });
    const wallet = await createWalletWithSession(walletAddress);
    const onSessionChange = listenToSessionChanges(wallet);

    await expect(send(wallet)).rejects.toMatchObject({
      name: 'OMSWalletSessionError',
      code: 'OMS_SESSION_EXPIRED',
      operation: 'wallet.sendTransaction',
      cause: { name: 'KeyExpired', code: 7203 }
    });
    expect(wallet.session).toBeUndefined();
    expect(sessionChangeReasons(onSessionChange)).toEqual(['expired']);

    // After a submitted transaction, a rejected status lookup keeps the txnId.
    execute = () => jsonResponse({ status: 'pending' }) as never;
    const nextWallet = await createWalletWithSession(walletAddress);
    await expect(send(nextWallet)).rejects.toMatchObject({
      name: 'OMSWalletTransactionError',
      code: 'OMS_TRANSACTION_STATUS_LOOKUP_FAILED',
      txnId: 'txn-1'
    });
    expect(nextWallet.session).toBeUndefined();
    expect(requestCount(fetchMock, '/TransactionStatus')).toBe(1);
  });

  it('keeps the session when a public request fails with KeyNotFound', async () => {
    stubWaas({ '/InspectCredential': () => waasErrorResponse('KeyNotFound') });
    const wallet = await createWalletWithSession(walletAddress);
    const onSessionChange = listenToSessionChanges(wallet);

    await expect(
      wallet.inspectRemoteCredential({ credentialId: '0x' + '33'.repeat(32) })
    ).rejects.toMatchObject({
      name: 'OMSWalletRequestError',
      operation: 'wallet.inspectRemoteCredential',
      upstreamError: { service: 'waas', name: 'KeyNotFound', code: '7202' }
    });

    expect(wallet.session).toBeDefined();
    expect(sessionChangeReasons(onSessionChange)).toEqual([]);
  });

  it('keeps the session and checks again later when WaaS is unreachable at expiry', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    let getCredential: () => Promise<Response> = async () => {
      throw new TypeError('network down');
    };
    const fetchMock = stubWaas({ '/GetCredential': () => getCredential() });
    const wallet = await createWalletWithSession(walletAddress, undefined, {
      expiresAt: '2026-01-01T00:02:00Z'
    });
    const onSessionChange = listenToSessionChanges(wallet);

    await vi.advanceTimersByTimeAsync(2 * MINUTE);

    expect(requestCount(fetchMock, '/GetCredential')).toBe(1);
    expect(wallet.session?.expiresAt).toBe('2026-01-01T00:02:00Z');
    expect(sessionChangeReasons(onSessionChange)).toEqual([]);

    // An operation on the locally expired session surfaces the network error and keeps it.
    await expect(signMessage(wallet)).rejects.toMatchObject({
      code: 'OMS_REQUEST_FAILED',
      operation: 'wallet.signMessage'
    });
    expect(wallet.session).toBeDefined();

    // The timer's read is retried a minute after it failed.
    getCredential = async () => credentialResponse('2026-02-01T00:00:00Z');
    await vi.advanceTimersByTimeAsync(MINUTE - 1);
    expect(requestCount(fetchMock, '/GetCredential')).toBe(2);
    await vi.advanceTimersByTimeAsync(1);

    expect(requestCount(fetchMock, '/GetCredential')).toBe(3);
    expect(wallet.session?.expiresAt).toBe('2026-02-01T00:00:00Z');
    expect(sessionChangeReasons(onSessionChange)).toEqual(['expiryUpdated']);
  });

  it('refreshes a locally expired session once before concurrent operations and continues them', async () => {
    const fetchMock = stubWaas({
      '/GetCredential': () => credentialResponse('2099-06-01T00:00:00Z'),
      '/SignMessage': () => {
        expect(requestCount(fetchMock, '/GetCredential')).toBe(1);
        return jsonResponse({ signature: '0xsigned' });
      }
    });
    const wallet = await createLocallyExpiredWallet(walletAddress);

    await expect(Promise.all([signMessage(wallet), signMessage(wallet)])).resolves.toEqual([
      '0xsigned',
      '0xsigned'
    ]);

    expect(requestCount(fetchMock, '/GetCredential')).toBe(1);
    expect(wallet.session?.expiresAt).toBe('2099-06-01T00:00:00Z');
  });

  it('refreshes in the background after session activity once the last read is 6 hours old', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    const fetchMock = stubWaas({
      '/GetCredential': () => credentialResponse('2026-01-11T06:00:00Z'),
      '/SignMessage': () => jsonResponse({ signature: '0xsigned' })
    });
    const wallet = await createWalletWithSession(walletAddress, undefined, {
      expiresAt: '2026-01-08T00:00:00Z'
    });

    vi.setSystemTime(new Date('2026-01-01T05:59:59Z'));
    await signMessage(wallet);
    expect(requestCount(fetchMock, '/GetCredential')).toBe(0);

    vi.setSystemTime(new Date('2026-01-01T06:00:00Z'));
    await signMessage(wallet);
    await vi.waitFor(() => expect(wallet.session?.expiresAt).toBe('2026-01-11T06:00:00Z'));
    await signMessage(wallet);

    expect(requestCount(fetchMock, '/GetCredential')).toBe(1);
  });

  it('signs a request issued during a background expiry read only after the read completes', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    let resolveGetCredential!: (response: Response) => void;
    const fetchMock = stubWaas({
      '/GetCredential': () => new Promise<Response>((resolve) => (resolveGetCredential = resolve)),
      '/SignMessage': () => jsonResponse({ signature: '0xsigned' })
    });
    const signer = new MockSigner();
    const wallet = await createWalletWithSession(walletAddress, undefined, { signer });
    vi.setSystemTime(Date.now() + 6 * HOUR);
    await signMessage(wallet);
    await vi.waitFor(() => expect(requestCount(fetchMock, '/GetCredential')).toBe(1));

    const pending = signMessage(wallet);
    await settle();
    expect(requestCount(fetchMock, '/SignMessage')).toBe(1);
    expect(signer.preimages).toHaveLength(2);

    resolveGetCredential(credentialResponse('2099-06-01T00:00:00Z'));
    await expect(pending).resolves.toBe('0xsigned');
    expect(signer.preimages).toHaveLength(3);
  });

  it('starts an expiry read only after in-flight signed session requests finish', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    const signResponses: Array<(response: Response) => void> = [];
    const fetchMock = stubWaas({
      '/GetCredential': () => credentialResponse('2026-02-01T00:00:00Z'),
      '/SignMessage': () => new Promise<Response>((resolve) => signResponses.push(resolve))
    });
    const wallet = await createWalletWithSession(walletAddress, undefined, {
      expiresAt: '2026-01-01T00:02:00Z'
    });

    const first = signMessage(wallet);
    await vi.waitFor(() => expect(requestCount(fetchMock, '/SignMessage')).toBe(1));
    vi.setSystemTime(new Date('2026-01-01T00:03:00Z'));
    const second = signMessage(wallet);
    await settle();
    expect(requestCount(fetchMock, '/GetCredential')).toBe(0);

    signResponses[0](jsonResponse({ signature: '0xfirst' }));
    await expect(first).resolves.toBe('0xfirst');
    await vi.waitFor(() => expect(requestCount(fetchMock, '/SignMessage')).toBe(2));
    expect(requestCount(fetchMock, '/GetCredential')).toBe(1);
    signResponses[1](jsonResponse({ signature: '0xsecond' }));
    await expect(second).resolves.toBe('0xsecond');
  });

  it('ignores a refresh result that arrives after the session was replaced', async () => {
    let resolveGetCredential!: (response: Response) => void;
    const fetchMock = stubWaas({
      '/GetCredential': () => new Promise<Response>((resolve) => (resolveGetCredential = resolve))
    });
    let onStorage!: (event: { key: string }) => void;
    vi.stubGlobal('addEventListener', (type: string, listener: typeof onStorage) => {
      if (type === 'storage') onStorage = listener;
    });
    const storage = storedSession('2099-01-01T00:00:00Z');
    const signer = new MockSigner();
    const wallet = newClient(storage, signer);
    await vi.waitFor(() => expect(requestCount(fetchMock, '/GetCredential')).toBe(1));
    const answerRead = resolveGetCredential;

    // Another tab signs in again, with its own key.
    seedSession(storage, {
      wallet: testWalletAccount('wallet-new', walletAddress),
      expiresAt: '2098-01-01T00:00:00Z',
      signerCredentialId: otherCredentialId
    });
    signer.setCredential(otherCredentialId);
    onStorage({ key: testStorageKeys.session });
    await vi.waitFor(() => expect(wallet.activeWallet?.id).toBe('wallet-new'));
    answerRead(credentialResponse('2099-06-01T00:00:00Z'));
    await settle();

    expect(wallet.activeWallet?.id).toBe('wallet-new');
    expect(wallet.session?.expiresAt).toBe('2098-01-01T00:00:00Z');
    expect(storedExpiresAt(storage)).toBe('2098-01-01T00:00:00Z');
    // Leaves no read outstanding in either key's queue.
    resolveGetCredential(credentialResponse('2098-01-01T00:00:00Z'));
    await settle();
  });
});

describe('WalletClient credential revocation', () => {
  it('ends the session when the expiry timer finds the credential revoked', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    const fetchMock = stubWaas({ '/GetCredential': () => waasErrorResponse('Unauthorized') });
    const signer = Object.assign(new MockSigner(), { clear: vi.fn(async () => {}) });
    const wallet = await createWalletWithSession(walletAddress, undefined, {
      expiresAt: '2026-01-01T00:02:00Z',
      signer
    });
    const onSessionChange = listenToSessionChanges(wallet);

    await vi.advanceTimersByTimeAsync(2 * MINUTE);

    expect(requestCount(fetchMock, '/GetCredential')).toBe(1);
    expect(wallet.session).toBeUndefined();
    expect(signer.clear).toHaveBeenCalledOnce();
    expect(sessionChangeReasons(onSessionChange)).toEqual(['expired']);
    expect(onSessionChange).toHaveBeenLastCalledWith(
      expect.objectContaining({
        expiredSession: expect.objectContaining({ expiredAt: '2026-01-01T00:02:00Z' })
      })
    );
  });

  it('fails an operation with OMS_SESSION_EXPIRED when the expiry refresh finds the credential revoked', async () => {
    const fetchMock = stubWaas({ '/GetCredential': () => waasErrorResponse('Unauthorized') });
    const wallet = await createLocallyExpiredWallet(walletAddress);
    const onSessionChange = listenToSessionChanges(wallet);

    const error = await signMessage(wallet).catch((reason: unknown) => reason);

    expect(error).toMatchObject({
      name: 'OMSWalletSessionError',
      code: 'OMS_SESSION_EXPIRED',
      operation: 'wallet.signMessage',
      cause: { name: 'Unauthorized', code: 7207 }
    });
    expect(requestCount(fetchMock, '/SignMessage')).toBe(0);
    expect(wallet.session).toBeUndefined();
    expect(sessionChangeReasons(onSessionChange)).toEqual(['expired']);
  });

  it('keeps the session when the expiry refresh gets a gateway Unauthorized error', async () => {
    // Fake timers keep the kept session's retry timer from running into later tests.
    vi.useFakeTimers();
    stubWaas({
      '/GetCredential': () =>
        jsonResponse(
          { code: 1000, name: 'Unauthorized', message: 'Unauthorized', status: 401 },
          401
        )
    });
    const wallet = await createLocallyExpiredWallet(walletAddress);

    await expect(signMessage(wallet)).rejects.toMatchObject({
      name: 'OMSWalletRequestError',
      operation: 'wallet.signMessage',
      upstreamError: { service: 'waas', code: '1000' }
    });

    expect(wallet.session).toBeDefined();
  });

  it.each([
    ['the credential is valid', () => credentialResponse('2099-06-01T00:00:00Z'), true],
    ['the credential was revoked', () => waasErrorResponse('Unauthorized'), false]
  ])(
    'tells a wallet call failing with Unauthorized apart by one expiry read when %s',
    async (_label, getCredential, kept) => {
      const fetchMock = stubWaas({
        '/SignMessage': () => waasErrorResponse('Unauthorized'),
        '/GetCredential': getCredential
      });
      const wallet = await createWalletWithSession(walletAddress);
      const onSessionChange = listenToSessionChanges(wallet);

      await expect(signMessage(wallet)).rejects.toMatchObject({
        code: 'OMS_REQUEST_FAILED',
        status: 401,
        upstreamError: { service: 'waas', name: 'Unauthorized', code: '7207' }
      });

      await vi.waitFor(() => expect(requestCount(fetchMock, '/GetCredential')).toBe(1));
      await settle();
      expect(wallet.session !== undefined).toBe(kept);
      expect(sessionChangeReasons(onSessionChange).includes('expired')).toBe(!kept);
    }
  );
});

describe('WalletClient wallet activation and refreshed expiry', () => {
  const T0 = Date.parse('2026-01-01T00:00:00Z');
  const walletTwoJson = {
    id: 'wallet-2',
    networkFamily: 'evm',
    keyOrigin: 'enclave',
    address: '0x2222222222222222222222222222222222222222'
  };

  it('keeps an expiry read during a wallet switch instead of the expiry from before it', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    let resolveRead!: (response: Response) => void;
    let resolveUseWallet!: (response: Response) => void;
    const fetchMock = stubWaas({
      '/GetCredential': () => new Promise<Response>((resolve) => (resolveRead = resolve)),
      '/UseWallet': () => new Promise<Response>((resolve) => (resolveUseWallet = resolve)),
      '/SignMessage': () => jsonResponse({ signature: '0xsigned' })
    });
    const storage = storedSession('2026-01-11T00:00:00Z');
    const wallet = newClient(storage);
    await vi.advanceTimersByTimeAsync(0);
    expect(requestCount(fetchMock, '/GetCredential')).toBe(1);

    // The switch starts while the restore read is in flight; its request waits for the read.
    const switched = wallet.useWallet({ walletId: 'wallet-2' });
    await vi.advanceTimersByTimeAsync(0);
    vi.setSystemTime(T0 + MINUTE);
    resolveRead(credentialResponse('2026-01-12T00:00:00Z'));
    await vi.advanceTimersByTimeAsync(0);
    expect(wallet.session?.expiresAt).toBe('2026-01-12T00:00:00Z');

    vi.setSystemTime(T0 + 2 * MINUTE);
    await vi.waitFor(() => expect(requestCount(fetchMock, '/UseWallet')).toBe(1));
    resolveUseWallet(jsonResponse({ wallet: walletTwoJson }));
    await expect(switched).resolves.toMatchObject({ wallet: { id: 'wallet-2' } });

    expect(wallet.session?.expiresAt).toBe('2026-01-12T00:00:00Z');
    expect(storedExpiresAt(storage)).toBe('2026-01-12T00:00:00Z');
    // The switch read nothing: the next read is due six hours after the restore read.
    vi.setSystemTime(T0 + MINUTE + 6 * HOUR);
    await signMessage(wallet);
    await vi.waitFor(() => expect(requestCount(fetchMock, '/GetCredential')).toBe(2));
    // Leaves nothing outstanding in the credential's queue for later tests.
    resolveRead(credentialResponse('2026-01-12T00:00:00Z'));
    await vi.advanceTimersByTimeAsync(0);
  });

  it("keeps another tab's wallet selection when this tab stores a refreshed expiry", async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    let expiresAt = '2099-05-01T00:00:00Z';
    const fetchMock = stubWaas({
      '/GetCredential': () => credentialResponse(expiresAt),
      '/UseWallet': () => jsonResponse({ wallet: walletTwoJson }),
      '/SignMessage': () => jsonResponse({ signature: '0xsigned' })
    });
    const storage = storedSession('2099-01-01T00:00:00Z');
    const tabA = newClient(storage);
    const tabB = newClient(storage);
    await vi.waitFor(() => expect(requestCount(fetchMock, '/GetCredential')).toBe(2));

    await tabA.useWallet({ walletId: 'wallet-2' });
    expiresAt = '2099-06-01T00:00:00Z';
    vi.setSystemTime(Date.now() + 6 * HOUR);
    await signMessage(tabB);
    await vi.waitFor(() => expect(tabB.session?.expiresAt).toBe(expiresAt));

    const stored = JSON.parse(storage.get(testStorageKeys.session) ?? 'null');
    expect(stored.wallet.id).toBe('wallet-2');
    expect(stored.expiresAt).toBe(expiresAt);
    expect(tabB.activeWallet?.id).toBe('wallet-id');
  });
});

describe('WalletClient expiry timer', () => {
  it('re-arms the expiry timer of a 180-day session at the timer limit without a request', async () => {
    const maxTimerMs = 2_147_483_647;
    const lifetimeMs = 180 * DAY;
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    const fetchMock = stubWaas({ '/GetCredential': () => waasErrorResponse('KeyExpired') });
    const wallet = await createWalletWithSession(walletAddress, undefined, {
      expiresAt: new Date(Date.now() + lifetimeMs).toISOString()
    });

    // The timer fires at the setTimeout limit, finds the session not due, and re-arms.
    await vi.advanceTimersByTimeAsync(maxTimerMs);
    expect(wallet.session).toBeDefined();

    // The re-armed timer ends it at its expiry, which is also its lifetime cap.
    await vi.advanceTimersByTimeAsync(lifetimeMs - maxTimerMs - 1);
    expect(wallet.session).toBeDefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(wallet.session).toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('WalletClient session signer check', () => {
  it.each([
    [
      'replaced by another sign-in',
      (signer: MockSigner) => signer.setCredential(otherCredentialId)
    ],
    [
      'reporting no credential',
      (signer: MockSigner) =>
        vi.spyOn(signer, 'credentialId').mockResolvedValue(undefined as unknown as string)
    ]
  ])(
    'clears the session without a request and notifies when the signer key is %s before the expiry check',
    async (_label, breakSigner) => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
      const fetchMock = stubWaas({
        '/GetCredential': () => credentialResponse('2026-02-01T00:00:00Z')
      });
      const storage = new MemoryStorageManager();
      const signer = new MockSigner();
      const wallet = await createWalletWithSession(walletAddress, undefined, {
        expiresAt: '2026-01-01T00:02:00Z',
        storage,
        signer
      });
      const onSessionChange = listenToSessionChanges(wallet);
      const storageSet = vi.spyOn(storage, 'set');

      breakSigner(signer);
      await vi.advanceTimersByTimeAsync(2 * MINUTE);

      expect(fetchMock).not.toHaveBeenCalled();
      expect(signer.preimages).toHaveLength(0);
      expect(storageSet).not.toHaveBeenCalled();
      expect(storage.get(testStorageKeys.session)).toBeNull();
      expect(wallet.session).toBeUndefined();
      // No operation reports the end, so listeners (such as the wagmi connector) learn it here.
      expect(sessionChangeReasons(onSessionChange)).toEqual(['expired']);
      expect(onSessionChange.mock.lastCall?.[0]).toMatchObject({
        reason: 'expired',
        expiredSession: { expiredAt: '2026-01-01T00:02:00Z' }
      });
    }
  );

  it('signs out when the restore read finds the signer key replaced by another sign-in', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    const fetchMock = stubWaas({
      '/GetCredential': () => credentialResponse('2026-02-01T00:00:00Z')
    });
    const wallet = newClient(storedSession(), new MockSigner(otherCredentialId));
    const onSessionChange = listenToSessionChanges(wallet);
    await vi.advanceTimersByTimeAsync(0);

    expect(fetchMock).not.toHaveBeenCalled();
    expect(wallet.session).toBeUndefined();
    expect(onSessionChange.mock.calls).toEqual([
      [{ reason: 'signedOut', activeWallet: undefined, session: undefined }]
    ]);
  });

  it('keeps the stored session and key of a newer sign-in in another tab when the expiry check finds the key replaced', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    const fetchMock = stubWaas({
      '/GetCredential': () => credentialResponse('2026-02-01T00:00:00Z')
    });
    const storage = new MemoryStorageManager();
    const signer = Object.assign(new MockSigner(), { clear: vi.fn(async () => {}) });
    const wallet = await createWalletWithSession(walletAddress, undefined, {
      expiresAt: '2026-01-01T00:02:00Z',
      storage,
      signer
    });

    const newerSession = JSON.stringify({
      ...JSON.parse(storage.get(testStorageKeys.session) ?? '{}'),
      signerCredentialId: otherCredentialId,
      expiresAt: '2026-03-01T00:00:00Z'
    });
    storage.set(testStorageKeys.session, newerSession);
    signer.setCredential(otherCredentialId);
    await vi.advanceTimersByTimeAsync(2 * MINUTE);

    expect(fetchMock).not.toHaveBeenCalled();
    expect(wallet.session).toBeUndefined();
    expect(storage.get(testStorageKeys.session)).toBe(newerSession);
    expect(signer.clear).not.toHaveBeenCalled();
  });

  it('rejects an operation on a locally expired session without a request when the signer key was replaced', async () => {
    const fetchMock = stubWaas({
      '/GetCredential': () => credentialResponse('2099-06-01T00:00:00Z'),
      '/SignMessage': () => jsonResponse({ signature: '0xsigned' })
    });
    const storage = new MemoryStorageManager();
    const signer = new MockSigner();
    const wallet = await createLocallyExpiredWallet(walletAddress, undefined, {
      storage,
      signer
    });
    const onSessionChange = listenToSessionChanges(wallet);

    signer.setCredential(otherCredentialId);

    await expect(signMessage(wallet)).rejects.toMatchObject({
      name: 'OMSWalletSessionError',
      code: 'OMS_SESSION_EXPIRED',
      operation: 'wallet.signMessage'
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(storage.get(testStorageKeys.session)).toBeNull();
    expect(sessionChangeReasons(onSessionChange)).toEqual(['expired']);
  });
});

describe('WalletClient lifetime cap', () => {
  const T0 = Date.parse('2026-01-01T00:00:00Z');
  const walletJson = {
    id: 'wallet-id',
    networkFamily: 'evm',
    keyOrigin: 'enclave',
    address: walletAddress
  };
  const iso = (ms: number) => new Date(ms).toISOString();

  /** Advances the fake clock to `ms` (epoch), running due timers. */
  const advanceTo = (ms: number) => vi.advanceTimersByTimeAsync(ms - Date.now());

  /** WaaS handlers for an email sign-in whose `CompleteAuth` reports `expiresAt` (epoch ms). */
  function emailSignInHandlers(expiresAt: number) {
    return {
      '/CommitVerifier': () => jsonResponse({ verifier: 'verifier-1', challenge: 'challenge-1' }),
      '/CompleteAuth': () =>
        jsonResponse({
          identity: { type: 'email', sub: 'user-1' },
          wallets: [walletJson],
          credential: { ...testCredential(), expiresAt: iso(expiresAt) },
          email: 'user@example.com'
        }),
      '/UseWallet': () => jsonResponse({ wallet: walletJson })
    };
  }

  async function signIn(
    wallet: WalletClientImpl,
    sessionLifetimeSeconds: number,
    walletSelection: 'automatic' | 'manual' = 'automatic'
  ) {
    await wallet.startEmailAuth({ email: 'user@example.com', sessionLifetimeSeconds });
    return wallet.completeEmailAuth({ code: '123456', walletSelection });
  }

  it('ends a session at its lifetime cap at its expiry, without a request', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    const fetchMock = stubWaas({
      ...emailSignInHandlers(T0 + 70_000),
      '/GetCredential': () => credentialResponse(iso(T0 + 10 * DAY))
    });
    const wallet = newClient(new MemoryStorageManager());
    const onSessionChange = listenToSessionChanges(wallet);
    await signIn(wallet, 70);

    await advanceTo(T0 + 70_000 - 1);
    expect(wallet.session).toBeDefined();
    await advanceTo(T0 + 70_000);

    expect(wallet.session).toBeUndefined();
    expect(sessionChangeReasons(onSessionChange)).toEqual(['signedIn', 'expired']);
    expect(requestCount(fetchMock, '/GetCredential')).toBe(0);
  });

  it('fails a call on a session past its lifetime cap without a request', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(T0);
    const fetchMock = stubWaas({
      ...emailSignInHandlers(T0 + 70_000),
      '/GetCredential': () => credentialResponse(iso(T0 + 10 * DAY)),
      '/SignMessage': () => jsonResponse({ signature: '0xsigned' })
    });
    const wallet = newClient(new MemoryStorageManager());
    await signIn(wallet, 70);

    vi.setSystemTime(T0 + 70_000);
    await expect(signMessage(wallet)).rejects.toMatchObject({ code: 'OMS_SESSION_EXPIRED' });

    expect(requestCount(fetchMock, '/GetCredential')).toBe(0);
    expect(requestCount(fetchMock, '/SignMessage')).toBe(0);
  });

  it('ends a session at its lifetime cap after use moved its expiry there', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    const ceiling = T0 + 10 * DAY + 3 * HOUR;
    const fetchMock = stubWaas({
      ...emailSignInHandlers(T0 + 10 * DAY),
      '/GetCredential': () => credentialResponse(iso(ceiling))
    });
    const wallet = newClient(new MemoryStorageManager());
    await signIn(wallet, (10 * DAY + 3 * HOUR) / 1000);

    // Below the cap at the sign-in expiry: the timer reads, and WaaS reports the cap.
    await advanceTo(T0 + 10 * DAY);
    expect(requestCount(fetchMock, '/GetCredential')).toBe(1);
    expect(wallet.session?.expiresAt).toBe(iso(ceiling));

    await advanceTo(ceiling);
    expect(wallet.session).toBeUndefined();
    expect(requestCount(fetchMock, '/GetCredential')).toBe(1);
  });

  it('records the lifetime cap at a manual wallet selection', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    stubWaas(emailSignInHandlers(T0 + 10 * DAY));
    const storage = new MemoryStorageManager();
    const selection = await signIn(newClient(storage), 180 * 24 * 60 * 60, 'manual');

    await advanceTo(T0 + MINUTE);
    await (selection as any).selectWallet({ walletId: 'wallet-id' });

    expect(JSON.parse(storage.get(testStorageKeys.session) ?? 'null')).toMatchObject({
      expiryCeiling: iso(T0 + 180 * DAY)
    });
  });

  it.each([
    ['without the bounds', (record: Record<string, unknown>) => record],
    [
      'with invalid bounds',
      (record: Record<string, unknown>) => Object.assign(record, { expiryCeiling: 'not a date' })
    ]
  ])('discards a session stored %s on restore', async (_label, edit) => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    const fetchMock = stubWaas({
      '/GetCredential': () => credentialResponse(iso(T0 + 10 * DAY))
    });
    const storage = storedSession(iso(T0 + 10 * DAY), (record) => {
      delete record.expiryCeiling;
      edit(record);
    });

    const wallet = newClient(storage);
    await vi.advanceTimersByTimeAsync(0);

    expect(wallet.session).toBeUndefined();
    expect(storage.get(testStorageKeys.session)).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('WalletClient restore read', () => {
  /** A stand-in for the browser document: its visibility, prerendering, and their events. */
  class FakeDocument extends EventTarget {
    constructor(
      public visibilityState: 'visible' | 'hidden',
      public prerendering = false
    ) {
      super();
    }
  }

  function restoreSession() {
    const fetchMock = stubWaas({
      '/GetCredential': () => credentialResponse('2099-06-01T00:00:00Z')
    });
    return { fetchMock, wallet: newClient(storedSession()) };
  }

  it('reads the expiry of a session restored in a hidden page once the page is shown, once', async () => {
    const doc = new FakeDocument('hidden');
    vi.stubGlobal('document', doc);
    const { fetchMock, wallet } = restoreSession();
    await settle();
    expect(wallet.session).toBeDefined();
    expect(requestCount(fetchMock, '/GetCredential')).toBe(0);

    doc.visibilityState = 'visible';
    doc.dispatchEvent(new Event('visibilitychange'));
    await settle();
    expect(requestCount(fetchMock, '/GetCredential')).toBe(1);
    expect(wallet.session?.expiresAt).toBe('2099-06-01T00:00:00Z');

    doc.dispatchEvent(new Event('visibilitychange'));
    await settle();
    expect(requestCount(fetchMock, '/GetCredential')).toBe(1);
  });

  it('reads the expiry of a session restored in a prerendered page once it is activated', async () => {
    const doc = new FakeDocument('visible', true);
    vi.stubGlobal('document', doc);
    const { fetchMock } = restoreSession();
    await settle();
    expect(requestCount(fetchMock, '/GetCredential')).toBe(0);

    doc.prerendering = false;
    doc.dispatchEvent(new Event('prerenderingchange'));
    await settle();
    expect(requestCount(fetchMock, '/GetCredential')).toBe(1);
  });

  it('stops waiting for the page to be shown once the restored session ends', async () => {
    const doc = new FakeDocument('hidden');
    vi.stubGlobal('document', doc);
    const { fetchMock, wallet } = restoreSession();
    await settle();

    await wallet.signOut();
    doc.visibilityState = 'visible';
    doc.dispatchEvent(new Event('visibilitychange'));
    await settle();

    expect(requestCount(fetchMock, '/GetCredential')).toBe(0);
  });

  describe('of a session whose saved expiry has passed', () => {
    const signedInAt = Date.parse('2026-01-01T00:00:00Z');
    const savedExpiry = '2026-01-11T00:00:00.000Z';
    const afterExpiry = Date.parse(savedExpiry) + 4 * HOUR;
    const extended = '2026-01-21T04:00:00Z';

    /** Saves a session signed in at `signedInAt`, then loads it at `now`. */
    function load(
      now: number,
      edit?: (record: Record<string, unknown>) => void,
      signer = new MockSigner()
    ) {
      vi.setSystemTime(signedInAt);
      const storage = storedSession(savedExpiry, edit);
      vi.setSystemTime(now);
      const wallet = newClient(storage, signer);
      return { storage, wallet, onSessionChange: listenToSessionChanges(wallet) };
    }

    it('keeps it when the read finds it extended on the server', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      const fetchMock = stubWaas({ '/GetCredential': () => credentialResponse(extended) });
      const { wallet, onSessionChange } = load(afterExpiry);
      expect(wallet.session).toBeDefined();
      await settle();

      expect(requestCount(fetchMock, '/GetCredential')).toBe(1);
      expect(wallet.session?.expiresAt).toBe(extended);
      expect(sessionChangeReasons(onSessionChange)).toEqual(['expiryUpdated']);
    });

    it.each([4 * HOUR, 30 * DAY])(
      'lets the read end it when the server ended it, %d ms after its saved expiry',
      async (offset) => {
        vi.useFakeTimers({ toFake: ['Date'] });
        const fetchMock = stubWaas({ '/GetCredential': () => waasErrorResponse('KeyExpired') });
        const { wallet, onSessionChange } = load(Date.parse(savedExpiry) + offset);
        expect(wallet.session).toBeDefined();
        await settle();

        expect(requestCount(fetchMock, '/GetCredential')).toBe(1);
        expect(wallet.session).toBeUndefined();
        expect(sessionChangeReasons(onSessionChange)).toEqual(['expired']);
      }
    );

    it('retries a read that could not reach the wallet API, backing off from 1 minute', async () => {
      vi.useFakeTimers();
      let reads = 0;
      const fetchMock = stubWaas({
        '/GetCredential': () =>
          ++reads <= 2
            ? Promise.reject(new TypeError('fetch failed'))
            : waasErrorResponse('KeyExpired')
      });
      const { wallet, onSessionChange } = load(afterExpiry);
      await vi.advanceTimersByTimeAsync(0);
      expect(requestCount(fetchMock, '/GetCredential')).toBe(1);
      expect(wallet.session).toBeDefined();

      await vi.advanceTimersByTimeAsync(MINUTE);
      expect(requestCount(fetchMock, '/GetCredential')).toBe(2);
      await vi.advanceTimersByTimeAsync(2 * MINUTE - 1);
      expect(requestCount(fetchMock, '/GetCredential')).toBe(2);
      await vi.advanceTimersByTimeAsync(1);

      expect(requestCount(fetchMock, '/GetCredential')).toBe(3);
      expect(sessionChangeReasons(onSessionChange)).toEqual(['expired']);
    });

    it('stops retrying the read once a wallet call reads the expiry', async () => {
      vi.useFakeTimers();
      let reads = 0;
      const fetchMock = stubWaas({
        '/GetCredential': () =>
          ++reads === 1
            ? Promise.reject(new TypeError('fetch failed'))
            : credentialResponse(extended),
        '/SignMessage': () => jsonResponse({ signature: '0xsigned' })
      });
      const { wallet } = load(afterExpiry);
      await vi.advanceTimersByTimeAsync(0);

      await signMessage(wallet);
      expect(requestCount(fetchMock, '/GetCredential')).toBe(2);
      expect(wallet.session?.expiresAt).toBe(extended);

      await vi.advanceTimersByTimeAsync(HOUR);
      expect(requestCount(fetchMock, '/GetCredential')).toBe(2);
    });

    it('holds a retry while the page is hidden and reads once it is shown', async () => {
      vi.useFakeTimers();
      const doc = Object.assign(new EventTarget(), {
        visibilityState: 'visible',
        prerendering: false
      });
      vi.stubGlobal('document', doc);
      let reads = 0;
      const fetchMock = stubWaas({
        '/GetCredential': () =>
          ++reads === 1
            ? Promise.reject(new TypeError('fetch failed'))
            : credentialResponse(extended)
      });
      const { wallet } = load(afterExpiry);
      await vi.advanceTimersByTimeAsync(0);
      expect(requestCount(fetchMock, '/GetCredential')).toBe(1);

      doc.visibilityState = 'hidden';
      await vi.advanceTimersByTimeAsync(10 * MINUTE);
      expect(requestCount(fetchMock, '/GetCredential')).toBe(1);

      doc.visibilityState = 'visible';
      doc.dispatchEvent(new Event('visibilitychange'));
      await vi.advanceTimersByTimeAsync(0);
      expect(requestCount(fetchMock, '/GetCredential')).toBe(2);
      expect(wallet.session?.expiresAt).toBe(extended);
    });

    it('ends it without a read once its lifetime cap has passed', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      const fetchMock = stubWaas({ '/GetCredential': () => credentialResponse(extended) });
      const cap = new Date(Date.parse(savedExpiry) + HOUR).toISOString();
      const { wallet } = load(Date.parse(cap), (record) => {
        record.expiryCeiling = cap;
      });
      await settle();

      expect(wallet.session).toBeUndefined();
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('keeps replaying the expiry on later loads after a read ended it', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      stubWaas({ '/GetCredential': () => waasErrorResponse('KeyExpired') });
      const { storage, onSessionChange } = load(afterExpiry);
      await settle();
      expect(sessionChangeReasons(onSessionChange)).toEqual(['expired']);

      // The expiry cleared the signing key and kept the record as the sign-in hint.
      for (const hours of [5, 6]) {
        vi.setSystemTime(Date.parse(savedExpiry) + hours * HOUR);
        const wallet = newClient(storage, new MockSigner(undefined, false));
        const next = listenToSessionChanges(wallet);
        await settle();
        expect(wallet.session).toBeUndefined();
        expect(sessionChangeReasons(next)).toEqual(['expired']);
        expect(storage.get(testStorageKeys.session)).toBeTruthy();
      }
    });
  });
});

describe('WalletClient request deadline', () => {
  /** A signer whose signing the test can hold up or fail. */
  class ControlledSigner extends MockSigner {
    signing: 'normal' | 'hang' | 'fail' = 'normal';
    private finish?: () => void;

    async sign(preimage: string): Promise<string> {
      if (this.signing === 'fail') throw new Error('Signer unavailable');
      if (this.signing === 'hang') await new Promise<void>((resolve) => (this.finish = resolve));
      return super.sign(preimage);
    }

    finishSigning(): void {
      this.finish?.();
    }
  }

  function waasExecuteError(name: string, code: number, status: number) {
    return new Response(JSON.stringify({ error: name, code, msg: name, status }), {
      status,
      headers: { 'Content-Type': 'application/json' }
    });
  }

  /** Stubs WaaS for a sponsored transaction whose `Execute` answers `execute`. */
  function stubTransaction(execute: Handler, others: Record<string, Handler> = {}) {
    return stubWaas({
      ...others,
      '/PrepareEthereumTransaction': () => quoteResponse(),
      '/Execute': execute,
      '/TransactionStatus': () => jsonResponse({ status: 'executed', txnHash: '0xhash' })
    });
  }

  function sendTransaction(wallet: WalletClientImpl) {
    return wallet
      .sendTransaction({ network: Networks.polygon, to: walletAddress, value: 0n })
      .catch((caught: unknown) => caught);
  }

  it('fails a request WaaS does not answer within 30 seconds and lets later requests run', async () => {
    vi.useFakeTimers();
    let answer = false;
    const fetchMock = stubWaas({
      '/SignMessage': () => (answer ? jsonResponse({ signature: '0xsigned' }) : undefined),
      '/GetCredential': () => credentialResponse('2099-01-01T00:00:00Z')
    });
    const wallet = await createWalletWithSession(walletAddress);

    const unanswered = signMessage(wallet).catch((caught: unknown) => caught);
    await vi.advanceTimersByTimeAsync(30_000);

    expect(await unanswered).toMatchObject({
      code: 'OMS_REQUEST_FAILED',
      operation: 'wallet.signMessage'
    });
    answer = true;
    vi.setSystemTime(Date.now() + 6 * HOUR);
    await expect(signMessage(wallet)).resolves.toBe('0xsigned');
    // Nor does an expiry read wait for the abandoned request.
    await vi.waitFor(() => expect(requestCount(fetchMock, '/GetCredential')).toBe(1));
  });

  it('fails a request whose response body WaaS does not finish within 30 seconds', async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        const body = new ReadableStream({
          start(controller) {
            init?.signal?.addEventListener('abort', () => controller.error(init.signal?.reason));
          }
        });
        return new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' } });
      })
    );
    const wallet = await createWalletWithSession(walletAddress);

    const pending = signMessage(wallet).catch((caught: unknown) => caught);
    await vi.advanceTimersByTimeAsync(30_000);

    expect(await pending).toMatchObject({
      code: 'OMS_REQUEST_FAILED',
      operation: 'wallet.signMessage'
    });
  });

  it('sends nothing when signing finishes after the deadline, and does not hold up expiry reads', async () => {
    vi.useFakeTimers();
    const fetchMock = stubWaas({
      '/SignMessage': () => jsonResponse({ signature: '0xsigned' }),
      '/GetCredential': () => credentialResponse('2099-01-01T00:00:00Z')
    });
    const signer = new ControlledSigner();
    const wallet = await createWalletWithSession(walletAddress, undefined, { signer });
    signer.signing = 'hang';

    const pending = signMessage(wallet).catch((caught: unknown) => caught);
    await vi.advanceTimersByTimeAsync(30_000);

    expect(await pending).toMatchObject({ code: 'OMS_REQUEST_FAILED' });
    // While the signer still hangs, later requests and an expiry read are sent.
    signer.signing = 'normal';
    vi.setSystemTime(Date.now() + 6 * HOUR);
    await expect(signMessage(wallet)).resolves.toBe('0xsigned');
    await vi.waitFor(() => expect(requestCount(fetchMock, '/GetCredential')).toBe(1));

    signer.finishSigning();
    await vi.advanceTimersByTimeAsync(0);
    expect(requestCount(fetchMock, '/SignMessage')).toBe(1);
  });

  it.each([
    ['hang', 'OMS_REQUEST_FAILED'],
    ['fail', 'OMS_STORAGE_ERROR']
  ] as const)(
    'reports an Execute whose signing does not complete (%s) without a txnId: %s',
    async (signing, code) => {
      vi.useFakeTimers();
      const signer = new ControlledSigner();
      const fetchMock = stubWaas({
        '/PrepareEthereumTransaction': () => {
          signer.signing = signing;
          return quoteResponse();
        },
        '/Execute': () => jsonResponse({ status: 'pending' })
      });
      const wallet = await createWalletWithSession(walletAddress, undefined, { signer });

      const result = sendTransaction(wallet);
      await vi.advanceTimersByTimeAsync(30_000);
      const caught = await result;

      // Nothing was sent, so the outcome is known.
      expect(caught).toMatchObject({ code, operation: 'wallet.execute' });
      expect((caught as { txnId?: string }).txnId).toBeUndefined();
      expect(requestCount(fetchMock, '/Execute')).toBe(0);
    }
  );

  it.each([
    ['a 502 TransactionBroadcastFailed', 'TransactionBroadcastFailed', 7311, 502, 3],
    ['a 500 error', 'DatabaseError', 7102, 500, 2]
  ])(
    'resends an unconfirmed Execute with the same txnId after %s until WaaS accepts it',
    async (_label, name, code, status, sends) => {
      vi.useFakeTimers();
      let executes = 0;
      const fetchMock = stubTransaction(() =>
        ++executes < sends
          ? waasExecuteError(name, code, status)
          : jsonResponse({ status: 'pending' })
      );
      const wallet = await createWalletWithSession(walletAddress);

      const result = sendTransaction(wallet);
      await vi.advanceTimersByTimeAsync(3_000);

      expect(await result).toMatchObject({ txnId: 'txn-1', status: 'executed' });
      const txnIds = fetchMock.mock.calls
        .filter(([input]) => input.toString().endsWith('/Execute'))
        .map(([, init]) => JSON.parse(String(init?.body)).txnId);
      expect(txnIds).toEqual(Array(sends).fill('txn-1'));
    }
  );

  it.each([
    ['TransactionExpired', 7309, 400],
    ['KeyNotFound', 7202, 404]
  ])(
    'keeps an Execute unconfirmed when WaaS answers its resend with %s',
    async (name, code, status) => {
      vi.useFakeTimers();
      let executes = 0;
      const fetchMock = stubTransaction(() =>
        ++executes === 1
          ? waasExecuteError('TransactionBroadcastFailed', 7311, 502)
          : waasExecuteError(name, code, status)
      );
      const wallet = await createWalletWithSession(walletAddress);

      const result = sendTransaction(wallet);
      await vi.advanceTimersByTimeAsync(1_000);

      // The first send may still land, so the later answer does not settle the transaction.
      expect(await result).toMatchObject({
        code: 'OMS_TRANSACTION_EXECUTION_UNCONFIRMED',
        txnId: 'txn-1',
        retryable: false,
        upstreamError: { service: 'waas', code: String(code) }
      });
      expect(requestCount(fetchMock, '/Execute')).toBe(2);
      // Only a rejected session credential ends the session.
      expect(wallet.session === undefined).toBe(code === 7202);
    }
  );

  it('does not resend a first Execute that WaaS answered with a 4xx other than 7311', async () => {
    vi.useFakeTimers();
    const fetchMock = stubTransaction(() => waasExecuteError('TransactionExpired', 7309, 400));
    const wallet = await createWalletWithSession(walletAddress);

    const result = sendTransaction(wallet);
    await vi.advanceTimersByTimeAsync(7_000);

    expect(await result).toMatchObject({
      code: 'OMS_TRANSACTION_EXECUTION_UNCONFIRMED',
      txnId: 'txn-1',
      upstreamError: { service: 'waas', code: '7309' }
    });
    expect(requestCount(fetchMock, '/Execute')).toBe(1);
  });

  it.each([
    ['the session that sent it ends', (wallet: WalletClientImpl) => wallet.signOut()],
    [
      'the active wallet changes',
      (wallet: WalletClientImpl) => wallet.useWallet({ walletId: 'other-id' })
    ]
  ])('stops resending an Execute once %s', async (_label, change) => {
    vi.useFakeTimers();
    const fetchMock = stubTransaction(
      () => waasExecuteError('TransactionBroadcastFailed', 7311, 502),
      {
        '/UseWallet': () =>
          jsonResponse({
            wallet: {
              id: 'other-id',
              networkFamily: 'evm',
              keyOrigin: 'enclave',
              address: '0x2222222222222222222222222222222222222222'
            }
          })
      }
    );
    const wallet = await createWalletWithSession(walletAddress);

    const result = sendTransaction(wallet);
    await vi.waitFor(() => expect(requestCount(fetchMock, '/Execute')).toBe(1));
    await change(wallet);
    await vi.advanceTimersByTimeAsync(7_000);

    expect(await result).toMatchObject({
      code: 'OMS_TRANSACTION_EXECUTION_UNCONFIRMED',
      txnId: 'txn-1'
    });
    expect(requestCount(fetchMock, '/Execute')).toBe(1);
  });

  it('keeps an Execute that timed out after it was sent unconfirmed', async () => {
    vi.useFakeTimers();
    stubTransaction(() => undefined);
    const wallet = await createWalletWithSession(walletAddress);

    const result = sendTransaction(wallet);
    // The first send and three resends each time out after 30s, with 7s of backoff between them.
    await vi.advanceTimersByTimeAsync(4 * 30_000 + 7_000);

    expect(await result).toMatchObject({
      code: 'OMS_TRANSACTION_EXECUTION_UNCONFIRMED',
      txnId: 'txn-1',
      retryable: false
    });
  });
});
