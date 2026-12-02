# Changelog

## 0.3.0

### Minor Changes

- [#131](https://github.com/0xPolygon/oms-wallet-typescript-sdk/pull/131) [`4293a58`](https://github.com/0xPolygon/oms-wallet-typescript-sdk/commit/4293a58c55ce328270e9d270a050c8cab0f73b2f) Thanks [@tolgahan-arikan](https://github.com/tolgahan-arikan)! - 0.3.0 replaces the 0.2.0 classes with two factories, adds Solana and Tron wallets and in-memory wallets, and makes every outcome explicit. It is a breaking release: see "Moving from 0.2.0".
  
  ### Moving from 0.2.0
  
  - **Factories instead of classes.** `createServerWallet({ apiKey, apiSecret, oidc, storage, executor })` creates one identity's wallet (for example in a Cloudflare Durable Object), and `createServerWalletService({ ... })` serves many with `forSubject(subject)`. The handle's methods follow its options. Unknown option keys are compile errors, including one level down in `oidc`, `cache`, `attestation` and an object `storage`.
  - **Secret key instead of the publishable key.** `publishableKey` is replaced by `apiKey` (the project secret key ID, `sk_…`) and `apiSecret`. The SDK exchanges them at `POST /v0.13/auth/token` for a short-lived bearer token, renews it before it expires, and sends it on authenticated WaaS requests and indexer requests. The key's prefix selects the API host and enclave measurements; the project comes from the token. Wallet state records the project and refuses a key for another project with `CONFIGURATION`, and rotating the key keeps every wallet and record.
  - **Removed exports:** the `ServerWallet`, `SolanaWallet` and `TronWallet` classes (`ServerWallet` is now the handle type), `WaasTransport`, `RpcTransport`, `EncryptedStore`, `SerialExecutor` (use `createSingleProcessExecutor` / `createSingleProcessExecutorPool`), `IndexerClient` (use `wallet.indexer` or `service.indexer`), `CHAINS` (use `EVM_NETWORKS`), `NETWORK_FAMILIES` (the `NetworkFamily` type remains), `TRON_CHAIN_IDS` (use `TRON_NETWORKS`), `omsFetch`, `environmentFromKey`, `sha256`, and the types `Transfer`, `Call`, `UserOperation`, `Operation`, `ChainOperation`, `ChainOperationStatus`, `Balance`, `Balances`, `TronContractCall` and `TronTransaction` (operations are now `EvmOperation`, `SolanaOperation` and `TronOperation`). From `/trails`: `TrailsClient`, `WalletSwaps`, `EvmChainReader`, the quote and recovery helpers (`buildSwapRequest`, `validateSwapQuote`, `tokenAddress`, `validateRecoveryPayload`, `validateRecoveryTransaction`, `recoveryAuthorization`, `swapView`) and their types; enable swaps with `swaps: trails({ ... })`.
  - **Stored state from 0.2.x is not read.** It fails closed with `STORAGE_INTEGRITY`; start 0.3.0 with empty storage. The SDK encrypts state itself with `storage: { adapter, encryptionKey }`, bound to the identity, or takes your own `{ encryptedStore }`.
  - **Supported runtime:** Node.js 22 or later. Source, issues and releases are in [`0xPolygon/oms-wallet-typescript-sdk`](https://github.com/0xPolygon/oms-wallet-typescript-sdk) under `packages/oms-server-wallet`.
  
  ### Wallets
  
  - **One wallet per family**, `wallet.evm`, `wallet.solana` and `wallet.tron`, with the same core methods on each: `prepareTransfer` (plus `prepareCall` on EVM and Tron), `signMessage` (plus `signTypedData` on EVM and Tron with `signing`), `execute({ idempotencyKey, reviewId })`, `cancel`, `getOperation`, `refreshOperation`, `waitForOperation`, `listOperations` and `getTransactionStatus`. `createOrRestore({ families })` binds or creates the wallets.
    - Solana: SOL, SPL and Token-2022 transfers.
    - Tron: TRX and TRC-20 transfers and contract calls, sent within the wallet's resources unless `maxQuotedFee` allows a quoted TRX fee.
    - EVM: every network the client SDK supports, mainnets and testnets.
  - **Review before sending.** `approval: 'two-phase'` (the default) only prepares and executes by the reviewed `reviewId`. `approval: 'allow-immediate'` adds one-shot `send*`, whose `onPrepared(operation)` runs right before `Execute` so the `txnId` can be saved first. Only the credential that prepared a transaction can execute it, otherwise it fails with `CREDENTIAL_CHANGED` (nothing sent).
  - **Typed-data signing is opt-in** through `signing: { authorizeTypedData(request) }`, which sees exactly what will be signed.
  - **In-memory wallets** with `storage: 'memory'`: the same API without storage, an encryption key or a lock, with credentials and records kept in the handle. `create()` creates wallets and `restore()` binds them. A service keeps handles in a bounded cache (`cache: { maxHandles, idleTimeoutMs }`); `evict(subject)` and `close()` revoke cached handles, and after `close()` every handle the service made refuses calls.
  - **Kill switch:** `disable()` stops every call that signs in or sends to WaaS, including `execute` of an already prepared transaction, even if revoking the credential fails (local reads, `cancel` and balance reads still work); `enable()` resumes. `rotateCredential()` replaces the credential.
  - **Several wallets per family:** WaaS does not deduplicate wallet creation. `listWallets()` lists them all, and `wallets: { evm?, solana?, tron? }` on `createOrRestore` / `restore` selects one; a durable wallet keeps its bound wallet.
  - **Wallet creation never gets stuck:** a call that signs in or needs a family's wallet first looks for a wallet a lost create may have made. A create that WaaS answered with an error, where no wallet then shows up, is retried by a later call. A create that got no answer reports `CREATION_UNCERTAIN` for two minutes, until that request can no longer complete; after that, a call that still finds no wallet creates it.
  - **Short sessions:** `oidc.sessionLifetimeSeconds` (60 to 86,400) is renewed shortly before it ends, not on every call.
  
  ### Outcomes and errors
  
  - `waitForOperation` reports `'executed'`, `'failed'`, `'expired'`, `'signed'`, `'cancelled'`, `'reconciliation-required'`, `'timed-out'` or `'aborted'`. Only `'executed'` means the transaction went through. Operation types narrow by `status`, and `describeOperation` says what to do next.
  - Settlement only moves forward: a refusal before WaaS claimed the transaction is `failed` with `provenUnsent: true`, and an expired quote is `expired`. A submission whose outcome WaaS cannot confirm stays `unknown`, escalating to `RECONCILIATION_REQUIRED` two minutes past quote expiry; it settles when WaaS later shows the outcome, or when an operator calls `resolveReconciliation`.
  - `getTransactionStatus(txnId)` and `waitForTransaction({ txnId, expiresAt })` recover a transaction by the `txnId` saved in `onPrepared`, with no stored record.
  - Errors are a closed `WalletErrorCode` union (`isWalletError`, `isUpstreamError`, `isWalletErrorCode`). An unexpected WaaS, indexer or chain response is `INVALID_RESPONSE` or `CHAIN_READ_FAILED`, and a network failure is `UPSTREAM_UNAVAILABLE` (WaaS), `INDEXER_UNAVAILABLE` (indexer) or `TRAILS_UNAVAILABLE` / `TRAILS_TIMEOUT` (Trails), with the original error as `cause`. `docs/ERRORS.md` lists every code.
  - Attestation accepts the `Sequence/1` and `Sequence/2` formats, with stage-pinned enclave measurements; a debug enclave needs `attestation: { allowDebugEnclave: true }`.
  
  ### Trails swaps (`/trails`)
  
  - `swaps: trails({ apiKey, chains, assets, storage: { scope, adapter, encryptionKey } })` adds `wallet.swaps`: `quote`, `confirm`, `get`, `list`, `tick`, `reconcile`, recovery, and `resolveReconciliation`.
  - Swap records are encrypted and authenticated. `SwapStore.save` is a compare-and-set, so several processes can drive one swap without a shared lock, and the chain a swap holds blocks other debits of the wallet there.
  - `tick()` and `list()` keep working when an entry cannot be read, and report it in `unreadable`; until it is repaired, EVM debits fail closed.
  - `succeeded` and `refunded` swaps carry `outcomeEvidence` (`'provider-reported'` or `'chain-verified'`). A refund counts only if it is for the swap's intent, non-zero, to the wallet.

### Patch Changes

- [#121](https://github.com/0xPolygon/oms-wallet-typescript-sdk/pull/121) [`b91320a`](https://github.com/0xPolygon/oms-wallet-typescript-sdk/commit/b91320a98cda58dc3eb09644ab74c9c0d8c099b0) Thanks [@tolgahan-arikan](https://github.com/tolgahan-arikan)! - Enclave attestation now accepts the `Sequence/2` format alongside `Sequence/1`.
  
  - A `Sequence/2` attestation also binds the request's `OMS-Wallet-Signature` header, so a response proves which credential signed the request the enclave answered. Both SDKs verify it against the header they sent.
  - Unknown attestation formats are rejected.
  - Upgrade before WaaS switches to `Sequence/2`: earlier versions reject those responses (`@polygonlabs/oms-wallet` during wallet import; `@polygonlabs/oms-server-wallet-sdk` on every request).

## 0.2.0

- Add optional `/trails`: direct v1.5 API transport, exact-input quote validation, chain/token discovery, `EvmChainReader` and `WalletSwaps`.
- Persist activation, sponsored funding, settlement, delayed-deposit repair and separately authorized source/destination recovery. Reconcile uncertain submissions using the original transaction IDs; never send a replacement deposit.
- Coordinate ordinary transfers with pending swap/recovery debits. Introduce `listOperations()` and legacy-operation import support.
- Add verified EIP-712 signing and narrow sponsored owner deployment/recovery operations. Validate Sequence v3 payloads, factory/guest deployment envelopes and hashes before authorizing calls.
- Convert the API's recognized non-delegate utility sweep to direct refunds of reviewed intent-owned balances, retaining the original envelope for audit. Record actual/partial recovery amounts.
- Export durable storage/scheduling contracts and sanitized activity views. Keep application, Workers and UI code outside the package.
- Invoke native fetch without rebinding it to SDK clients, preserving compatibility with Cloudflare Workers across Trails, RPC, WaaS and indexer requests.

The existing root wallet API and WaaS v1.1.0 attestation/authentication contract remain in place. All base-unit amounts use decimal strings. Consumers must supply encrypted durable state and per-wallet exclusive coordination. Funded service acceptance is documented separately in the repository; automated fixtures do not establish live sponsorship compatibility.

## 0.1.0

Initial standalone release: backend OIDC authentication, encrypted credentials and nonce persistence, automatic reauthentication, attested WaaS responses, wallet creation/restore, verified message signing, sponsored native/ERC-20 transfers and indexer balances.
