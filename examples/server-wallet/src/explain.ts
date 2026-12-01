import type { DemoEvent, Family, Mode } from '../shared';

/** What WaaS did, as a sentence about this user. */
export function waasSentence(method: string, name: string, chain?: string) {
  const wallet = chain ? `${name}'s ${chain} wallet` : `${name}'s wallet`;
  switch (method) {
    case 'CommitVerifier':
      return 'WaaS started sign-in';
    case 'CompleteAuth':
      return `WaaS signed ${name} in with the ID token`;
    case 'CreateWallet':
      return `WaaS created ${wallet}`;
    case 'UseWallet':
      return `WaaS reconnected ${wallet}`;
    case 'ListWallets':
      return `WaaS listed ${name}'s wallets`;
    case 'Execute':
      return 'WaaS received the send request';
    case 'TransactionStatus':
      return "WaaS checked the transaction's status";
    case 'SignMessage':
      return 'WaaS signed the message';
    case 'IsValidMessageSignature':
      return 'WaaS verified the signature';
    case 'RevokeCredential':
      return `WaaS ended ${name}'s session`;
    default:
      return method.startsWith('Prepare') ? 'WaaS quoted the transaction' : `WaaS: ${method}`;
  }
}

/** What a set of stored keys holds, in words: "the operation and alice's wallet state". */
export function storedThings(keys: readonly string[], name: string) {
  const things = new Set<string>();
  for (const key of keys)
    things.add(
      key === 'wallet'
        ? `${name}'s wallet state`
        : key.startsWith('operation:')
          ? 'the operation'
          : /[Ii]ndex/.test(key)
            ? 'a lookup index'
            : key
    );
  const order = (thing: string) =>
    thing === 'the operation' ? 0 : thing.endsWith('wallet state') ? 1 : 2;
  const list = [...things].sort((a, b) => order(a) - order(b));
  return list.length > 1 ? `${list.slice(0, -1).join(', ')} and ${list.at(-1)}` : list[0]!;
}

export function size(bytes: number) {
  return bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KB`;
}

/** What an operation status means, in a few words. */
export const STATUS: Record<string, string> = {
  preparing: 'Preparing the quote',
  quoted: 'Quoted, awaiting execute',
  submitting: 'Sending transaction',
  pending: 'Sent, waiting for on-chain confirmation',
  executed: 'Executed by WaaS',
  signed: 'Signed and verified by WaaS',
  failed: 'Failed',
  cancelled: 'Cancelled: nothing was sent',
  expired: 'Quote expired',
  unknown: 'Outcome uncertain: keep polling it; never retry under a new key'
};

export const TERMS = {
  idToken:
    'A short-lived JWT your server signs and sends to WaaS to sign the user in. WaaS verifies it against your OIDC issuer’s public keys; later calls are signed with the session credential.',
  waas: 'Wallet-as-a-Service: the signing service running inside an AWS Nitro enclave. It holds wallet keys and signs transactions for your server.',
  enclave:
    'An AWS Nitro enclave is an isolated, hardware-backed compute environment with no shell or external access. It cryptographically proves what code is running.',
  attestation:
    'A hardware-signed proof from AWS Nitro attached to every WaaS reply. Before using a reply, the SDK verifies the enclave measurement (PCR0), signature, freshness, and that it matches this exact request.',
  queue:
    'In durable mode, each user has a one-at-a-time call queue (your ExclusiveExecutor). This demo’s single-process pool serializes calls within one process; across servers it needs a distributed lock.',
  sponsored:
    'Your project pays the network gas fee, so the user’s wallet can send transactions with a zero balance.',
  twoPhase:
    'Quote first, then approve and send in a second call. Prevents sending a transaction whose fee or terms were not reviewed.',
  idempotencyKey:
    'A unique key you choose for each operation. Retrying with the same key returns the existing operation instead of sending a duplicate transaction. In-memory, only while the same handle lives.',
  reviewId:
    'A token bound to a specific quote’s exact terms. Passing it to execute() guarantees nothing changed between quoting and sending.',
  txnId:
    'The receipt ID WaaS assigns when a transaction is quoted. Saving it in your own database lets you check the outcome later, even after a server restart.',
  onPrepared:
    'A callback that runs after WaaS quotes a transaction and before it is sent, giving your app a chance to save the txnId first.',
  provenUnsent:
    'The SDK has proof this transaction was never broadcast (for example, cancelled, refused before sending, or expired before sending). describeOperation says whether to resume it or start a new one.',
  indexer:
    'The read-only service that returns token balances. Unlike WaaS, its replies are not attested, so use balances for display only.',
  aes: 'Authenticated encryption performed inside the SDK using your encryption key before anything is written. Stored values are ciphertext; record keys (such as operation:<idempotencyKey>) are stored in plain text.',
  describeOperation:
    'An SDK helper that inspects an operation’s state and returns the safe next step (such as await-review, poll-original, reconcile-original or done).'
} as const;

export type TermId = keyof typeof TERMS;

export const LANES = [
  { id: 'app', label: 'Server', hint: 'Your backend: runs the SDK and mints ID tokens.' },
  {
    id: 'lock',
    label: 'Queue',
    hint: 'Per-user call queue (ExclusiveExecutor): runs one call at a time per user within this process (durable mode only).'
  },
  {
    id: 'store',
    label: 'Your DB',
    hint: 'Your database: stores AES-256-GCM ciphertext from the SDK under plain record keys (durable mode only).'
  },
  {
    id: 'waas',
    label: 'WaaS',
    hint: 'The signer in an AWS Nitro enclave: holds the keys and proves every reply with an attestation.'
  },
  {
    id: 'indexer',
    label: 'Indexer',
    hint: 'The balance service: replies are not attested, so use balances for display only.'
  }
] as const satisfies readonly { id: DemoEvent['lane']; label: string; hint: string }[];

export const SETUP_CODE = `import {
  createServerWalletService,
  createSingleProcessExecutorPool
} from '@polygonlabs/oms-server-wallet-sdk';

const oidc = {
  issuer,
  audience,
  getIdToken: (subject) => mintIdToken(subject)
};

// Durable: encrypted records in your database,
// one call at a time per user.
const durable = createServerWalletService({
  apiKey,
  apiSecret,
  oidc,
  approval: 'allow-immediate', // adds sendCall / sendTransfer
  storage: { adapter: yourStore, encryptionKey },
  executor: createSingleProcessExecutorPool()
});

// In-memory: no database, no lock.
// Your app keeps the txnIds it needs.
const memory = createServerWalletService({
  apiKey,
  apiSecret,
  oidc,
  approval: 'allow-immediate',
  storage: 'memory'
});

const wallet = durable.forSubject(userId);`;

const FACET: Record<Family, string> = { evm: 'evm', solana: 'solana', tron: 'tron' };

function familyOf(action: string): Family {
  return /Solana/.test(action) ? 'solana' : /Tron/.test(action) ? 'tron' : 'evm';
}

/** The SDK call to quote or send on each chain, as shown on buttons and in code. */
export function sdkCall(family: Family, step: 'prepare' | 'send') {
  const name = family === 'evm' ? 'Call' : 'Transfer';
  return step === 'prepare' ? `prepare${name}()` : `send${name}({ onPrepared })`;
}

function input(family: Family) {
  if (family === 'evm') return `idempotencyKey, chainId: 80002, to, value: '0', data: '0x'`;
  if (family === 'solana')
    return `idempotencyKey, network: 'solana:devnet', to, asset: 'native', amount`;
  return `idempotencyKey, network: 'tron:nile', to, asset: 'native', amount,\n  maxQuotedFee: '2000000'`;
}

const SNIPPETS: [RegExp, (family: Family, mode?: Mode) => string][] = [
  [
    /^(Create|Sign back in)/,
    (_, mode) =>
      mode === 'memory'
        ? `const wallet = memory.forSubject(userId);
await wallet.create({ families: ['evm', 'solana', 'tron'] });  // first time
await wallet.restore({ families: ['evm', 'solana', 'tron'] }); // later: never creates`
        : `const wallet = durable.forSubject(userId);
await wallet.createOrRestore({ families: ['evm', 'solana', 'tron'] });`
  ],
  [
    /^Quote/,
    (
      family
    ) => `const op = await wallet.${FACET[family]}.${sdkCall(family, 'prepare').replace('()', '')}({
  ${input(family)}
});
// op.status === 'quoted': show op.reviewId and op.quote to your approver`
  ],
  [
    /^Approve/,
    (family) => `await wallet.${FACET[family]}.execute({ idempotencyKey, reviewId });
const result = await wallet.${FACET[family]}.waitForOperation(idempotencyKey, { timeoutMs: 60_000 });`
  ],
  [
    /^Send/,
    (family) => `await wallet.${FACET[family]}.${family === 'evm' ? 'sendCall' : 'sendTransfer'}({
  ${input(family)},
  // Runs before the transaction is sent: save the receipt first.
  onPrepared: (op) => db.saveTxn(op.quote.txnId, op.quote.expiresAt)
});`
  ],
  [
    /^Retry/,
    () => `// The same call with the same idempotencyKey and input.
await wallet[family].prepareTransfer({ idempotencyKey, ...sameInput }); // or prepareCall / send*
// Durable: returns the stored operation. In-memory: only while the handle lives.`
  ],
  [
    /^Check receipt/,
    () => `const { txnId, expiresAt } = await db.loadTxn(paymentId);
const result = await wallet[family].waitForTransaction({ txnId, expiresAt }, { timeoutMs: 120_000 });
// result.outcome: 'executed' | 'failed' | 'reconciliation-required' | …`
  ],
  [/^Rotate/, () => `await wallet.rotateCredential();`],
  [/^Simulate restart/, () => `await memory.evict(userId); // ends the session, forgets records`],
  [/^Disable/, () => `await wallet.disable(); // signing and sending refuse with WALLET_DISABLED`],
  [/^Enable/, () => `await wallet.enable();`],
  [
    /^Cancel/,
    (family) => `await wallet.${FACET[family]}.cancel({ idempotencyKey }); // provenUnsent: true`
  ],
  [
    /^Sign .* message/,
    (family) =>
      family === 'evm'
        ? `const op = await wallet.evm.signMessage({ idempotencyKey, chainId: 80002, message });
// op.signature, verified by WaaS`
        : `const op = await wallet.${FACET[family]}.signMessage({ idempotencyKey, message });
// op.signature, verified by WaaS`
  ],
  [
    /^Read balances/,
    () => `// The service's indexer reads any address: no wallet session needed.
await wallets.indexer.getEvmBalances(evmAddress, { chainIds: [80002] });
await wallets.indexer.getSolanaBalances(solanaAddress, { networks: ['solana:devnet'] });
await wallets.indexer.getTronBalances(tronAddress, { networks: ['tron:nile'] });
// Not attested: for display only`
  ]
];

export const codeFor = (action: string, mode?: Mode) =>
  SNIPPETS.find(([pattern]) => pattern.test(action))?.[1](familyOf(action), mode);
