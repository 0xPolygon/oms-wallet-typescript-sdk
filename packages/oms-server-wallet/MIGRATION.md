# Migration Guide

This document records breaking changes and the steps to migrate between published versions of
`@polygonlabs/oms-server-wallet-sdk`.

## 0.3.0 to 0.4.0

0.4.0 targets WaaS v1.3.0. Stored state from 0.3.0 is read as is.

- **Requires WaaS v1.3.0.** The SDK trusts only the v1.3.0 enclave measurements (PCR0) for Production and Staging, and
  every WaaS response must carry a `Sequence/2` attestation, which earlier releases do not emit. Against an older
  release every call fails with `ATTESTATION_FAILED`. Upgrade once v1.3.0 runs in the environment you use.
- **Execute is resent before an operation is uncertain.** After `TransactionBroadcastFailed` (7311) or no verified
  answer, Execute is sent again with the same `txnId`, up to three times, before the operation is recorded as
  `SUBMISSION_UNCERTAIN`. A refusal after an earlier send no longer counts as proof that nothing was sent.
- **Guard refusals.** On wallets co-signed by a WaaS guard, `GuardRejected` (7315) and `GuardUnavailable` (7316) on
  Execute record `EXECUTE_REFUSED`.
- **`PreconditionFailed` on `CreateWallet`** (7206) re-checks the wallet list instead of counting as proof that
  nothing was created, because WaaS may already have stored the wallet.
- **`swaps.tick` limit.** A `limit` outside 1–10 is refused with `INVALID_PAGE` instead of being clamped.

## 0.2.0 to 0.3.0

0.3.0 is a breaking release. The classes from 0.2.0 are replaced by two factories, the SDK authenticates with a project
secret key instead of the publishable key, and EVM methods move to `wallet.evm` with input objects.

```sh
npm install @polygonlabs/oms-server-wallet-sdk@0.3.0
```

### Before you upgrade

- **Use Node.js 22 or later.** 0.2.0 required Node.js 24.
- **Finish open operations on 0.2.0.** 0.3.0 does not read 0.2.0 stored state: an existing record fails with
  `STORAGE_INTEGRITY`. Settle or abandon every prepared or pending transfer and swap first, then start 0.3.0 with empty
  storage (a new namespace or a cleared store). The wallet itself is not lost. On first use, 0.3.0 signs in with the
  same issuer, audience and subject and binds the wallet that already exists on WaaS.
- **Create a project secret key** in your OMS project dashboard. Keep its key ID and secret on your backend.

### Construction

0.2.0:

```ts
const wallet = new ServerWallet({
  subject,
  issuer,
  audience,
  tokenProvider: issueIdToken,
  transport: new WaasTransport(publishableKey, approvedPcr0s, omsFetch),
  store: new EncryptedStore(persistence, encryptionKeyBase64, namespace),
  executor: new SerialExecutor(),
  sessionLifetimeSeconds
});
const snapshot = await wallet.createOrRestore();
```

0.3.0:

```ts
import { createServerWallet, createSingleProcessExecutor } from '@polygonlabs/oms-server-wallet-sdk';

const wallet = createServerWallet({
  apiKey: process.env.OMS_API_KEY!, // secret key ID, sk_…
  apiSecret: process.env.OMS_API_SECRET!,
  oidc: {
    issuer,
    audience,
    subject,
    getIdToken: issueIdToken, // must mint a fresh ID token on every call
    sessionLifetimeSeconds // optional
  },
  storage: { adapter: persistence, encryptionKey: encryptionKeyBase64 },
  executor: createSingleProcessExecutor()
});
const snapshot = await wallet.createOrRestore({ families: ['evm'] });
```

What changed:

- `publishableKey`, `WaasTransport`, trusted PCR0s and the `Origin` header workaround are gone. Pass `apiKey` and
  `apiSecret`; the key selects the API host and enclave measurements.
- `tokenProvider` is now `oidc.getIdToken`, and `subject`, `issuer`, `audience` and `sessionLifetimeSeconds` move under
  `oidc`. ID tokens can be signed with ES256 or RS256.
- `store: new EncryptedStore(...)` is now `storage: { adapter, encryptionKey }`. The adapter keeps the same
  `read(key)` / `write(key, value)` interface. The SDK computes the namespace itself, so you no longer build one.
- `new SerialExecutor()` is now `createSingleProcessExecutor()`. A custom `ExclusiveExecutor` (`run(task)`) still works
  unchanged.
- `snapshot.wallet` is now `snapshot.wallets.evm`.

#### Many users

Instead of one `ServerWallet` per user, create one service and get a wallet per subject:

```ts
import { createServerWalletService, createSingleProcessExecutorPool } from '@polygonlabs/oms-server-wallet-sdk';

const service = createServerWalletService({
  apiKey,
  apiSecret,
  oidc: { issuer, audience, getIdToken: (subject) => issueIdToken(subject) },
  storage: { adapter: namespacedStore, encryptionKey }, // read(namespace, key) / write(namespace, key, value)
  executor: createSingleProcessExecutorPool()
});
const wallet = service.forSubject(userId);
```

### Transfers

0.2.0:

```ts
const prepared = await wallet.prepareTransfer(operationId, { chainId: 137, to, asset: 'native', amount });
if (prepared.status === 'quoted') await wallet.executeTransfer(operationId);
const status = await wallet.getOperation(operationId);
```

0.3.0:

```ts
const prepared = await wallet.evm.prepareTransfer({ idempotencyKey: operationId, chainId: 137, to, asset: 'native', amount });
if (prepared.status === 'quoted') {
  await wallet.evm.execute({ idempotencyKey: operationId, reviewId: prepared.reviewId });
}
const outcome = await wallet.evm.waitForOperation(operationId, { timeoutMs: 120_000 });
```

- The operation ID moves into the input as `idempotencyKey` (8–100 characters: letters, digits, `_`, `-`).
- `execute` needs the `reviewId` of the quote you reviewed, so only that quote can be sent.
- `getOperation` now reads the local record only. Use `refreshOperation` to poll WaaS once, or `waitForOperation`
  until it settles. Only the `'executed'` outcome means the transaction went through.

### Renamed and removed

| 0.2.0 | 0.3.0 |
| --- | --- |
| `createOrRestore()` | `createOrRestore({ families })` (defaults to `['evm']`) |
| `inspect()` | `inspect()`; the address is at `snapshot.wallets.evm` |
| `rotate()` | `rotateCredential()` |
| `setDisabled(true)` / `setDisabled(false)` | `disable()` / `enable()` |
| `executeTransfer(id)`, `executeOperation(id)` | `evm.execute({ idempotencyKey, reviewId })` |
| `signMessage(id, chainId, message)` | `evm.signMessage({ idempotencyKey, chainId, message })` |
| `signTypedData(id, chainId, input)` | `evm.signTypedData(...)`, available only with the `signing: { authorizeTypedData }` option |
| `listOperations(legacyIds?)` | `evm.listOperations({ status, limit, cursor })` |
| `prepareDeployment(...)`, `prepareRecoveryTransaction(...)` | Removed |
| `new IndexerClient(key).getBalances(address)` | `wallet.indexer.getEvmBalances({ chainIds })` for the wallet, or `service.indexer.getEvmBalances(address, { chainIds })` for any address |
| `CHAINS` | `EVM_NETWORKS` |
| `Transfer`, `Operation`, `Balance`, `Balances` | `EvmTransferInput`, `EvmOperation`, `EvmBalance`, `EvmBalances` |
| `environmentFromKey`, `sha256`, `WaasTransport`, `RpcTransport`, `EncryptedStore`, `SerialExecutor` | Removed |

`parseAmount`, `WalletError`, `UpstreamError`, `StateStore` and `ExclusiveExecutor` keep their names. Error codes are a
closed `WalletErrorCode` union; see [`docs/ERRORS.md`](./docs/ERRORS.md).

### Swaps (`/trails`)

`WalletSwaps`, `TrailsClient`, `EvmChainReader` and the quote and recovery helpers are removed. Enable swaps on the
wallet instead:

```ts
import { trails } from '@polygonlabs/oms-server-wallet-sdk/trails';

const wallet = createServerWallet({
  // ...options above
  swaps: trails({ apiKey: trailsApiKey, chains, assets, storage: { scope: 'wallet', adapter, encryptionKey } })
});
```

| 0.2.0 `WalletSwaps` | 0.3.0 `wallet.swaps` |
| --- | --- |
| `quoteSwap(id, input)` | `quote({ idempotencyKey, ...input })` |
| `confirmSwap(id, quoteRevision)` | `confirm({ swapId, reviewId })` |
| `getSwap(id)` | `get(swapId)` |
| `listSwaps(offset?)` | `list({ limit, cursor })` |
| `reconcileSwap(id)` | `reconcile(swapId)` |
| `tick(limit?)` | `tick({ limit })`, returns `{ nextAt, unreadable }` |
| `prepareRecovery(id, recoveryId, source)` | `prepareRecovery({ swapId, idempotencyKey, source })` |
| `confirmRecovery(id, recoveryId, revision)` | `confirmRecovery({ swapId, recoveryId, reviewId })` |
| `prepareTransfer`, `executeTransfer` | `wallet.evm.prepareTransfer`, `wallet.evm.execute` |

The swap store now holds records the SDK encrypts with `encryptionKey`, and `save(entry, { expectedVersion })` is a
compare-and-set that returns a result instead of `void`. See [`TRAILS-API.md`](./TRAILS-API.md) for the `SwapStore`
interface.
