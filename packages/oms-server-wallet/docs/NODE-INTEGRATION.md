# Node.js / TypeScript wallet integration walkthrough

This guide shows how to integrate `@polygonlabs/oms-server-wallet-sdk` into a Node.js 22+ TypeScript backend: configure OpenID Connect (OIDC), create or restore a wallet, sign messages and typed data, and prepare, review, execute, and observe sponsored transfers and contract calls. For cross-chain swaps and recovery, continue with [the backend swaps guide](SWAPS-INTEGRATION.md).

**Your backend supplies a trusted identity; the SDK authenticates a credential for that identity; the wallet service performs wallet signing.** Register your OIDC issuer and audience with OMS once, then supply fresh ES256 ID tokens through `oidc.getIdToken(subject)` whenever authentication or renewal is needed.

## 1. Install and configure

Requires **Node 22+**:

```sh
mkdir oms-node-example
cd oms-node-example
npm init -y
npm pkg set type=module
npm install @polygonlabs/oms-server-wallet-sdk jose@6.2.10
npm install --save-dev typescript@5.9.3 tsx@4.23.15 @types/node@22
mkdir src
```

Generate local secrets once (`setup-secrets.mjs`):

```js
import { randomBytes } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { exportJWK, generateKeyPair } from 'jose';

const { privateKey } = await generateKeyPair('ES256', { extractable: true });
const jwk = await exportJWK(privateKey);
await writeFile(
  '.env',
  [
    `OIDC_PRIVATE_JWK='${JSON.stringify(jwk)}'`,
    `ENCRYPTION_KEY=${randomBytes(32).toString('base64')}`,
    'OIDC_ISSUER=https://wallet-api.example.com',
    'OIDC_AUDIENCE=replace-with-your-registered-audience',
    'OMS_API_KEY=replace-with-your-project-secret-key-id',
    'OMS_API_SECRET=replace-with-the-secret-shown-at-key-creation',
    'DATABASE_PATH=.data/wallets.sqlite',
    ''
  ].join('\n'),
  { flag: 'wx', mode: 0o600 }
);
```

## 2. Publish your OIDC discovery & JWKS endpoints

Create `src/oidc.ts` to publish `/.well-known/openid-configuration` and `/oidc/jwks` (public keys only; never expose private JWK `d` or a public token-minting endpoint) and mint ES256 ID tokens internally via `issueIdToken(subject)`:

```ts
import { randomUUID } from 'node:crypto';
import { SignJWT, calculateJwkThumbprint, importJWK, type JWK } from 'jose';

export function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing configuration: ${name}`);
  return value;
}

export const issuer = required('OIDC_ISSUER').replace(/\/$/, '');
export const audience = required('OIDC_AUDIENCE');

const privateJwk: JWK = JSON.parse(required('OIDC_PRIVATE_JWK'));
const signingKey = await importJWK(privateJwk, 'ES256');
const publicJwk = {
  kty: privateJwk.kty,
  crv: privateJwk.crv,
  x: privateJwk.x,
  y: privateJwk.y
};
const kid = await calculateJwkThumbprint(publicJwk);

export const jwks = { keys: [{ ...publicJwk, kid, use: 'sig', alg: 'ES256' }] };
export const discovery = {
  issuer,
  jwks_uri: `${issuer}/oidc/jwks`,
  id_token_signing_alg_values_supported: ['ES256'],
  subject_types_supported: ['public'],
  claims_supported: ['iss', 'aud', 'sub', 'iat', 'exp', 'jti']
};

export async function issueIdToken(subject: string) {
  const now = Math.floor(Date.now() / 1000);
  const expiresAt = now + 300;
  const token = await new SignJWT({})
    .setProtectedHeader({ alg: 'ES256', kid, typ: 'JWT' })
    .setIssuer(issuer)
    .setAudience(audience)
    .setSubject(subject)
    .setIssuedAt(now)
    .setExpirationTime(expiresAt)
    .setJti(randomUUID())
    .sign(signingKey);
  return { token, expiresAt }; // Unix seconds
}
```

## 3. Wire durable storage with `createServerWalletService`

Create `src/wallets.ts`. For a single-process Node service, implement `NamespacedStateStore` over SQLite (with `PRAGMA synchronous = FULL`) and pass `createSingleProcessExecutorPool()`. For clustered Node backends, replace `executor` with a distributed per-namespace exclusive lock; for Cloudflare Durable Objects (one DO per identity), use `createServerWallet` with `createSingleProcessExecutor()`.

```ts
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  createServerWalletService,
  createSingleProcessExecutorPool,
  type NamespacedStateStore
} from '@polygonlabs/oms-server-wallet-sdk';
import { audience, issuer, issueIdToken, required } from './oidc.js';

const filename = resolve(process.env.DATABASE_PATH ?? '.data/wallets.sqlite');
mkdirSync(dirname(filename), { recursive: true, mode: 0o700 });
const db = new DatabaseSync(filename);
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA synchronous = FULL;
  CREATE TABLE IF NOT EXISTS wallet_state (
    namespace TEXT NOT NULL,
    key TEXT NOT NULL,
    value TEXT NOT NULL,
    PRIMARY KEY (namespace, key)
  );
`);

const storage: NamespacedStateStore = {
  async read(namespace, key) {
    const row = db
      .prepare('SELECT value FROM wallet_state WHERE namespace = ? AND key = ?')
      .get(namespace, key) as { value: string } | undefined;
    return row?.value ?? null;
  },
  async write(namespace, key, value) {
    db.prepare(
      `INSERT INTO wallet_state (namespace, key, value) VALUES (?, ?, ?)
       ON CONFLICT(namespace, key) DO UPDATE SET value = excluded.value`
    ).run(namespace, key, value);
  }
};

export const wallets = createServerWalletService({
  apiKey: required('OMS_API_KEY'),
  apiSecret: required('OMS_API_SECRET'),
  oidc: {
    issuer,
    audience,
    getIdToken: (subject) => issueIdToken(subject)
  },
  storage: {
    adapter: storage,
    encryptionKey: required('ENCRYPTION_KEY')
  },
  executor: createSingleProcessExecutorPool()
  // Staging & production keys use SDK stage-pinned PCR0s automatically.
  // For dev/local keys running a debug enclave, explicitly opt in:
  // attestation: { allowDebugEnclave: true }
});
```

The SDK automatically computes the canonical storage namespace (`[waasOrigin, issuer, audience, subject]`; the stored state records the project and refuses a secret key for another one), encrypts every record with AES-256-GCM bound to that namespace and key, advances monotonic nonces before dispatch, and verifies AWS Nitro attestation on every wallet service response.

### Stateless workers: `storage: 'memory'`

A stateless worker or service that keeps its own records needs no `StateStore`, encryption key, or distributed lock. Pass `storage: 'memory'` (and omit `executor`) to `createServerWallet` or `createServerWalletService`:

```ts
import { randomUUID } from 'node:crypto';
import { createServerWallet } from '@polygonlabs/oms-server-wallet-sdk';

export async function signChallenge(subject: string, message: string) {
  const wallet = createServerWallet({
    apiKey: required('OMS_API_KEY'),
    apiSecret: required('OMS_API_SECRET'),
    oidc: { issuer, audience, subject, getIdToken: () => issueIdToken(subject) },
    storage: 'memory'
  });
  try {
    await wallet.restore({ families: ['evm'] });
    return await wallet.evm.signMessage({
      idempotencyKey: randomUUID(),
      chainId: 137,
      message
    });
  } finally {
    await wallet.close();
  }
}
```

Each handle signs in, so for steady multi-user traffic use `createServerWalletService({ ..., storage: 'memory', cache: { maxHandles, idleTimeoutMs } })` to reuse handles across requests. In-memory handles support the full wallet API (transfers, calls, signing, balances, and swaps); see [In-memory storage](#in-memory-storage) for the full contract.

## 4. Create, sign, prepare, review, execute, and observe

```ts
import {
  describeOperation,
  isWalletError,
  parseAmount
} from '@polygonlabs/oms-server-wallet-sdk';
import { wallets } from './wallets.js';

// Always obtain `subject` from your own authentication/authorization layer.
const wallet = wallets.forSubject('customer:12345');

// 1. Create or restore EVM (and optionally Solana/Tron)
const snapshot = await wallet.createOrRestore({ families: ['evm'] });
console.log('EVM address:', snapshot.wallets.evm?.address);

// 2. Plain-message & EIP-712 signing (verified with the wallet service)
const signed = await wallet.evm.signMessage({
  idempotencyKey: 'demo-message-0001',
  chainId: 137,
  message: 'Hello from our backend'
});
console.log('Signed:', signed.status, signed.verified);

// 3. Prepare a sponsored transfer without submitting
const transferId = 'demo-transfer-0001'; // Persist before calling the SDK
const prepared = await wallet.evm.prepareTransfer({
  idempotencyKey: transferId,
  chainId: 137,
  to: recipient, // a validated address from your own records; never the wallet itself
  asset: 'native',
  amount: parseAmount('0.001', 18)
});

// 4. After operator / policy approval of the reviewed payload, execute bound to `reviewId`
if (prepared.status === 'quoted') {
  await wallet.evm.execute({
    idempotencyKey: transferId,
    reviewId: prepared.reviewId
  });
}

// 5. Observe settlement outside exclusive ownership
const waited = await wallet.evm.waitForOperation(transferId, { timeoutMs: 30_000 });
switch (waited.outcome) {
  case 'executed': // The wallet service executed it; confirm the receipt on-chain before marking it paid
    break;
  case 'failed':
  case 'expired':
  case 'cancelled': // not executed; prepare a replacement only if describeOperation says safe-to-reprepare
    console.log(describeOperation(waited.operation).action);
    break;
  default: // reconciliation-required, timed-out, aborted: keep the original operation open
    if (waited.operation) console.log(waited.outcome, describeOperation(waited.operation).action);
}

// 6. Unattested display balances (never use as proof of funds)
try {
  const balances = await wallet.indexer.getEvmBalances({ chainIds: [137] });
  console.log('Polygon balances:', balances.items);
} catch (error) {
  if (isWalletError(error)) console.error(error.code, error.message);
}
```

## 5. Failure & settlement contract

| Status / Error | Meaning | What to do |
| --- | --- | --- |
| `preparing` | `prepare*` or `send*` did not finish (crash or timeout) | Call the same method again with the same key and input (`resume-original`), or `cancel` it first; never start a new key while it can still be resumed. |
| `quoted` | Prepared and sponsored, not submitted | Review terms, then call `execute({ idempotencyKey, reviewId })` before expiry, or `cancel({ idempotencyKey })` to drop it. |
| `submitting` / `pending` | Claimed or in flight | Call `refreshOperation(id)` or `waitForOperation(id, ...)`. Never issue a replacement transfer. |
| `unknown` (`SUBMISSION_UNCERTAIN`) | Execute's outcome is unknown: no answer, or an error that does not prove nothing was sent | Keep refreshing the same operation ID. |
| `unknown` (`RECONCILIATION_REQUIRED`) | Unconfirmed past the 2-minute post-expiry grace window | Stays open; reconcile the original operation and wallet service `txnId` before authorizing any replacement. |
| `executed` | The wallet service reported execution | Record `txnHash` and verify on-chain receipt/confirmations before treating payment as settled. |
| `expired` (`QUOTE_EXPIRED`, `provenUnsent: true`) | Quote expired locally before submission | Nothing was sent; prepare and review again under a new `idempotencyKey`. |
| `expired` (`QUOTE_EXPIRED`, `operatorResolved: true`) | An operator resolved it with `resolveReconciliation` | Treated as not sent on the operator's word; prepare and review again under a new `idempotencyKey`. |
| `failed` (`EXECUTE_REFUSED`, `FEE_ABOVE_QUOTE` or `CREDENTIAL_CHANGED`, `provenUnsent: true`) | The wallet service refused before claiming, the fee was re-priced above the quote, or the preparing credential was replaced | Nothing was sent; inspect error and prepare under a new `idempotencyKey` if desired. |
| `cancelled` (`OPERATION_CANCELLED`, `provenUnsent: true`) | Cancelled with `cancel` before submission | Nothing was sent; prepare under a new `idempotencyKey` if still wanted. |
| `STALE_REVIEW` | `reviewId` does not match the prepared operation | Re-read and review the current operation before executing. |
| `APPROVAL_REQUIRED` | Immediate `send*` called on an ID prepared for review | Review and call `execute({ idempotencyKey, reviewId })` instead. |

Use `describeOperation(operation)` to map any persisted operation to an explicit next action (`await-review`, `resume-original`, `poll-original`, `reconcile-original`, `safe-to-reprepare`, `investigate`, or `done`).

The reference sections below cover each part in detail. See [API.md](../API.md) for the complete root API reference.

## API keys

The SDK authenticates with a project **secret key**: `apiKey` is the key ID (`sk_live_…` or `sk_sdbx_…`, `sk_<stage>_<mode>_…` outside production) and `apiSecret` is the secret shown once when the key was created. Keep both on the server.

- The key's prefix selects the API host and the enclave measurements, so construction makes no network call.
- On first use the SDK exchanges the key at `POST /v0.13/auth/token` for a short-lived bearer token, shares it across every wallet a factory makes, and renews it before it expires. The token names the project; the SDK signs requests for that project.
- Wallet state records its project the first time it calls the wallet service, and every later wallet service call with a secret key for another project fails with `CONFIGURATION` before it is sent. Local reads and `cancel` do not call the wallet service and are not checked; `disable()` saves the disabled flag before it revokes through the wallet service, so it takes effect even when the project check refuses the revoke. Give each project its own storage.
- Rotating the secret key, or using another key of the same project, keeps every wallet and record.

## Multi-tenant backends

For Node backends operating many identities, configure shared settings once with `createServerWalletService` and obtain a handle for each host-authenticated subject via `forSubject(subject)`:

```ts
import {
  createServerWalletService,
  createSingleProcessExecutorPool,
  type NamespacedStateStore
} from '@polygonlabs/oms-server-wallet-sdk';

declare const storage: NamespacedStateStore;

const wallets = createServerWalletService({
  apiKey: process.env.OMS_API_KEY!,
  apiSecret: process.env.OMS_API_SECRET!,
  oidc: {
    issuer: process.env.OIDC_ISSUER!,
    audience: process.env.OIDC_AUDIENCE!,
    getIdToken: (subject) => issueIdToken(subject)
  },
  storage: {
    adapter: storage,
    encryptionKey: process.env.ENCRYPTION_KEY!
  },
  // Single-process Node only; clustered deployments must supply a distributed ExecutorProvider.
  executor: createSingleProcessExecutorPool()
});

// `forSubject` is a lookup, not authorization: authenticate the caller first.
const wallet = wallets.forSubject(authenticatedUserId);
```

`forSubject` does no I/O, and `createOrRestore` makes no wallet service call once the identity holds a valid credential and the requested wallets (it reads stored state only); it signs in again when the credential is within a minute of expiry (a quarter of the session lifetime for sessions under four minutes). Handles can be cached or created per request. Several handles for the same subject are safe as long as your `ExecutorProvider` serializes by namespace, so they all queue behind one lock: `createSingleProcessExecutorPool` does this within a process, and a distributed provider must lock per namespace too.

## Attestation and trust policy

Every wallet service response is verified against AWS Nitro attestation (root certificate, COSE signature, PCR0 allowlist, freshness, nonce, and request/response body binding). There is no skip-attestation switch.

Every wallet service response must carry a `Sequence/2` attestation, which also binds the request's signature header: the wallet service ties the session to the credential that signed the request, so this proves the enclave answered this SDK's credential.

- **Staging & production keys (`sk_live_*`, `sk_sdbx_*`, `sk_stg_*`)**: default to the SDK's stage-pinned PCR0 measurements. Passing `attestation: { trustedPcr0s }` **replaces** those defaults (empty or malformed lists fail closed). All-zero debug PCR0s are unconditionally rejected.
- **Local & dev keys (`sk_dev_*`, `sk_local_*`)**: require explicit `attestation: { allowDebugEnclave: true }` to accept an all-zero debug enclave measurement, or explicit non-debug `trustedPcr0s`.

## Approval modes and `reviewId`

By default (`approval: 'two-phase'`), one-shot `send*` shortcuts are omitted at **both the TypeScript type and runtime surface** so review-gated integrations cannot accidentally bypass approval.

- `execute({ idempotencyKey, reviewId })` requires the opaque `reviewId` returned by `prepare*`, binding execution to the exact reviewed terms, fee/sponsor policy, quote ID, and expiry. `reviewId` binds terms; it is **not** caller authorization; expose `execute` only to your trusted backend approver.
- Pass `approval: 'allow-immediate'` when your backend enforces authorization before calling one-shot `sendTransfer` / `sendCall`. Even in immediate mode, `submissionMode` is persisted before quoting so a `send*` call can never adopt or execute a quote prepared for manual review (`APPROVAL_REQUIRED`).

## Typed-data signing

`signTypedData` exists on `wallet.evm` and `wallet.tron` (in both modes) only when the factory receives a `signing` policy, at both the type and runtime level. Typed data can authorize anything a contract accepts, such as permits, orders and approvals, so the policy decides each request:

```ts
const wallet = createServerWallet({
  // ...
  signing: {
    // Runs under the wallet's lock, after SDK validation and sign-in, before the wallet service is asked to sign.
    authorizeTypedData: ({ typedData, family, chainId }) =>
      family === 'evm' && chainId === 137 && typedData.primaryType === 'Order'
  }
});
```

The request is a frozen copy of exactly what will be signed: the digest, the subject, the wallet address, the chain, and the typed data reduced to the fields its types declare (undeclared message fields are dropped before signing). Only a literal `true` approves; anything else throws `TYPED_DATA_REFUSED` and records nothing, so the same key can be retried. Both families refuse a domain whose `verifyingContract` is the wallet, and EVM refuses Sequence wallet `Calls`.

## Payout lifecycle: operations, attempts and approval

An operation's ID is the `idempotencyKey` you choose (`getOperation(idempotencyKey)`). Keys are 8–100 letters, digits, `_` or `-`. Retrying the same step with the same key and input is safe: `prepare*` returns the stored operation, and `execute` with the same `reviewId` returns its current state instead of submitting again.

Quotes are short-lived. The wallet service sets these lifetimes:

| Chain | Quote lifetime |
| --- | --- |
| EVM (Polygon, Amoy and other EVM networks) | 15 minutes |
| Tron | 15 minutes |
| Solana | 60 seconds (the blockhash lifetime) |

Model one business payout as a series of **attempts**, each with its own key, for example `payout-123-a1`, `payout-123-a2`:

1. `prepare*` under the current attempt key and store the `reviewId` and `quote.expiresAt` with your payout.
2. Approve, then `execute({ idempotencyKey, reviewId })` before the quote expires.
3. Wait with `waitForOperation`. Only the `'executed'` outcome means the transaction went through.
4. Start a new attempt only when `describeOperation(operation).action` is `'safe-to-reprepare'` (a quote that expired before `execute`, a cancelled operation, or a refusal with `provenUnsent: true`). For `'resume-original'` (`preparing`: a `prepare*` or `send*` that did not finish), call the same method again with the same key and input. For `'poll-original'` or `'reconcile-original'`, keep waiting on or reconciling the same operation. Any other choice could pay twice.

To replace a quoted operation, for example after the business terms changed, `cancel({ idempotencyKey })` it first: it becomes terminal `cancelled` with `provenUnsent: true`, `execute` refuses it from then on (`OPERATION_CANCELLED`), and the next attempt key is safe. Only `preparing` and `quoted` operations can be cancelled.

Approval that can take longer than the quote lifetime should approve the business terms (recipient, asset, amount, limits) rather than a specific quote: after approval, prepare and execute right away, re-approving only if the new terms differ. On Solana this is the only practical pattern.

## Wallet methods

| Surface | Methods |
| --- | --- |
| `wallet` | `inspect()`, `createOrRestore({ families?, wallets? })`, `listWallets()`, `rotateCredential()`, `disable()`, `enable()`; in-memory handles have `restore()`, `create()` and `close()` instead of `createOrRestore`, `disable` and `enable` (handles from an in-memory service have no `close()`: call `evict(subject)` or `close()` on the service) |
| `wallet.evm` | `prepareTransfer`, `prepareCall`, `execute`, `cancel`, `signMessage`, `getOperation`, `refreshOperation`, `waitForOperation`, `resolveReconciliation`, `listOperations`, `getTransactionStatus`, `waitForTransaction` (+ `sendTransfer`, `sendCall` in `allow-immediate` mode; + `signTypedData` with `signing`) |
| `wallet.solana` | `prepareTransfer`, `execute`, `cancel`, `signMessage`, `getOperation`, `refreshOperation`, `waitForOperation`, `resolveReconciliation`, `listOperations`, `getTransactionStatus`, `waitForTransaction` (+ `sendTransfer` in `allow-immediate` mode) |
| `wallet.tron` | `prepareTransfer`, `prepareCall`, `execute`, `cancel`, `signMessage`, `getOperation`, `refreshOperation`, `waitForOperation`, `resolveReconciliation`, `listOperations`, `getTransactionStatus`, `waitForTransaction` (+ `sendTransfer`, `sendCall` in `allow-immediate` mode; + `signTypedData` with `signing`) |
| `wallet.indexer` | Unattested `getEvmBalances({ chainIds?, page? })`, `getSolanaBalances({ networks? })`, `getTronBalances({ networks? })` |
| `wallet.swaps` | Present only when `swaps: trails(...)` is passed: `quote`, `confirm`, `get`, `list`, `reconcile`, `tick`, `prepareRecovery`, `confirmRecovery`, `resolveReconciliation` |

## EVM networks

Every EVM network the client SDK (`@polygonlabs/oms-wallet`) supports is accepted, mainnets and testnets: Ethereum and Sepolia, Polygon and Polygon Amoy (`80002`), Arbitrum, Arbitrum Sepolia and Arbitrum Nova, Optimism and Optimism Sepolia, Base and Base Sepolia, BNB Chain and its testnet, Avalanche and its testnet, and Katana. `SupportedEvmChainId` lists their chain IDs, and `EVM_NETWORKS`, `SOLANA_NETWORKS` and `TRON_NETWORKS` list the supported networks at runtime. Sponsorship is configured per project and network in the wallet service; an unsponsored network quotes with `SPONSORSHIP_REQUIRED`.

EVM `chainId` inputs are typed `SupportedEvmChainId`, so an unsupported chain fails to compile. A literal inside an object you build first widens to `number`; write `chainId: 137 as const`, annotate the object (`const transfer: EvmTransferInput = { … }`), or narrow a configured value with `isSupportedEvmChainId(chainId)`.

## EVM contract calls

Describe a sponsored EVM contract call with a typed ABI (`as const` or viem's `erc20Abi`) or pre-encoded hex `data`:

```ts
import { erc20Abi } from 'viem';

const prepared = await wallet.evm.prepareCall({
  idempotencyKey: crypto.randomUUID(),
  chainId: 137,
  to: '0x3c499c542cef5e3811e1192ce70d8cc03d5c3359', // USDC on Polygon
  abi: erc20Abi,
  functionName: 'transfer',
  args: ['0x2222222222222222222222222222222222222222', 2_500_000n]
});
```

Never build `to`, `data`, `abi`, `functionName`, `args`, or `typedData` from untrusted browser input; validate targets and arguments server-side.

## Solana and Tron

- **Solana** (`solana:mainnet`, `solana:devnet`): Ed25519 account with mandatory fee-payer sponsorship (`SPONSORSHIP_REQUIRED`). Quotes expire in ~1 minute with their blockhash.
- **Tron** (`tron:mainnet`, `tron:nile`): secp256k1 account (`T…`). Sponsored-only by default (delegated energy and bandwidth). Set `maxQuotedFee` in sun to allow paying TRX when the quote is not sponsored.

`maxQuotedFee` bounds the **quoted** fee, not energy burned on chain. The SDK refuses a quote whose TRX fee option is above it (`FEE_LIMIT_EXCEEDED`) and pays that option at `execute`; the wallet service refuses `Execute` if the transaction was re-priced above the quote (`FEE_ABOVE_QUOTE`, nothing sent). The fee actually burned is what the chain charges for the sealed transaction, and the SDK does not verify any energy limit the wallet service sets.

Set `maxBurn` in sun to bound what the sealed transaction can burn, sponsored or not: bandwidth, any account activation and its whole `fee_limit`. The wallet service fits the transaction under the cap and reports the bound it applied; the SDK refuses a quote that reports none or one above the cap (`INVALID_RESPONSE` or `FEE_LIMIT_EXCEEDED`, nothing sent), and the wallet service refuses `Execute` if current prices no longer fit it.

Tron mirrors EVM: `prepareTransfer` moves TRX (`asset: 'native'`, amount in sun) or a TRC-20 token (`asset` is the token contract, amount in its base units), and the SDK builds the token's `transfer(address,uint256)` call:

```ts
const prepared = await wallet.tron.prepareTransfer({
  idempotencyKey: 'payout-123-a1',
  network: 'tron:mainnet',
  to: recipient, // T… address
  asset: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t', // USDT on Tron
  amount: parseAmount('25', 6), // '25000000'
  maxQuotedFee: '20000000' // pay up to 20 TRX when delegated energy does not cover it
});
```

`prepareCall` makes any other contract call, either with a function name and typed arguments (`{ to, method: 'approve', args: [{ type: 'address', value }, { type: 'uint256', value: '1' }] }`, where `method` is the bare name, not a signature) or with calldata (`{ to, data, value? }`).

The wallet service simulates the call while quoting; a call that would revert (for example, an insufficient token balance) is refused with `UPSTREAM_ERROR` (`upstreamCode` 7200).

## Observation and settlement

- `getOperation(id)` is a **local read** (never authenticates or polls the wallet service). Use `refreshOperation(id)` for one remote status poll, or `waitForOperation(id, { timeoutMs, pollIntervalMs?, signal? })` to poll outside exclusive ownership with distinct outcomes: a finished operation reports its terminal status (`'executed' | 'failed' | 'expired' | 'signed' | 'cancelled'`), `'reconciliation-required'` needs an operator, and `'timed-out' | 'aborted'` mean the wait ended first (`'aborted'` is your `AbortSignal`). Only `'executed'` means the transaction went through. The deadline and the signal also bound a wait for the lock or a status read in progress.
- **Pre-submit quote expiry** marks the operation terminal `expired` (`QUOTE_EXPIRED`, `provenUnsent: true`) and never calls the wallet service `Execute`.
- **Ambiguous `Execute` (lost response)** stays **open** (`status: 'unknown'`). If the wallet service still shows no claim (`TransactionExpired`, `TransactionNotFound`, `quoted` or an inconclusive read) two minutes past quote expiry, the operation escalates to `error: 'RECONCILIATION_REQUIRED'` while remaining open (`status: 'unknown'`) and retaining swap debit reservations, because an eventually-consistent negative read is a heuristic, not proof nothing was broadcast. Once an operator verifies out of band that nothing was broadcast, call `resolveReconciliation({ idempotencyKey, txnId, resolution: 'not-broadcast' })` (or `wallet.swaps.resolveReconciliation({ swapId, txnId, resolution: 'not-broadcast' })` for swap funding/recovery), which re-checks the wallet service under lock before releasing reservations and marks the operation `expired` with `operatorResolved: true`. A stale `TransactionExpired` read inside the grace window leaves the operation unchanged, so `waitForOperation` keeps polling.
- `getTransactionStatus(txnId)` reads the current wallet service status of a transaction by the `txnId` from its quote, for reconciling from your own records. It works before any wallet is restored, never changes a stored operation and never creates a wallet. `status: 'unknown'` means the wallet service answered without information (it does under load); read again. Like any status read, a `quoted` or `TransactionExpired` answer is not proof that nothing was broadcast while the wallet service is still catching up after the quote expired.
- `waitForTransaction({ txnId, expiresAt }, { timeoutMs })` waits on a transaction by `txnId` from any handle or process, without the operation record: `executed` or `failed`, or `reconciliation-required` when the wallet service still shows no claim two minutes past the quote's expiry.
- **A transaction can only be executed by the credential that prepared it.** Preparing renews a credential with less than 16 minutes (or half the session lifetime) left, and `execute` never re-signs in; with sessions shorter than about 32 minutes, execute well before the quote expires. If the credential was rotated in between, `execute` fails with `CREDENTIAL_CHANGED` and nothing is sent; prepare again.
- A `prepare*` or `sign*` call that fails without an answer from the wallet service (network error, timeout) or with an error whose `retryable` is `true` leaves the operation `preparing`, or unrecorded if it failed while signing in; call it again with the same key and input.
- `describeOperation(op)` derives a pure next-action recommendation (`await-review`, `resume-original`, `poll-original`, `reconcile-original`, `safe-to-reprepare`, `investigate`, or `done`) strictly from validated evidence, with original IDs. `investigate` is a failure whose outcome needs a look: never treat it as success, and never as safe to pay again.

## Indexer balances

`wallet.indexer` and `service.indexer` read balances. Indexer balances are **not attested by the wallet service enclave**; use them for display and preflight checks only, never as proof of funds. `wallet.indexer.*` snapshots the initialized address under lock, releases the lock before HTTP I/O, never signs in to the wallet service or creates a wallet (it uses the shared API token), and throws `WALLET_NOT_INITIALIZED` (distinct from a zero balance) if that family has not been created or restored yet.

A network listed in `errors` may be missing balances from `items`: treat what is missing as unknown, not zero.

## In-memory storage

Pass `storage: 'memory'` (and omit `executor`) to `createServerWallet` or `createServerWalletService` for the full wallet API with nothing to store: no `StateStore`, encryption key or lock. Each handle signs in with its own credential and keeps it, its wallets and its operation records in memory, so handles in different processes run in parallel; calls on one handle run one at a time.

```ts
import { createServerWallet, parseAmount } from '@polygonlabs/oms-server-wallet-sdk';

const wallet = createServerWallet({
  apiKey,
  apiSecret,
  oidc: { issuer, audience, subject, getIdToken }, // sessionLifetimeSeconds defaults to 3600
  storage: 'memory',
  approval: 'allow-immediate'
});
await wallet.restore({ families: ['evm'] }); // in signup, call create() instead
const paid = await wallet.evm.sendTransfer({
  idempotencyKey: `payout-${payoutId}-a1`,
  chainId: 137,
  to: recipient,
  asset: 'native',
  amount: parseAmount('0.001', 18),
  // Awaited before Execute: save the txnId so a crash can be reconciled.
  onPrepared: (operation) => payouts.saveTxnId(payoutId, operation.quote.txnId, operation.quote.expiresAt)
});
await wallet.close(); // revokes this handle's credential
```

- **Records live as long as the handle.** `idempotencyKey` protects retries on this handle only: a retry that lands on another process or a new handle prepares a new transaction. Your app owns duplicate protection across processes, for example with the `txnId` it saves in `onPrepared`, and recovers with `getTransactionStatus(txnId)` or `waitForTransaction({ txnId, expiresAt })`, which work from any handle.
- **Creating wallets is explicit.** `restore()` binds wallets that exist and throws `WALLET_NOT_INITIALIZED` otherwise; transactions never create one. `create({ families })` also creates the missing ones. Call `create()` only where a user's wallets are first set up, such as signup, and `restore()` everywhere else: the wallet service does not deduplicate wallet creation, so two processes creating one new user's wallets at the same time give that user two wallets per family. Within one process, concurrent `create()` calls for a user run one at a time. If a create response is lost, the SDK looks for the created wallet and, if it cannot find it, throws `CREATION_UNCERTAIN` instead of creating again; two minutes later, when the lost request can no longer complete, a call that still finds no wallet creates it.
- **Duplicate wallets.** If a user ends up with more than one wallet for a family, restore fails with `WALLET_MISMATCH`. List them with `listWallets()`, choose one (for example the one holding funds), and pass it as `restore({ wallets: { evm: address } })` (durable: `createOrRestore({ wallets })`, which remembers the choice).
- **Swaps** work the same way (`swaps: trails(...)`). Their records live in the Trails `storage`, which every process of a user must share; its compare-and-set contract makes concurrent processes safe (see the swaps guide).
- **Parallel sends from one wallet** are limited by the chain, not the SDK: in testing, Solana handled 12 at once, while EVM (relayed) and Tron started failing or refusing beyond about 4. Failures were clean (nothing sent twice); keep same-wallet bursts small on EVM and Tron.
- **`close()`** revokes the credential and makes every later or queued call throw `WALLET_CLOSED`. A crashed process cannot close, so keep `sessionLifetimeSeconds` modest. There is no `disable()`: to stop a user everywhere, stop minting their ID tokens and close their handles.
- **Fresh ID tokens.** Every handle signs in, and the wallet service rejects an ID token that another sign-in already used, so `getIdToken` must mint a new token on each call.

For many users, `createServerWalletService({ ..., storage: 'memory' })` keeps one handle per user in a bounded cache, so a request reuses its credential instead of signing in again:

```ts
const wallets = createServerWalletService({
  apiKey,
  apiSecret,
  oidc: { issuer, audience, getIdToken: (subject) => issueIdToken(subject) },
  storage: 'memory',
  approval: 'allow-immediate',
  cache: { maxHandles: 1000, idleTimeoutMs: 600_000 }
});
const wallet = wallets.forSubject(authenticatedUserId); // a lookup, not authorization
await wallet.restore({ families: ['evm'] }); // free on a warm handle
```

A handle evicted for size or idleness is dropped without revoking its credential, so a request still using it finishes; the credential expires on its own. `wallets.evict(subject)` (for example at sign-out) and `wallets.close()` (at shutdown) revoke cached handles, and `close()` retries any revoke that failed. After `close()`, every handle the service made refuses calls, including dropped ones you kept.

## Storage and concurrency

- With `{ encryptedStore }` instead of `{ adapter, encryptionKey }`, the SDK does not encrypt: your store must provide authenticated encryption, isolation and durability.
- `StateStore.write` / `NamespacedStateStore.write` must complete durable persistence before resolving.
- `ExclusiveExecutor.run` must hold exclusive ownership for the entire async task, including remote I/O. `createSingleProcessExecutor` / `createSingleProcessExecutorPool` are sufficient only within one Node process or a single per-wallet Durable Object. Construct one wallet (and executor) per Durable Object instance: never a fresh `createSingleProcessExecutor()` per HTTP request, and never call back into the wallet from `getIdToken`, store adapters, or custom `fetch` hooks (which would deadlock the executor).
- Once swaps are enabled and confirmed on a wallet, keep `swaps: trails({ ..., enabled: false })` if you later pause new swaps rather than removing `swaps` entirely, so existing reservations stay coordinated.
- The SDK computes the canonical namespace (`JSON.stringify([waasOrigin, issuer, audience, subject])`) from the **wallet service API origin** the secret key routes to (which names the stage and mode), ignoring a trailing slash on the issuer, and binds AES-256-GCM AAD to it. The project is not part of it, so key rotation keeps every record; the stored state records the project instead and refuses another one. Unrecognized or corrupted state fails closed with `STORAGE_INTEGRITY`.
- Restoring a database backup after newer nonces or submissions have been sent requires upstream reconciliation: a backup alone is not a safe rollback.

### Distributed executors

A clustered backend supplies an `ExecutorProvider` backed by a distributed lock, one lock per namespace. One `run` can make several sequential wallet service requests, each with a 20-second timeout (for example, a sign-in and wallet discovery followed by `Execute`), so:

- The SDK requires a single active owner per namespace for the whole task. It has no fencing token or ownership-loss signal, so it cannot stop a task whose lock was lost: once started, a task runs to completion.
- Hold the lock for the whole task and renew it while the task runs (a heartbeat), with a lease of minutes, not seconds, so it cannot expire under a live task.
- Treat a lost lease as an incident: do not let another holder start on that namespace until the previous process is known to have stopped. The store contract has no compare-and-set, so the lock is the only guard against two workers interleaving credential nonces and operation records.
- Never run wallet calls from inside `getIdToken`, a store adapter or a custom `fetch`: the lock is not re-entrant.

## Custody: protect the OIDC signing key

The wallet service trusts ID tokens from your registered issuer. Whoever can mint an ID token for a subject controls that subject's wallet: the OMS API gateway also accepts the project's publishable key, which browser apps embed, on wallet service routes, so the secret key does not protect wallets. Treat the issuer's signing key as the custody key for every wallet:

- Keep it in a KMS or HSM and sign ID tokens there; never ship it in application config or images.
- Mint tokens only inside the backend path that has already authorized the end user, and only for that user's subject.
- Rotate it by publishing the new key in your JWKS under a new `kid` before switching, then retire the old one.
- Mint a fresh token on every `getIdToken` call: the wallet service rejects a token that was already used to sign in.
