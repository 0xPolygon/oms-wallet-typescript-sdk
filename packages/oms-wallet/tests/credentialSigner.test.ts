import { afterEach, describe, expect, it, vi } from 'vitest';

import { AuthMode, IdentityType, Waas } from '../src/generated/waas.gen';
import { Networks } from '../src/networks';
import { WebCryptoP256CredentialSigner, type CredentialSigner } from '../src/credentialSigner';
import { RemoteAccessClient } from '../src/clients/remoteAccessClient';
import { createSerialFetch, createSignedFetch } from '../src/signedFetch';
import { FakeWaas } from './fixtures/fakeWaas.js';
import {
  MockSigner,
  RotatingSigner,
  createWalletWithSession,
  jsonResponse,
  requestCount,
  testCredential,
  waasErrorResponse,
  quoteResponse
} from './fixtures/helpers.js';

/** A fixture signer whose nonces increase with every request, as real signers' do. */
class IncreasingNonceSigner extends MockSigner {
  private nonce = 0;

  async nextNonce(): Promise<string> {
    this.nonce += 1;
    return this.nonce.toString();
  }
}

/** The nonces of the requests sent to `endpoint`, read from their signature headers. */
function sentNonces(fetchMock: ReturnType<typeof vi.fn>, endpoint: string): number[] {
  return fetchMock.mock.calls
    .filter(([input]) => input.toString().endsWith(endpoint))
    .map(([, init]) => {
      const header = (init?.headers as Record<string, string>)['OMS-Wallet-Signature'];
      return Number(/nonce=(\d+)/.exec(header)?.[1]);
    });
}

const walletAddress = '0x1111111111111111111111111111111111111111';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('wallet request signing', () => {
  it('signs generated WaaS wallet RPC requests with the canonical preimage and signature header', async () => {
    const request = {
      identityType: IdentityType.Email,
      authMode: AuthMode.OTP,
      metadata: { email: 'user@example.com' }
    };
    const body = JSON.stringify(request);
    const signer = new MockSigner();
    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        new Response(
          JSON.stringify({
            verifier: 'verifier-id',
            challenge: 'challenge-id'
          }),
          { status: 200 }
        )
    );
    vi.stubGlobal('fetch', fetchMock);

    const signedFetch = createSignedFetch('publishable-key', signer, 'project-id');
    const client = new Waas('https://wallet.example', signedFetch);
    await client.commitVerifier(request);

    expect(signer.preimages).toEqual([
      'POST /v1/Waas/CommitVerifier\n' + 'nonce: 42\n' + 'scope: project-id\n\n' + body
    ]);

    expect(fetchMock).toHaveBeenCalledWith(
      'https://wallet.example/v1/Waas/CommitVerifier',
      expect.objectContaining({
        method: 'POST',
        body
      })
    );

    const headers = fetchMock.mock.calls[0][1]?.headers as Record<string, string>;
    expect(headers).toMatchObject({
      'Api-Key': 'publishable-key',
      'Content-Type': 'application/json',
      'OMS-Wallet-Signature': `alg="ecdsa-p256-sha256", scope="project-id", cred="0x04${'11'.repeat(64)}", nonce=42, sig="0x${'22'.repeat(64)}"`
    });
  });
});

describe('wallet request ordering', () => {
  /**
   * Answers like WaaS: a request whose nonce is not above the last one accepted is rejected with
   * 7206, the others after `delayMs`. Counts how many requests are in flight at once.
   */
  function stubWaasNonceRule(delayMs = 5) {
    let lastNonce = -1;
    let inFlight = 0;
    const stats = { maxInFlight: 0, rejected: 0 };
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      inFlight += 1;
      stats.maxInFlight = Math.max(stats.maxInFlight, inFlight);
      try {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        const header = (init?.headers as Record<string, string>)['OMS-Wallet-Signature'];
        const nonce = Number(/nonce=(\d+)/.exec(header)?.[1]);
        if (nonce <= lastNonce) {
          stats.rejected += 1;
          return waasErrorResponse('PreconditionFailed');
        }
        lastNonce = nonce;
        return jsonResponse({ signature: '0xsigned', status: 'pending' });
      } finally {
        inFlight -= 1;
      }
    });
    vi.stubGlobal('fetch', fetchMock);
    return { fetchMock, stats };
  }

  it('sends concurrent requests one at a time, so WaaS never rejects their nonces', async () => {
    const { fetchMock, stats } = stubWaasNonceRule();
    const wallet = await createWalletWithSession(walletAddress, undefined, {
      signer: new IncreasingNonceSigner()
    });

    const signatures = await Promise.all(
      Array.from({ length: 10 }, () =>
        wallet.signMessage({ network: Networks.polygon, message: 'hello' })
      )
    );

    expect(signatures).toEqual(Array(10).fill('0xsigned'));
    expect(stats.maxInFlight).toBe(1);
    expect(stats.rejected).toBe(0);
    expect(requestCount(fetchMock, '/SignMessage')).toBe(10);
  });

  it('holds a Web Lock for the credential while a request is in flight, across tabs', async () => {
    const requested: string[] = [];
    let held = 0;
    vi.stubGlobal('navigator', {
      locks: {
        request: async (name: string, _options: object, callback: () => Promise<void>) => {
          requested.push(name);
          held += 1;
          try {
            await callback();
          } finally {
            held -= 1;
          }
        }
      }
    });
    const waas = new FakeWaas();
    waas.install();
    waas.on('GetCredential', () => jsonResponse({ credential: testCredential() }));
    waas.on('SignMessage', () => {
      expect(held).toBe(1);
      return jsonResponse({ signature: '0xsigned' });
    });
    const wallet = await createWalletWithSession(walletAddress);

    await wallet.signMessage({ network: Networks.polygon, message: 'hello' });

    expect(requested[0]).toBe(`oms-wallet-signed-requests:0x04${'11'.repeat(64)}`);
    await vi.waitFor(() => expect(held).toBe(0));
  });

  it.each([
    {
      label: 'wallet clients with separate storage',
      clients: async (signer: IncreasingNonceSigner) => {
        const calls: Array<() => Promise<unknown>> = [];
        // One at a time: each client's restore answers its own expiry read.
        for (let index = 0; index < 2; index += 1) {
          const wallet = await createWalletWithSession(walletAddress, undefined, { signer });
          calls.push(() => wallet.signMessage({ network: Networks.polygon, message: 'hello' }));
        }
        return calls;
      }
    },
    {
      label: 'remote access clients',
      clients: (signer: IncreasingNonceSigner) =>
        [0, 1].map(() => {
          const client = new RemoteAccessClient({
            publishableKey: 'pk_dev_sdbx_project_key1',
            credentialSigner: signer
          });
          return () => client.getTransactionStatus({ txnId: 'txn-1' });
        })
    }
  ])('orders the requests of $label that share one signer', async ({ clients }) => {
    // Clients in one process share a credential's queue, Web Locks or not.
    const { stats } = stubWaasNonceRule();
    const calls = await clients(new IncreasingNonceSigner());

    await Promise.all(Array.from({ length: 6 }, () => calls.map((call) => call())).flat());

    expect(stats.maxInFlight).toBe(1);
    expect(stats.rejected).toBe(0);
  });

  /**
   * A signed-in wallet with one `SignMessage` unanswered and a second one waiting behind it for the
   * same key. `answer` answers the first.
   */
  async function oneWaiting() {
    let answer: ((response: Response) => void) | undefined;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
      if (!input.toString().endsWith('/SignMessage')) return waasErrorResponse('WebrpcBadRoute');
      if (answer) return jsonResponse({ signature: '0xlater' });
      return new Promise<Response>((resolve) => (answer = resolve));
    });
    vi.stubGlobal('fetch', fetchMock);
    const signer = new RotatingSigner();
    const wallet = await createWalletWithSession(walletAddress, undefined, { signer });
    const signMessage = () =>
      wallet
        .signMessage({ network: Networks.polygon, message: 'hello' })
        .catch((error: unknown) => error);

    const first = signMessage();
    await vi.waitFor(() => expect(requestCount(fetchMock, '/SignMessage')).toBe(1));
    const second = signMessage();
    await new Promise((resolve) => setTimeout(resolve, 0));
    return {
      fetchMock,
      signer,
      wallet,
      first,
      second,
      answer: (response: Response) => answer!(response)
    };
  }

  it('sends nothing for a request still waiting when its session ends', async () => {
    const { fetchMock, signer, wallet, first, second, answer } = await oneWaiting();

    await wallet.signOut();
    answer(jsonResponse({ signature: '0xfirst' }));

    expect(await second).toMatchObject({
      name: 'OMSWalletSessionError',
      code: 'OMS_SESSION_MISSING',
      operation: 'wallet.signMessage'
    });
    // The request already sent keeps its answer.
    expect(await first).toBe('0xfirst');
    expect(requestCount(fetchMock, '/SignMessage')).toBe(1);
    expect(signer.preimages).toHaveLength(1);
  });

  it('does not sign a waiting request with a key that replaced the one it waits for', async () => {
    const { fetchMock, signer, first, second, answer } = await oneWaiting();

    // Another tab signed in again: the shared key changed, and this client has not heard yet.
    await signer.clear();
    answer(jsonResponse({ signature: '0xfirst' }));
    await first;

    expect(await second).toMatchObject({ code: 'OMS_SESSION_MISSING' });
    expect(requestCount(fetchMock, '/SignMessage')).toBe(1);
    expect(signer.preimages).toHaveLength(1);
  });

  it('does not resend a rejected request after its session ended', async () => {
    const { fetchMock, signer, wallet, first, second, answer } = await oneWaiting();

    await wallet.signOut();
    answer(waasErrorResponse('PreconditionFailed'));

    expect(await first).toMatchObject({ status: 412, upstreamError: { code: '7206' } });
    await second;
    expect(requestCount(fetchMock, '/SignMessage')).toBe(1);
    expect(signer.preimages).toHaveLength(1);
  });

  it('keeps later requests behind the one in flight when a waiting one gives up', async () => {
    // Without Web Locks the process queue alone orders them.
    vi.stubGlobal('navigator', {});
    const sent: Array<(response: Response) => void> = [];
    const send = createSerialFetch(
      () => new Promise<Response>((resolve) => sent.push(resolve)),
      new MockSigner('0x04' + '55'.repeat(64))
    );
    const url = 'https://wallet.example/v1/Waas/SignMessage';
    // Every request the clients make carries its deadline's signal.
    const request = () => ({ signal: new AbortController().signal });
    const givingUp = new AbortController();

    const first = send(url, request());
    const second = send(url, { signal: givingUp.signal });
    const third = send(url, request());
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    givingUp.abort(new Error('gave up'));
    await expect(second).rejects.toThrow('gave up');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(sent).toHaveLength(1);

    sent[0](new Response());
    await first;
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    sent[1](new Response());
    await third;
  });

  it('does not hold a request signed with a new credential behind one of the old credential', async () => {
    // A new sign-in replaces the signing key, so its requests cannot conflict with the old ones.
    const signer = new IncreasingNonceSigner();
    let answerOld!: (response: Response) => void;
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const header = (init?.headers as Record<string, string>)['OMS-Wallet-Signature'];
      if (header.includes('11'.repeat(64))) {
        return new Promise<Response>((resolve) => (answerOld = resolve));
      }
      return jsonResponse({ signature: '0xnew' });
    });
    vi.stubGlobal('fetch', fetchMock);
    const signedFetch = createSerialFetch(
      createSignedFetch('publishable-key', signer, 'project-id'),
      signer
    );
    const url = 'https://waas.test/rpc/Waas/SignMessage';

    const oldRequest = signedFetch(url, { method: 'POST', body: '{}' });
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    signer.setCredential('0x04' + '22'.repeat(64));
    const newResponse = await signedFetch(url, { method: 'POST', body: '{}' });

    await expect(newResponse.json()).resolves.toEqual({ signature: '0xnew' });
    answerOld(jsonResponse({ signature: '0xold' }));
    await oldRequest;
  });
});

describe('wallet request nonce rejection', () => {
  async function setup() {
    const waas = new FakeWaas();
    const fetchMock = waas.install();
    const wallet = await createWalletWithSession(walletAddress, undefined, {
      signer: new IncreasingNonceSigner()
    });
    return { waas, fetchMock, wallet };
  }

  const send = (wallet: Awaited<ReturnType<typeof setup>>['wallet']) =>
    wallet.sendTransaction({ network: Networks.polygon, to: walletAddress, value: 0n });

  it('resends a request rejected for its nonce with a fresh, higher nonce', async () => {
    const { waas, fetchMock, wallet } = await setup();
    waas.fail('SignMessage', 'PreconditionFailed');
    waas.on('SignMessage', () => jsonResponse({ signature: '0xsigned' }));

    await expect(wallet.signMessage({ network: Networks.polygon, message: 'hello' })).resolves.toBe(
      '0xsigned'
    );

    const [first, second] = sentNonces(fetchMock, '/SignMessage');
    expect(sentNonces(fetchMock, '/SignMessage')).toHaveLength(2);
    expect(second).toBeGreaterThan(first);
  });

  it('surfaces the nonce rejection after two resends', async () => {
    const { waas, wallet } = await setup();
    waas.fail('SignMessage', 'PreconditionFailed', 10);

    await expect(
      wallet.signMessage({ network: Networks.polygon, message: 'hello' })
    ).rejects.toMatchObject({
      name: 'OMSWalletRequestError',
      code: 'OMS_REQUEST_FAILED',
      operation: 'wallet.signMessage',
      status: 412,
      retryable: true,
      upstreamError: { service: 'waas', name: 'PreconditionFailed', code: '7206' }
    });
    expect(waas.requestsOf('SignMessage')).toHaveLength(3);
    expect(wallet.session).toBeDefined();
  });

  it('resends an Execute rejected for its nonce and completes the transaction', async () => {
    const { waas, fetchMock, wallet } = await setup();
    waas.fail('Execute', 'PreconditionFailed');
    waas.on('Execute', () => jsonResponse({ status: 'pending' }));
    waas.on('PrepareEthereumTransaction', () => quoteResponse());
    waas.on('TransactionStatus', () => jsonResponse({ status: 'executed', txnHash: '0xtx' }));

    await expect(send(wallet)).resolves.toMatchObject({
      txnId: 'txn-1',
      status: 'executed',
      txnHash: '0xtx'
    });

    const [first, second] = sentNonces(fetchMock, '/Execute');
    expect(sentNonces(fetchMock, '/Execute')).toHaveLength(2);
    expect(second).toBeGreaterThan(first);
  });

  it.each([
    ['createWallet', 'CreateWallet', (wallet: any) => wallet.createWallet()],
    ['claimWallet', 'ClaimWallet', (wallet: any) => wallet.claimWallet({ walletId: 'wallet-2' })]
  ] as const)(
    'does not resend %s on 7206 and reports the outcome as unconfirmed',
    async (operation, method, run) => {
      const { waas, wallet } = await setup();
      waas.fail(method, 'PreconditionFailed', 10);

      // WaaS stores the wallet before granting access, and the grant can answer 7206.
      await expect(run(wallet)).rejects.toMatchObject({
        name: 'OMSWalletRequestError',
        code: 'OMS_WALLET_OUTCOME_UNCONFIRMED',
        operation: `wallet.${operation}`,
        status: 412,
        retryable: false,
        upstreamError: { service: 'waas', name: 'PreconditionFailed', code: '7206' }
      });
      expect(waas.requestsOf(method)).toHaveLength(1);
    }
  );
});

/**
 * A minimal in-memory `indexedDB` for the WebCrypto signer: one database whose object stores keep
 * records by `id`. Requests succeed in a microtask; a transaction completes in the next macrotask,
 * after the requests chained on it.
 */
function stubIndexedDb(): Map<string, unknown> {
  const records = new Map<string, unknown>();
  const request = <T>(run: () => T) => {
    const req: { result?: T; error?: unknown; onsuccess?: () => void; onerror?: () => void } = {};
    queueMicrotask(() => {
      try {
        req.result = run();
        req.onsuccess?.();
      } catch (error) {
        req.error = error;
        req.onerror?.();
      }
    });
    return req;
  };
  const store = {
    get: (id: string) => request(() => records.get(id)),
    put: (record: { id: string }) => request(() => void records.set(record.id, record)),
    delete: (id: string) => request(() => void records.delete(id))
  };
  const db = {
    objectStoreNames: { contains: () => true },
    createObjectStore: () => store,
    close: () => {},
    transaction: () => {
      const tx: { oncomplete?: () => void; objectStore: () => typeof store } = {
        objectStore: () => store
      };
      setTimeout(() => tx.oncomplete?.(), 0);
      return tx;
    }
  };
  vi.stubGlobal('indexedDB', { open: () => request(() => db) });
  return records;
}

describe('WebCryptoP256CredentialSigner', () => {
  it('loads or creates a key again after another client removed the stored one', async () => {
    const records = stubIndexedDb();
    const signer = new WebCryptoP256CredentialSigner();
    const first = await signer.credentialId();
    expect(first).toMatch(/^0x04/);

    // Another tab signed out and removed the shared key.
    records.clear();
    await expect(signer.nextNonce()).rejects.toThrow('WebCrypto credential signer was cleared');

    const next = await signer.credentialId();
    expect(next).toMatch(/^0x04/);
    expect(next).not.toBe(first);
    await expect(signer.nextNonce()).resolves.toMatch(/^\d+$/);
  });

  it('reports the stored key after another tab replaced it', async () => {
    stubIndexedDb();
    const tab = new WebCryptoP256CredentialSigner();
    const otherTab = new WebCryptoP256CredentialSigner();
    const oldId = await tab.credentialId();

    // The other tab signs out and in again, which replaces the shared key.
    await otherTab.clear();
    const newId = await otherTab.credentialId();
    expect(newId).not.toBe(oldId);

    await expect(tab.hasCredential()).resolves.toBe(true);
    await expect(tab.credentialId()).resolves.toBe(newId);
    await otherTab.clear();
    await expect(tab.hasCredential()).resolves.toBe(false);
  });

  it('sends no request signed by a key another tab replaced while it was being signed', async () => {
    stubIndexedDb();
    const tab = new WebCryptoP256CredentialSigner();
    const otherTab = new WebCryptoP256CredentialSigner();
    await tab.credentialId();

    // Two concurrent requests read the credential ID; the other tab then replaces the key.
    let idsRead = 0;
    let bothRead!: () => void;
    const bothReadId = new Promise<void>((resolve) => (bothRead = resolve));
    let replaced!: () => void;
    const keyReplaced = new Promise<void>((resolve) => (replaced = resolve));
    const signer: CredentialSigner = {
      signingAlgorithm: tab.signingAlgorithm,
      credentialId: async () => {
        const id = await tab.credentialId();
        idsRead += 1;
        if (idsRead <= 2) {
          if (idsRead === 2) bothRead();
          await keyReplaced;
        }
        return id;
      },
      nextNonce: () => tab.nextNonce(),
      sign: (preimage) => tab.sign(preimage)
    };
    const fetchMock = vi.fn(async () => jsonResponse({}));
    vi.stubGlobal('fetch', fetchMock);
    const signedFetch = createSignedFetch('publishable-key', signer, 'project-id');
    const url = 'https://waas.test/rpc/Waas/SignMessage';

    const requests = Promise.allSettled([
      signedFetch(url, { method: 'POST', body: '{"n":1}' }),
      signedFetch(url, { method: 'POST', body: '{"n":2}' })
    ]);
    await bothReadId;
    await otherTab.clear();
    await otherTab.credentialId();
    replaced();

    for (const result of await requests) {
      expect(result).toMatchObject({
        status: 'rejected',
        reason: new Error('Credential signer key changed while signing the request')
      });
    }
    expect(fetchMock).not.toHaveBeenCalled();
    // A request signed with the replacement key from the start is sent.
    await signedFetch(url, { method: 'POST', body: '{"n":3}' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
