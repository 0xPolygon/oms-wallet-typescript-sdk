import { describe, expect, it } from 'vitest';

import { createSingleProcessExecutor, createSingleProcessExecutorPool } from '../src/index.js';
import { createServerWallet, createServerWalletService } from '../src/wallet.js';
import { MemoryStore, TEST_API_KEYS, testOidc } from './helpers.js';

const encryptionKey = Buffer.alloc(32, 7).toString('base64');
const adapter = new MemoryStore();
const namespaced = { read: async () => null, write: async () => undefined };

type Options = Record<string, unknown>;
const single: Options = {
  ...TEST_API_KEYS,
  attestation: { allowDebugEnclave: true },
  oidc: { subject: 'customer-1', ...testOidc },
  storage: { adapter, encryptionKey },
  executor: createSingleProcessExecutor()
};
const service: Options = {
  ...TEST_API_KEYS,
  attestation: { allowDebugEnclave: true },
  oidc: testOidc,
  storage: { adapter: namespaced, encryptionKey },
  executor: createSingleProcessExecutorPool()
};

const oidc = (change: Options) => (base: Options) => ({
  oidc: { ...(base.oidc as Options), ...change }
});
const set = (change: Options) => () => change;

const notConfigured =
  'Configure storage as "memory", { adapter, encryptionKey }, or { encryptedStore }.';
const both = 'Provide either { adapter, encryptionKey } or { encryptedStore }, not both.';
const key = 'ENCRYPTION_KEY must contain 32 base64-encoded bytes.';
const executor =
  'Configure an ExclusiveExecutor (use createSingleProcessExecutor() for a single process/DO).';
const provider =
  'Configure an ExecutorProvider (use createSingleProcessExecutorPool() for a single process).';

/** Each invalid option, and what the single-wallet and the service factory say about it. */
const invalid: [string, (base: Options) => Options, string, string?][] = [
  ['no apiSecret', set({ apiSecret: ' ' }), 'Configure apiSecret, the secret of the secret key.'],
  [
    'unknown approval',
    set({ approval: 'auto' }),
    'approval must be "two-phase" or "allow-immediate".'
  ],
  [
    'signing without a policy',
    set({ signing: {} }),
    'Configure signing as { authorizeTypedData(request) }, or omit it to disable typed-data signing.'
  ],
  ['no issuer', oidc({ issuer: '' }), 'Configure a valid OIDC issuer.'],
  ['no audience', oidc({ audience: ' ' }), 'Configure a valid OIDC audience.'],
  [
    'a session lifetime out of range',
    oidc({ sessionLifetimeSeconds: 59 }),
    'sessionLifetimeSeconds must be an integer between 60 and 86,400.'
  ],
  [
    'no getIdToken',
    oidc({ getIdToken: undefined }),
    'Configure oidc.getIdToken.',
    'Configure oidc.getIdToken(subject).'
  ],
  ['no executor', set({ executor: undefined }), executor, provider],
  ['no storage', set({ storage: undefined }), notConfigured],
  ['empty storage', set({ storage: {} }), both],
  [
    'both storage shapes',
    set({ storage: { adapter, encryptionKey, encryptedStore: namespaced } }),
    both
  ],
  [
    'an encryptedStore that cannot write',
    set({ storage: { encryptedStore: { read: namespaced.read } } }),
    'encryptedStore must implement read(key) and write(key, value).',
    'encryptedStore must implement read(namespace, key) and write(namespace, key, value).'
  ],
  [
    'an adapter without a key',
    set({ storage: { adapter } }),
    'store.adapter must implement read/write and include a 32-byte base64 encryptionKey.',
    'storage.adapter must implement read/write and include a 32-byte base64 encryptionKey.'
  ],
  ['a short key', set({ storage: { adapter, encryptionKey: 'c2hvcnQ=' } }), key]
];

const refusal = (message: string) =>
  expect.objectContaining({ code: 'CONFIGURATION', status: 503, message });
const wallet = (options: Options) => () => createServerWallet(options as never);
const walletService = (options: Options) => () => createServerWalletService(options as never);

describe('factory options', () => {
  it('accepts the options the refusals below start from', () => {
    expect(wallet(single)).not.toThrow();
    expect(walletService(service)).not.toThrow();
  });

  it.each(invalid)('refuses %s', (_name, change, message, serviceMessage = message) => {
    expect(wallet({ ...single, ...change(single) })).toThrow(refusal(message));
    expect(walletService({ ...service, ...change(service) })).toThrow(refusal(serviceMessage));
  });

  it.each(['store', 'executor'])('refuses %s with memory storage', (option) => {
    const memory = { storage: 'memory', executor: undefined, [option]: {} };
    expect(wallet({ ...single, ...memory })).toThrow(
      refusal(
        `storage: "memory" does not take "${option}": its credential and records live in memory and it queues its own calls. Pass durable storage to use an executor.`
      )
    );
    expect(walletService({ ...service, ...memory })).toThrow(
      refusal(
        `storage: "memory" does not take "${option}": handles keep their credentials and records in memory. Pass durable storage to use an executor.`
      )
    );
  });

  it.each([
    [{ maxHandles: 0 }, 'cache.maxHandles must be a positive integer.'],
    [{ idleTimeoutMs: 1.5 }, 'cache.idleTimeoutMs must be a positive integer.']
  ])('refuses the cache %o', (cache, message) => {
    expect(walletService({ ...service, storage: 'memory', executor: undefined, cache })).toThrow(
      refusal(message)
    );
  });

  it('refuses a cache with durable storage', () => {
    expect(walletService({ ...service, cache: {} })).toThrow(
      refusal('cache is only supported when storage is "memory".')
    );
  });

  it('refuses an ExecutorProvider that returns no executor, when a handle is asked for', () => {
    const made = createServerWalletService({ ...service, executor: () => ({}) } as never) as {
      forSubject(subject: string): unknown;
    };
    expect(() => made.forSubject('customer-1')).toThrow(
      refusal('ExecutorProvider must return an ExclusiveExecutor.')
    );
    expect(() => made.forSubject('')).toThrow(
      expect.objectContaining({ code: 'INVALID_IDENTITY' })
    );
  });
});
