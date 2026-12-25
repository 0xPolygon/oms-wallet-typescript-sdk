/**
 * Stored formats that must stay readable. `fixtures/released-0.3.0` holds what the released 0.3.0
 * wrote against the fake WaaS, sealed with `SWAP_ENCRYPTION_KEY`: one wallet with operations of
 * every family, and the wallet state and swap entry at each swap action. `*-journaled` is a swap
 * saved with its `submitting` copy, before Execute was sent.
 */
import {
  createSingleProcessExecutor,
  UpstreamError,
  WalletError
} from '@polygonlabs/oms-server-wallet-sdk';
import { type StoredSwapEntry } from '@polygonlabs/oms-server-wallet-sdk/trails';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { FakeChainTxn } from './helpers.js';

import { sha256 } from '../src/encoding.js';
import { environmentFromSecretKey } from '../src/environment.js';
import { canonicalJson } from '../src/json.js';
import { computeIdentityNamespace, EncryptedStore } from '../src/storage.js';
import { createServerWalletInternal } from '../src/wallet.js';
import {
  FakeWaas,
  MemoryStore,
  sdkHarness,
  SOLANA_RECIPIENT,
  TEST_API_KEYS,
  testOidc,
  TRON_RECIPIENT
} from './helpers.js';
import { SWAP_ENCRYPTION_KEY, swapHarness } from './swap-harness.js';

const released = <T>(name: string): T =>
  JSON.parse(
    readFileSync(new URL(`./fixtures/released-0.3.0/${name}.json`, import.meta.url), 'utf8')
  ) as T;

interface WalletFixture {
  now: number;
  values: Record<string, string>;
  views: Record<string, Record<string, unknown>>;
  chainTxns: Record<string, FakeChainTxn>;
}
interface SwapSnapshot {
  now: number;
  entry: StoredSwapEntry;
  wallet: Record<string, string>;
  intentStatus: 'QUOTED' | 'EXECUTING' | 'FAILED';
  receiptStatus: 'EXECUTING' | 'FAILED';
  deployed: boolean;
  txnStatus: string;
  evmTxns: number;
}
const walletFixture = released<WalletFixture>('wallet');
const swapFixture = released<{ snapshots: Record<string, SwapSnapshot> }>('swaps');

const namespace = computeIdentityNamespace({
  waasOrigin: environmentFromSecretKey(TEST_API_KEYS.apiKey).origin,
  issuer: testOidc.issuer,
  audience: testOidc.audience,
  subject: 'customer-1'
});

/** Decrypt a sealed wallet store into its key/value records. */
async function open(sealed: Record<string, string>) {
  const inner = new MemoryStore();
  inner.values = new Map(Object.entries(sealed));
  const store = new EncryptedStore(inner, SWAP_ENCRYPTION_KEY, namespace);
  return new Map(
    await Promise.all(
      Object.keys(sealed).map(async (key) => [key, (await store.read(key))!] as const)
    )
  );
}

function sealedWallet(store: MemoryStore, remote: FakeWaas) {
  return createServerWalletInternal(
    {
      ...TEST_API_KEYS,
      oidc: { subject: 'customer-1', ...testOidc },
      storage: { adapter: store, encryptionKey: SWAP_ENCRYPTION_KEY },
      executor: createSingleProcessExecutor(),
      approval: 'allow-immediate',
      signing: { authorizeTypedData: () => true }
    },
    { transport: remote, creationRecheckDelaysMs: [0, 0, 0] }
  );
}

const to = '0x52908400098527886e0f7030069857d2e4169ee7';
const token = '0x3c499c542cef5e3811e1192ce70d8cc03d5c3359';
const usdt = 'TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf';
const typedData = (chainId: number) => ({
  domain: { name: 'USD Coin', version: '2', chainId, verifyingContract: token },
  types: {
    Permit: [
      { name: 'owner', type: 'address' },
      { name: 'spender', type: 'address' },
      { name: 'value', type: 'uint256' },
      { name: 'nonce', type: 'uint256' }
    ]
  },
  primaryType: 'Permit',
  message: {
    owner: '0x1111111111111111111111111111111111111111',
    spender: '0x2222222222222222222222222222222222222222',
    value: '1000000',
    nonce: '123456789'
  }
});
const solana = { network: 'solana:devnet', to: SOLANA_RECIPIENT, asset: 'native' };
const tron = { network: 'tron:nile', to: TRON_RECIPIENT };
const approve = {
  network: 'tron:nile',
  to: usdt,
  method: 'approve',
  args: [
    { type: 'address', value: TRON_RECIPIENT },
    { type: 'uint256', value: '2500000' }
  ]
};

/** The requests the 0.3.0 fixture was written with, in order: family, method, input. */
const requests = {
  'evm-sign': ['evm', 'signMessage', { chainId: 137, message: 'hello' }],
  'evm-typed': ['evm', 'signTypedData', { chainId: 137, typedData: typedData(137) }],
  'evm-prepare': ['evm', 'prepareTransfer', { chainId: 137, to, asset: 'native', amount: '1000' }],
  'evm-send': ['evm', 'sendTransfer', { chainId: 137, to, asset: token, amount: '2000' }],
  'evm-call': ['evm', 'sendCall', { chainId: 137, to, value: '0', data: '0xABCDEF01' }],
  'evm-refused': ['evm', 'sendTransfer', { chainId: 137, to, asset: 'native', amount: '3000' }],
  'sol-sign': ['solana', 'signMessage', { network: 'solana:devnet', message: 'hello' }],
  'sol-prepare': ['solana', 'prepareTransfer', { ...solana, amount: '1000' }],
  'sol-send': ['solana', 'sendTransfer', { ...solana, amount: '2000' }],
  'trx-sign': ['tron', 'signMessage', { network: 'tron:nile', message: 'hello' }],
  'trx-typed': [
    'tron',
    'signTypedData',
    { network: 'tron:nile', typedData: typedData(3448148188) }
  ],
  'trx-send': [
    'tron',
    'sendTransfer',
    { ...tron, asset: 'native', amount: '1500000', maxQuotedFee: '400000' }
  ],
  'trx-prepare': ['tron', 'prepareTransfer', { ...tron, asset: usdt, amount: '2500000' }],
  'trx-call': ['tron', 'sendCall', approve],
  'trx-data': [
    'tron',
    'prepareCall',
    { network: 'tron:nile', to: usdt, value: '0', data: '0x095EA7B3' }
  ]
} as const;

type Facet = Record<string, (input: unknown) => Promise<Record<string, unknown>>>;
async function run(
  wallet: ReturnType<typeof sealedWallet>,
  id: keyof typeof requests,
  remote: FakeWaas
) {
  const [family, method, input] = requests[id];
  if (id === 'evm-refused') remote.evmExecuteRefusal = 7200;
  remote.chainSponsored = id !== 'trx-send';
  const facet = (wallet as unknown as Record<string, Facet>)[family];
  return facet[method]({ idempotencyKey: id, ...input });
}

/** Replace what differs between runs, keeping every key. */
function stable(raw: string): unknown {
  const volatile = /^(privateJwk|credentialId|nonce|expiresAt|createdAt|reviewId)$/;
  return JSON.parse(raw, (key, value: unknown) => {
    if (volatile.test(key) && typeof value === 'string') return `<${key}>`;
    if (key === 'privateJwk') return '<privateJwk>';
    if (key === 'id' && typeof value === 'string' && /^0x04[0-9a-f]{128}$/i.test(value))
      return '<signer>';
    return value;
  });
}

/** Every stored quote's `reviewId`, next to the one its record and wallet must hash to. */
async function reviewIds(records: Map<string, string>) {
  const { wallets } = JSON.parse(records.get('wallet')!);
  const found: [stored: string, derived: string][] = [];
  for (const [key, value] of records) {
    if (!key.startsWith('operation:')) continue;
    const op = JSON.parse(value);
    if (!op.reviewId) continue;
    const family: 'evm' | 'solana' | 'tron' = op.family ?? 'evm';
    const { id, address } = wallets[family];
    const derived = await sha256(
      canonicalJson({
        v: 1,
        walletId: id,
        walletAddress: family === 'evm' ? address.toLowerCase() : address,
        family,
        kind: op.kind,
        inputHash: op.inputHash,
        txnId: op.quote.txnId,
        sponsored: op.quote.sponsored,
        expiresAt: op.quote.expiresAt,
        ...(family === 'evm'
          ? { chainId: op.chainId }
          : { network: op.network, fee: op.fee ?? null, maxBurn: op.quote.maxBurn })
      })
    );
    found.push([op.reviewId, derived]);
  }
  return found;
}

/** Operation input exactly as `inputHash` serializes it: the key order is part of the format. */
const hashed: Record<keyof typeof requests, string> = {
  'evm-sign': '{"chainId":137,"message":"hello"}',
  'evm-typed':
    '{"chainId":137,"digest":"0xec4c327761ab450632bf6ca56d512040b49d2c37ee7b042880da925e07abd3c1"}',
  'evm-prepare':
    '{"chainId":137,"to":"0x52908400098527886E0F7030069857D2E4169EE7","asset":"native","amount":"1000"}',
  'evm-send':
    '{"chainId":137,"to":"0x52908400098527886E0F7030069857D2E4169EE7","asset":"0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359","amount":"2000"}',
  'evm-call':
    '{"chainId":137,"to":"0x52908400098527886E0F7030069857D2E4169EE7","value":"0","data":"0xabcdef01"}',
  'evm-refused':
    '{"chainId":137,"to":"0x52908400098527886E0F7030069857D2E4169EE7","asset":"native","amount":"3000"}',
  'sol-sign': '{"message":"hello"}',
  'sol-prepare': `{"network":"solana:devnet","to":"${SOLANA_RECIPIENT}","asset":"native","amount":"1000"}`,
  'sol-send': `{"network":"solana:devnet","to":"${SOLANA_RECIPIENT}","asset":"native","amount":"2000"}`,
  'trx-sign': '{"message":"hello"}',
  'trx-typed':
    '{"network":"tron:nile","digest":"0x40716c8f91999fa15f0e5a14c18997ea7990b42d399469f9c79575bfa5234f99"}',
  'trx-send': `{"network":"tron:nile","to":"${TRON_RECIPIENT}","asset":"native","amount":"1500000","maxQuotedFee":"400000"}`,
  'trx-prepare': `{"network":"tron:nile","to":"${TRON_RECIPIENT}","asset":"${usdt}","amount":"2500000"}`,
  'trx-call': `{"network":"tron:nile","to":"${usdt}","method":"approve","args":[{"type":"address","value":"${TRON_RECIPIENT}"},{"type":"uint256","value":"2500000"}]}`,
  'trx-data': `{"network":"tron:nile","to":"${usdt}","value":"0","data":"0x095ea7b3"}`
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(walletFixture.now);
});
afterEach(() => {
  vi.useRealTimers();
});

describe('stored formats', () => {
  it('keeps the identity namespace', () => {
    expect(namespace).toBe(
      '["https://api.dev.polygon-dev.technology","https://issuer.example","oms-server-wallet","customer-1"]'
    );
  });

  it('hashes each operation kind input as 0.3.0 did', async () => {
    const records = await open(walletFixture.values);
    for (const [id, preimage] of Object.entries(hashed))
      expect(JSON.parse(records.get(`operation:${id}`)!).inputHash, id).toBe(
        await sha256(preimage)
      );
  });

  it('writes the same keys and records as 0.3.0', async () => {
    const store = new MemoryStore();
    const remote = new FakeWaas();
    const wallet = sealedWallet(store, remote);
    await wallet.createOrRestore({ families: ['evm', 'solana', 'tron'] });
    for (const id of Object.keys(requests) as (keyof typeof requests)[])
      await run(wallet, id, remote);
    const written = await open(Object.fromEntries(store.values));
    const before = await open(walletFixture.values);
    expect([...written.keys()].sort()).toEqual([...before.keys()].sort());
    for (const [key, value] of written)
      expect(stable(value), key).toEqual(stable(before.get(key)!));
    for (const records of [before, written])
      for (const [stored, derived] of await reviewIds(records)) expect(stored).toBe(derived);
  });

  it('shows exactly the fields 0.3.0 showed for its records', async () => {
    const store = new MemoryStore();
    store.values = new Map(Object.entries(walletFixture.values));
    const wallet = sealedWallet(store, new FakeWaas());
    for (const [id, [family]] of Object.entries(requests)) {
      const facet = (wallet as unknown as Record<string, Facet>)[family];
      expect(await (facet.getOperation as (id: string) => Promise<unknown>)(id), id).toEqual(
        walletFixture.views[id]
      );
    }
  });

  it('reads and continues the operations 0.3.0 wrote', async () => {
    const store = new MemoryStore();
    store.values = new Map(Object.entries(walletFixture.values));
    const state = JSON.parse((await open(walletFixture.values)).get('wallet')!);
    const remote = new FakeWaas();
    remote.wallet = state.wallets.evm;
    remote.others = [state.wallets.solana, state.wallets.tron];
    remote.bound.add(state.credential.credentialId);
    remote.chainTxns = new Map(Object.entries(structuredClone(walletFixture.chainTxns)));
    const wallet = sealedWallet(store, remote);
    for (const id of Object.keys(requests) as (keyof typeof requests)[])
      expect(await run(wallet, id, remote), id).toMatchObject(walletFixture.views[id]);
    expect(remote.calls.filter((call) => /^(Prepare|Sign|Execute)/.test(call.method))).toEqual([]);
    remote.evmExecuteRefusal = undefined;
    for (const id of ['evm-prepare', 'sol-prepare', 'trx-prepare', 'trx-data'] as const) {
      const [family] = requests[id];
      const facet = (wallet as unknown as Record<string, Facet>)[family];
      expect(
        await facet.execute({ idempotencyKey: id, reviewId: walletFixture.views[id].reviewId }),
        id
      ).toMatchObject({ status: 'pending' });
    }
    expect(remote.callsTo('Execute')).toHaveLength(4);
  });
});

/**
 * Load a 0.3.0 snapshot and advance it, answering as the chain and Trails would, until the funding
 * is confirmed (`settling`) or the recovery it was running is (`refunded`).
 */
async function resume(snapshot: SwapSnapshot) {
  vi.setSystemTime(snapshot.now);
  const h = await swapHarness();
  const records = await open(snapshot.wallet);
  h.waas.store.values = records;
  h.store.entries = new Map([[snapshot.entry.id, snapshot.entry]]);
  h.intent.status = snapshot.intentStatus;
  h.receipt.status = snapshot.receiptStatus;
  h.flags.deployed = snapshot.deployed;
  if (snapshot.intentStatus === 'FAILED') h.flags.intentBalance = '1000';
  const { remote } = h.waas;
  remote.txnStatus = snapshot.txnStatus;
  remote.bound.add(JSON.parse(records.get('wallet')!).credential.credentialId);
  Object.assign(remote, { evmTxnCount: snapshot.evmTxns });
  h.restart();
  const sentBefore = remote.callsTo('Execute').length;
  const view = await h.swaps.get(snapshot.entry.id);
  if (view.phase === 'quoted')
    await h.swaps.confirm({ swapId: view.id, reviewId: view.quote.reviewId });
  for (let i = 0; i < 12; i++) {
    const record = await h.record();
    if (record.phase === 'settling' || record.phase === 'refunded') break;
    // Only a transaction WaaS has accepted moves the chain.
    if (remote.txnStatus === 'pending') {
      remote.txnStatus = 'executed';
      if (record.action === 'deploy-owner') h.flags.deployed = true;
      if (record.action === 'observe-recovery') {
        h.flags.recovered = true;
        h.flags.intentBalance = '0';
      }
    }
    await h.tick();
  }
  return { record: await h.record(), sent: remote.callsTo('Execute').length - sentBefore };
}

describe('swaps 0.3.0 saved', () => {
  it.each([
    ['null', 'settling', 1],
    ['prepare-funding', 'settling', 1],
    ['activate', 'settling', 1],
    ['fund', 'settling', 1],
    ['observe', 'settling', 0],
    ['deploy-owner', 'refunded', 2],
    ['sign-recovery', 'refunded', 1],
    ['build-recovery', 'refunded', 1],
    ['submit-recovery', 'refunded', 1],
    ['observe-recovery', 'refunded', 0],
    // Journaled but maybe never sent: nothing is sent again.
    ['fund-journaled', 'funding', 0],
    ['deploy-owner-journaled', 'recovering', 0],
    ['submit-recovery-journaled', 'recovering', 0]
  ])('resumes %s to %s with %i sends', async (name, phase, sends) => {
    const { record, sent } = await resume(swapFixture.snapshots[name]);
    expect({ phase: record.phase, sent }).toEqual({ phase, sent: sends });
  });
});

const transportError = (code: WalletError['code']) => () => new WalletError(code, 'x', 502);
const upstream = (code: number) => () => new UpstreamError(code, 'x');
const failures = {
  'no answer': transportError('UPSTREAM_UNAVAILABLE'),
  'a thrown Error': () => new Error('x'),
  CONFIGURATION: transportError('CONFIGURATION'),
  RESPONSE_TOO_LARGE: transportError('RESPONSE_TOO_LARGE'),
  INVALID_RESPONSE: transportError('INVALID_RESPONSE'),
  '7206 PreconditionFailed': upstream(7206),
  '7316 GuardUnavailable': upstream(7316),
  '7200 InvalidRequest': upstream(7200),
  '7207 Unauthorized': upstream(7207),
  '7306 TransactionFailed': upstream(7306),
  '7309 TransactionExpired': upstream(7309),
  '7310 InvalidFeeOption': upstream(7310)
};

const recipient = '0x2222222222222222222222222222222222222222';
const evmTransfer = { chainId: 137, to: recipient, asset: 'native', amount: '1' };
const preparing = [
  ['PrepareEthereumTransaction', 'evm', 'prepareTransfer', evmTransfer],
  ['SignMessage', 'evm', 'signMessage', { chainId: 137, message: 'hi' }],
  ['PrepareSolanaTransfer', 'solana', 'prepareTransfer', { ...solana, amount: '1' }],
  ['SignMessage', 'solana', 'signMessage', { network: 'solana:devnet', message: 'hi' }],
  ['PrepareTronTransaction', 'tron', 'prepareTransfer', { ...tron, asset: 'native', amount: '1' }],
  ['SignMessage', 'tron', 'signMessage', { network: 'tron:nile', message: 'hi' }]
] as const;
const executing = [
  ['Execute', 'evm', 'sendTransfer', evmTransfer],
  ['Execute', 'solana', 'sendTransfer', { ...solana, amount: '1' }],
  ['Execute', 'tron', 'sendTransfer', { ...tron, asset: 'native', amount: '1' }]
] as const;

/** The record stored after `call` when every `method` request fails with `failure`. */
async function storedAfter(
  [method, family, call, input]: (typeof preparing | typeof executing)[number],
  failure: () => Error
) {
  const h = sdkHarness();
  await h.client.createOrRestore({ families: ['evm', 'solana', 'tron'] });
  const request = h.remote.request.bind(h.remote);
  h.remote.request = async (requested, body, credential) => {
    if (requested === method) throw failure();
    return request(requested, body, credential);
  };
  const facet = (h.client as unknown as Record<string, Facet>)[family];
  await facet[call]({ idempotencyKey: 'failing-operation', ...input }).catch(() => undefined);
  return JSON.parse(h.store.values.get('operation:failing-operation')!);
}

describe('the status a failure stores', () => {
  it.each([
    ['no answer', 'preparing'],
    ['a thrown Error', 'preparing'],
    ['CONFIGURATION', 'preparing'],
    ['RESPONSE_TOO_LARGE', 'preparing'],
    ['INVALID_RESPONSE', 'preparing'],
    ['7206 PreconditionFailed', 'preparing'],
    ['7316 GuardUnavailable', 'preparing'],
    ['7200 InvalidRequest', 'failed'],
    ['7207 Unauthorized', 'failed'],
    ['7306 TransactionFailed', 'failed'],
    ['7309 TransactionExpired', 'failed']
  ] as const)('preparing or signing: %s leaves %s', async (name, status) => {
    const failure = failures[name];
    const thrown = failure();
    const error =
      status === 'failed' ? (thrown as WalletError).code : (undefined as string | undefined);
    for (const path of preparing) {
      const record = await storedAfter(path, failure);
      expect(
        { status: record.status, error: record.error, quote: record.quote },
        path.join()
      ).toEqual({ status, error, quote: undefined });
    }
  });

  const uncertain = { status: 'unknown', error: 'SUBMISSION_UNCERTAIN' };
  const refused = { status: 'failed', error: 'EXECUTE_REFUSED', preClaimRefused: true };
  it.each([
    ['no answer', uncertain],
    ['a thrown Error', uncertain],
    ['CONFIGURATION', uncertain],
    ['RESPONSE_TOO_LARGE', uncertain],
    ['INVALID_RESPONSE', uncertain],
    ['7206 PreconditionFailed', refused],
    ['7316 GuardUnavailable', refused],
    ['7200 InvalidRequest', refused],
    ['7207 Unauthorized', refused],
    ['7306 TransactionFailed', uncertain],
    ['7309 TransactionExpired', uncertain],
    ['7310 InvalidFeeOption', { ...refused, error: 'FEE_ABOVE_QUOTE' }]
  ] as const)('executing: %s leaves %o', async (name, outcome) => {
    for (const path of executing) {
      const record = await storedAfter(path, failures[name]);
      expect(
        {
          status: record.status,
          error: record.error,
          preClaimRefused: record.preClaimRefused,
          submitted: record.submitted
        },
        path.join()
      ).toEqual({ preClaimRefused: undefined, ...outcome, submitted: true });
    }
  });

  it.each([
    ['evm', 'SPONSORSHIP_REQUIRED', evmTransfer],
    ['tron', 'FEE_LIMIT_EXCEEDED', { ...tron, asset: 'native', amount: '1', maxQuotedFee: '1' }]
  ] as const)(
    'keeps the quote of a %s operation that fails with %s',
    async (family, code, input) => {
      const h = sdkHarness();
      h.remote.sponsored = false;
      h.remote.chainSponsored = false;
      const facet = (h.client as unknown as Record<string, Facet>)[family];
      await expect(
        facet.prepareTransfer({ idempotencyKey: 'failing-operation', ...input })
      ).rejects.toMatchObject({ code });
      const record = JSON.parse(h.store.values.get('operation:failing-operation')!);
      expect(record).toMatchObject({ status: 'failed', error: code });
      expect(record.quote).toBeDefined();
    }
  );
});
