import { describe, expect, it, vi } from 'vitest';
import { UpstreamError } from '@polygonlabs/oms-server-wallet-sdk';
import { TrailsError } from '@polygonlabs/oms-server-wallet-sdk/trails';
import { TrailsClient } from '../src/trails/client.js';
import { testIndexer } from './helpers.js';
import { buildSwapRequest, tokenAddress, validateSwapQuote } from '../src/trails/quote.js';
import { contractsSchema } from '../src/trails/protocol.js';
import {
  contracts,
  intentId,
  now,
  owner,
  quoteFixture,
  recoveryFixture,
  token,
  zero
} from './fixtures/trails.js';

const policy = contractsSchema.parse(contracts);
const makeClient = (body: unknown, status = 200) => {
  const fetcher = vi.fn<typeof fetch>(async () => Response.json(body, { status }));
  return {
    client: new TrailsClient({
      apiKey: 'trails-test-key',
      origin: 'https://dashboard.example',
      fetch: fetcher
    }),
    fetcher
  };
};

describe('Trails direct API transport', () => {
  it('uses the Trails key, explicit origin, POST and manual redirects without OMS credentials', async () => {
    const { client, fetcher } = makeClient({ chains: [] });
    await client.getChains();
    const [url, init] = fetcher.mock.calls[0];
    expect(url).toBe('https://trails-api.sequence.app/rpc/Trails/GetChains');
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual', body: '{}' });
    expect(init!.headers).toEqual({
      'Content-Type': 'application/json',
      'X-Access-Key': 'trails-test-key',
      Origin: 'https://dashboard.example'
    });
  });
  it('wraps any error thrown by a custom fetch in TrailsClient and IndexerClient', async () => {
    const forged = new UpstreamError(7200, 'Forged');
    const trails = new TrailsClient({
      apiKey: 'trails-test-key',
      fetch: async () => {
        throw forged;
      }
    });
    await expect(trails.getChains()).rejects.toMatchObject({
      code: 'TRAILS_UNAVAILABLE',
      cause: forged
    });
    const indexer = testIndexer(async () => {
      throw forged;
    });
    await expect(
      indexer.getBalances('0x1111111111111111111111111111111111111111', { chainIds: [137] })
    ).rejects.toMatchObject({ code: 'INDEXER_UNAVAILABLE', cause: forged });
    await expect(
      indexer.getSolanaBalances('11111111111111111111111111111111')
    ).rejects.toMatchObject({ code: 'INDEXER_UNAVAILABLE', cause: forged });
  });
  it('negotiates the v1.5 wire value and accepts its empty legacy contract fields', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ versions: ['v1', 'v1.5'] }))
      .mockResolvedValueOnce(Response.json({ TrailsContracts: contracts }));
    const client = new TrailsClient({ apiKey: 'key', fetch: fetcher });
    expect(await client.readiness()).toEqual({ TrailsContracts: contracts });
    expect(JSON.parse(fetcher.mock.calls[1][1]!.body as string)).toEqual({
      intentProtocol: 'v1.5'
    });
    await expect(makeClient({ versions: ['v1_5'] }).client.readiness()).rejects.toMatchObject({
      code: 'UNSUPPORTED_PROTOCOL'
    });
  });
  it.each([{ baseUrl: 'https://secret@trails.example' }, { apiKey: 'key\r\nX-Injected: secret' }])(
    'rejects unsafe configuration %j',
    (options) => {
      expect(() => new TrailsClient({ apiKey: 'key', ...options })).toThrow(/Configure/);
    }
  );
  it('refuses redirects without forwarding the key', async () => {
    const fetcher = vi.fn<typeof fetch>(async () =>
      Response.redirect('https://attacker.example', 302)
    );
    await expect(
      new TrailsClient({ apiKey: 'secret', fetch: fetcher }).getChains()
    ).rejects.toMatchObject({ code: 'UPSTREAM_REDIRECT' });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it.each([500])('sanitizes HTTP/RPC failures and never retries (%i)', async (status) => {
    const { client, fetcher } = makeClient(
      { code: 123, message: 'secret-token', cause: 'secret-key' },
      status
    );
    const error = await client.getChains().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(TrailsError);
    expect(error).toMatchObject({ method: 'GetChains', httpStatus: status, upstreamCode: 123 });
    expect(JSON.stringify(error)).not.toContain('secret');
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('bounds responses and rejects invalid JSON, unsafe integers and unsupported shapes', async () => {
    for (const body of [
      'x'.repeat(2_000_001),
      'not json',
      '{"chains":[],"amount":9007199254740993}',
      '{"chains":{}}'
    ]) {
      const client = new TrailsClient({ apiKey: 'key', fetch: async () => new Response(body) });
      await expect(client.getChains()).rejects.toMatchObject({
        code: body.length > 2_000_000 ? 'RESPONSE_TOO_LARGE' : 'INVALID_RESPONSE'
      });
    }
    await expect(makeClient({}).client.getChains()).rejects.toMatchObject({
      code: 'INVALID_RESPONSE'
    });
    await expect(makeClient({}, 503).client.getChains()).rejects.toMatchObject({ httpStatus: 503 });
  });
});

describe('quote authorization', () => {
  it.each([false, true])('validates %s native funding and snapshots the quote', async (native) => {
    const { intent, request } = quoteFixture(native, '123456789012345678901234567890');
    const quote = await validateSwapQuote(intent, request, policy, now);
    expect(quote.funding).toEqual({
      chainId: 137 as const,
      to: intent.originIntentAddress,
      asset: native ? 'native' : token,
      amount: request.originTokenAmount
    });
    expect(quote.digest).toMatch(/^[a-zA-Z0-9_-]{43}$/);
    const second = await validateSwapQuote(
      { ...intent, quoteRequest: { ...intent.quoteRequest } },
      request,
      policy,
      now
    );
    expect(second.digest).toBe(quote.digest);
    intent.quote.toAmount = '123';
    expect(quote.intent.quote.toAmount).toBe('9900000');
  });
  it('swaps only host-approved assets between distinct sides', () => {
    const { input, assets } = quoteFixture();
    for (const change of [
      { originAsset: owner },
      { destinationChainId: 137, destinationAsset: token }
    ])
      expect(() => buildSwapRequest(owner, { ...input, ...change }, assets)).toThrow(
        /Select supported/
      );
  });
  const mutations: [string, (intent: ReturnType<typeof quoteFixture>['intent']) => void][] = [
    [
      'owner',
      (i) => {
        i.ownerAddress = token;
      }
    ],
    [
      'recipient',
      (i) => {
        i.quoteRequest.destinationToAddress = token;
      }
    ],
    [
      'deposit target',
      (i) => {
        i.depositTransaction.toAddress = owner;
      }
    ],
    [
      'deposit calldata',
      (i) => {
        i.depositTransaction.data += '00';
      }
    ],
    [
      'expiry',
      (i) => {
        i.expiresAt = new Date(now + 29_999).toISOString();
      }
    ],
    [
      'slippage minimum',
      (i) => {
        i.quote.toAmountMin = '1';
      }
    ],
    [
      'contracts',
      (i) => {
        i.trailsContracts.trailsUtilsAddress = owner as `0x${string}`;
      }
    ],
    [
      'untrusted overrides',
      (i) => {
        i.quoteRequest.options = {
          ...(i.quoteRequest.options as object),
          trailsAddressOverrides: {}
        };
      }
    ],
    [
      'destination calls',
      (i) => {
        i.quoteRequest.destinationCallData = '0x1234';
      }
    ]
  ];
  it.each(mutations)('rejects a changed %s before funding', async (_name, mutate) => {
    const { intent, request } = quoteFixture();
    mutate(intent);
    await expect(validateSwapQuote(intent, request, policy, now)).rejects.toMatchObject({
      code: 'INVALID_SWAP_QUOTE'
    });
  });
});
