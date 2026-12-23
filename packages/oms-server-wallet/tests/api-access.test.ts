import { describe, expect, it, vi } from 'vitest';

import { SecretKeyAccess } from '../src/apiAccess.js';
import { environmentFromSecretKey } from '../src/environment.js';
import { IndexerClient } from '../src/indexer.js';
import { generateCredential } from '../src/protocol.js';
import { WaasTransport } from '../src/transport.js';
import { StaticAccess, sdkHarness } from './helpers.js';

const SECRET_KEY = 'sk_dev_sdbx_01m8rs0r5cefrsgjxavbv4ypsr';
const API_SECRET = 'api-secret-value';
const environment = environmentFromSecretKey(SECRET_KEY);

function tokenResponse(overrides: Record<string, unknown> = {}) {
  return Response.json({
    accessToken: `token-${crypto.randomUUID()}`,
    tokenType: 'bearer',
    expiresIn: 300,
    expiresAt: new Date(Date.now() + 300_000).toISOString(),
    projectId: 'prj_01kqa06hyyetj',
    projectMode: 'sandbox',
    ...overrides
  });
}

function access(fetcher: typeof fetch, now?: () => number) {
  return new SecretKeyAccess(SECRET_KEY, API_SECRET, environment, fetcher, now);
}

describe('secret key exchange', () => {
  it('exchanges the key once for concurrent callers and posts it to the routed auth endpoint', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => tokenResponse());
    const source = access(fetcher);
    const [a, b] = await Promise.all([source.authorize(), source.authorize()]);
    expect(a).toEqual(b);
    expect(a.projectId).toBe('prj_01kqa06hyyetj');
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0];
    expect(url).toBe('https://sandbox-api.dev.polygon-dev.technology/v0.13/auth/token');
    expect(init?.redirect).toBe('manual');
    expect(JSON.parse(String(init?.body))).toEqual({ apiKey: SECRET_KEY, apiSecret: API_SECRET });
  });

  it('reuses a token until a quarter of its lifetime is left, timed on the local clock', async () => {
    let now = 1_000_000;
    // The server's expiresAt is ignored; only expiresIn counts, from when the exchange was sent.
    const fetcher = vi.fn<typeof fetch>(async () =>
      tokenResponse({ expiresAt: '2000-01-01T00:00:00Z' })
    );
    const source = access(fetcher, () => now);
    const first = await source.authorize();
    now += 224_000;
    expect(await source.authorize()).toEqual(first);
    now += 1_000;
    expect(await source.authorize()).not.toEqual(first);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('exchanges again after the gateway refuses the current token', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => tokenResponse());
    const source = access(fetcher);
    const first = await source.authorize();
    source.reject('another-token');
    expect(await source.authorize()).toEqual(first);
    source.reject(first.token);
    expect(await source.authorize()).not.toEqual(first);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('serves the current token through an outage while 30 seconds of it are left', async () => {
    let now = 1_000_000;
    let down = false;
    const fetcher = vi.fn<typeof fetch>(async () => {
      if (down) throw new TypeError('fetch failed');
      return tokenResponse();
    });
    const source = access(fetcher, () => now);
    const first = await source.authorize();
    down = true;
    now += 240_000;
    expect(await source.authorize()).toEqual(first);
    now += 31_000;
    await expect(source.authorize()).rejects.toMatchObject({ code: 'UPSTREAM_UNAVAILABLE' });
  });

  it('maps refusals, outages and unusable tokens, with no secret in the message', async () => {
    const cases: [() => Response | Promise<Response>, string][] = [
      [() => Response.json({ error: 'Unauthorized' }, { status: 401 }), 'CONFIGURATION'],
      [
        () => new Response(null, { status: 302, headers: { Location: 'https://evil.example' } }),
        'UPSTREAM_REDIRECT'
      ],
      [() => tokenResponse({ projectId: 'prj_x", scope="evil' }), 'CONFIGURATION'],
      [() => tokenResponse({ projectId: '' }), 'CONFIGURATION'],
      [() => tokenResponse({ projectId: undefined }), 'CONFIGURATION'],
      [() => tokenResponse({ accessToken: 'a b\r\nX-Injected: 1' }), 'UPSTREAM_UNAVAILABLE'],
      [() => tokenResponse({ projectMode: 'live' }), 'CONFIGURATION']
    ];
    for (const [answer, code] of cases) {
      const error = await access(async () => answer())
        .authorize()
        .catch((caught: unknown) => caught);
      expect(error, code).toMatchObject({ code });
      expect(String((error as Error).message)).not.toContain(API_SECRET);
    }
  });

  it('calls fetch detached, as Workers native fetch requires', async () => {
    function workersFetch(this: unknown, ...args: Parameters<typeof fetch>): Promise<Response> {
      if (this !== undefined) throw new TypeError('Illegal invocation');
      return String(args[0]).endsWith('/auth/token')
        ? Promise.resolve(tokenResponse())
        : Promise.resolve(Response.json({ nativeBalances: [], balances: [] }));
    }
    const source = access(workersFetch as typeof fetch);
    await expect(source.authorize()).resolves.toMatchObject({ projectId: 'prj_01kqa06hyyetj' });
    const indexer = new IndexerClient(source, environment, workersFetch as typeof fetch);
    await expect(
      indexer.getBalances('0x1111111111111111111111111111111111111111', { chainIds: [137] })
    ).resolves.toMatchObject({ items: [] });
  });
});

describe('bearer requests', () => {
  it('drops a token the gateway refuses and reports it as a transport failure', async () => {
    const source = new StaticAccess();
    const transport = new WaasTransport(
      source,
      environment,
      { allowDebugEnclave: true },
      async () => Response.json({ error: 'Unauthorized' }, { status: 401 })
    );
    const credential = await generateCredential();
    credential.nonce = '1';
    await expect(transport.request('ListWallets', {}, credential)).rejects.toMatchObject({
      code: 'UPSTREAM_UNAVAILABLE'
    });
    expect(source.rejected).toEqual(['test-token']);
  });

  it('never follows a redirect from the wallet service', async () => {
    const fetcher = vi.fn<typeof fetch>(
      async () =>
        new Response(null, { status: 307, headers: { Location: 'https://other.example' } })
    );
    const transport = new WaasTransport(
      new StaticAccess(),
      environment,
      { allowDebugEnclave: true },
      fetcher
    );
    const credential = await generateCredential();
    credential.nonce = '1';
    await expect(transport.request('ListWallets', {}, credential)).rejects.toMatchObject({
      code: 'UPSTREAM_REDIRECT'
    });
    expect(fetcher).toHaveBeenCalledOnce();
    expect(fetcher.mock.calls[0][1]?.redirect).toBe('manual');
  });

  it('sends indexer calls with the bearer token and drops a refused one', async () => {
    let headers: Headers | undefined;
    const source = new StaticAccess();
    const indexer = new IndexerClient(source, environment, async (_url, init) => {
      headers = new Headers(init?.headers);
      return new Response('', { status: 401 });
    });
    await expect(
      indexer.getBalances('0x1111111111111111111111111111111111111111')
    ).rejects.toMatchObject({ code: 'INDEXER_UNAVAILABLE' });
    expect(headers?.get('Authorization')).toBe('Bearer test-token');
    expect(headers?.get('Api-Key')).toBeNull();
    expect(source.rejected).toEqual(['test-token']);
  });
});

describe('wallet state and the project', () => {
  it('records the project and refuses a secret key for another one before calling WaaS', async () => {
    const h = sdkHarness();
    await h.client.createOrRestore();
    const stored = JSON.parse((await h.store.read('wallet'))!);
    expect(stored.projectId).toBe('prj_test');
    const calls = h.remote.calls.length;
    h.remote.projectId = 'prj_other';
    await expect(h.client.rotateCredential()).rejects.toMatchObject({ code: 'CONFIGURATION' });
    expect(h.remote.calls).toHaveLength(calls);
  });

  it('does not mark a create as sent when no API token can be had', async () => {
    const h = sdkHarness();
    await h.client.createOrRestore({ families: ['evm'] });
    const authorize = h.remote.authorize.bind(h.remote);
    h.remote.authorize = async () => {
      // The token taken right before CreateWallet is the first one after the wallet list read.
      if (h.remote.calls.at(-1)?.method === 'ListWallets') throw new Error('auth/token down');
      return authorize();
    };
    await expect(h.client.createOrRestore({ families: ['evm', 'solana'] })).rejects.toThrow(
      'auth/token down'
    );
    expect(
      h.remote.calls.some(
        (call) => call.method === 'CreateWallet' && call.body.networkFamily === 'solana'
      )
    ).toBe(false);
    expect((await h.client.inspect()).creationUncertain).toBe(false);
  });

  it('leaves a transaction unsent and quoted when no API token can be had', async () => {
    const h = sdkHarness();
    const transfer = {
      idempotencyKey: 'token-outage',
      chainId: 137 as const,
      to: '0x2222222222222222222222222222222222222222',
      asset: 'native' as const,
      amount: '1'
    };
    const quoted = await h.client.evm.prepareTransfer(transfer);
    h.remote.failAuthorize = new Error('auth/token down');
    await expect(
      h.client.evm.execute({ idempotencyKey: 'token-outage', reviewId: quoted.reviewId! })
    ).rejects.toThrow('auth/token down');
    expect(h.remote.calls.some((call) => call.method === 'Execute')).toBe(false);
    expect(await h.client.evm.getOperation('token-outage')).toMatchObject({ status: 'quoted' });
  });
});
