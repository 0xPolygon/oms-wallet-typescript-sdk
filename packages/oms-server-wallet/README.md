# @polygonlabs/oms-server-wallet-sdk

Create and operate non-custodial OMS Wallet wallets for your users from a backend, on EVM chains,
Solana and Tron: sign messages, send sponsored transfers and contract calls, and run Trails swaps.
Your backend vouches for each user with an ID token it mints; keys stay in the wallet service.

[API](API.md) · [Swaps API](TRAILS-API.md) · [Integration guide](docs/NODE-INTEGRATION.md)

## Install

```sh
npm install @polygonlabs/oms-server-wallet-sdk
```

- Node.js 22 or later, or Cloudflare Workers with `nodejs_compat`. ES modules only.
- A project **secret API key** (`sk_sdbx_…` or `sk_live_…`) and its secret. Keep both on the server.
- Your OIDC issuer and audience registered with OMS. The
  [integration guide](docs/NODE-INTEGRATION.md#2-publish-your-oidc-discovery--jwks-endpoints) shows
  how to publish an issuer and mint ES256 ID tokens.
- Gas sponsorship configured for your project on the networks you send on.
- The SDK is pre-1.0: minor releases can contain breaking changes. See [MIGRATION.md](MIGRATION.md).

## Quickstart

Create a user's wallet, sign a message and send a sponsored zero-value call on Polygon Amoy. In-memory
storage needs no database:

```ts
import { createServerWallet } from '@polygonlabs/oms-server-wallet-sdk';

declare function issueIdToken(subject: string): Promise<{ token: string; expiresAt: number }>;

const wallet = createServerWallet({
  apiKey: process.env.OMS_API_KEY!,
  apiSecret: process.env.OMS_API_SECRET!,
  oidc: {
    issuer: process.env.OIDC_ISSUER!,
    audience: process.env.OIDC_AUDIENCE!,
    subject: 'customer:12345',
    // Mint a new token on every call: a token works for one sign-in. `expiresAt` is Unix seconds.
    getIdToken: () => issueIdToken('customer:12345')
  },
  storage: 'memory'
});

await wallet.create({ families: ['evm'] }); // at signup; use restore() afterwards

await wallet.evm.signMessage({
  idempotencyKey: crypto.randomUUID(),
  chainId: 80002,
  message: 'Hello OMS'
});

const id = crypto.randomUUID(); // persist it and reuse it on retries
const prepared = await wallet.evm.prepareCall({
  idempotencyKey: id,
  chainId: 80002,
  to: '0x000000000000000000000000000000000000dEaD',
  data: '0x'
});

// After your policy has approved the quoted terms:
if (prepared.status === 'quoted' && prepared.reviewId) {
  await wallet.evm.execute({ idempotencyKey: id, reviewId: prepared.reviewId });
}
const { outcome } = await wallet.evm.waitForOperation(id, { timeoutMs: 30_000 });
console.log(outcome); // only 'executed' means the transaction went through

await wallet.close();
```

## Choose a mode

| | Durable (`storage: { adapter, encryptionKey }` or `{ encryptedStore }`) | In-memory (`storage: 'memory'`) |
| --- | --- | --- |
| For | Backends that want the SDK to keep operation records, idempotency and reconciliation across restarts | Stateless backends and workers that keep their own records |
| You provide | A `StateStore` with an encryption key (or your own encrypting store), and a lock per user (`executor`) | OIDC only; each handle signs in and keeps its credential in memory |
| Parallelism | One call at a time per user, across every process | One call at a time per handle |
| Records and `idempotencyKey` | Survive restarts | Last as long as the handle; recover by `txnId` |
| Kill switch | `disable()` / `enable()` | `close()` per handle; stop minting ID tokens for the user |

Use one mode per user. Both have the same wallet API. `createServerWallet` serves one user;
`createServerWalletService` serves many, with a handle per user from `forSubject(subject)`.

## What you can do

| Task | Start with | Guide |
|---|---|---|
| Serve many users | `createServerWalletService` | [Multi-tenant backends](docs/NODE-INTEGRATION.md#multi-tenant-backends) |
| Persist state across restarts | `storage: { adapter, encryptionKey }` | [Durable storage](docs/NODE-INTEGRATION.md#3-wire-durable-storage-with-createserverwalletservice), [concurrency](docs/NODE-INTEGRATION.md#storage-and-concurrency) |
| Keep your own records instead | `storage: 'memory'` | [In-memory storage](docs/NODE-INTEGRATION.md#in-memory-storage) |
| Transfer native coins and tokens | `prepareTransfer`, `execute` | [Payout lifecycle](docs/NODE-INTEGRATION.md#payout-lifecycle-operations-attempts-and-approval) |
| Call contracts | `prepareCall` | [EVM](docs/NODE-INTEGRATION.md#evm-contract-calls), [Solana and Tron](docs/NODE-INTEGRATION.md#solana-and-tron) |
| Sign typed data (opt-in) | `signing`, `signTypedData` | [Typed-data signing](docs/NODE-INTEGRATION.md#typed-data-signing) |
| Follow settlement and recover | `waitForOperation`, `describeOperation` | [Observation and settlement](docs/NODE-INTEGRATION.md#observation-and-settlement) |
| Read balances | `wallet.indexer` | [Indexer balances](docs/NODE-INTEGRATION.md#indexer-balances) |
| Swap across chains | `swaps: trails(...)` from `/trails` | [Swaps and recovery](docs/SWAPS-INTEGRATION.md) |

By default approval is two-phase: `prepare*` returns a `reviewId`, and `execute` takes it. One-shot
`sendTransfer` and `sendCall` exist only with `approval: 'allow-immediate'`, for backends that
authorize before calling. `reviewId` binds the reviewed terms; it does not authorize the caller, and
neither does `forSubject`: authenticate the caller first.

## Errors

Every error the SDK raises is a `WalletError` with a stable `code`, a safe `message` and an
HTTP-style `status`. Errors thrown by your own hooks pass through unchanged. Branch on `code`; the
[error table](docs/ERRORS.md) says what each one means and what to do. The three to handle first:

- **Unknown outcome** (`SUBMISSION_UNCERTAIN`, `RECONCILIATION_REQUIRED`, usually on the operation):
  keep refreshing the same operation. Never send a replacement; it could pay twice.
- **Session ended** (`CREDENTIAL_CHANGED` at `execute`): nothing was sent; prepare again. The SDK
  otherwise signs in again itself.
- **Wrong key or project** (`CONFIGURATION`): check the secret key, its secret and that the wallet's
  stored state belongs to the same project.

## Security

- The secret key and the OIDC signing key are server-only. Whoever can mint an ID token for a subject
  controls that subject's wallet: keep the signing key in a KMS or HSM.
- Every wallet service response is verified against AWS Nitro enclave attestation, with no switch to
  skip it. Balance indexer reads are not attested.
- With `{ adapter, encryptionKey }` the SDK encrypts durable state with AES-256-GCM. With
  `{ encryptedStore }`, your store must provide authenticated encryption and isolation.
- Never build call targets, arguments or typed data from untrusted input without validating them.
- Details: [attestation](docs/NODE-INTEGRATION.md#attestation-and-trust-policy),
  [custody](docs/NODE-INTEGRATION.md#custody-protect-the-oidc-signing-key). To report a
  vulnerability, see [SECURITY.md](https://github.com/0xPolygon/oms-wallet-typescript-sdk/blob/master/SECURITY.md).

## Links

- [Integration guide](docs/NODE-INTEGRATION.md)
- [API reference](API.md) and [swaps API reference](TRAILS-API.md)
- [Server wallet example](https://github.com/0xPolygon/oms-wallet-typescript-sdk/tree/master/examples/server-wallet)
- [Migration guide](MIGRATION.md)

## Contributing

See [CONTRIBUTING.md](https://github.com/0xPolygon/oms-wallet-typescript-sdk/blob/master/CONTRIBUTING.md).

## License

Apache-2.0. See [LICENSE-APACHE-2.0](LICENSE-APACHE-2.0) and [NOTICE](NOTICE) for verifier provenance.
