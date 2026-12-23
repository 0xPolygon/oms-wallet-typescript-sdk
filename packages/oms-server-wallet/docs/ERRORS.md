# Error contract

Every error the SDK raises is a `WalletError`, including WaaS refusals, Trails failures and
malformed upstream responses. Branch on `code`, never on `message`.

Errors thrown by code you supply pass through unchanged, so your own error types reach your
handler: `oidc.getIdToken`, store adapters (`StateStore`, `NamespacedStateStore`, `SwapStore`,
`NamespacedSwapStore`), executors (`ExclusiveExecutor`, `ExecutorProvider`) and
`signing.authorizeTypedData`. Two exceptions: whatever a custom `fetch` throws is wrapped as below,
because a WaaS refusal (`UpstreamError`) can only come from a verified WaaS response; and inside a
swap step run by `tick()` or `reconcile()`, an error that is not a `WalletError` is recorded on the
swap as `SWAP_UNAVAILABLE` instead of thrown. When WaaS rejects a credential and signing in again
fails, the original WaaS refusal is thrown rather than the `getIdToken` error.

```ts
import { isUpstreamError, isWalletError } from '@polygonlabs/oms-server-wallet-sdk';
import { TrailsError } from '@polygonlabs/oms-server-wallet-sdk/trails';

try {
  await wallet.evm.execute({ idempotencyKey, reviewId });
} catch (error) {
  if (isUpstreamError(error)) log(error.method, error.upstreamCode); // WaaS refused
  else if (error instanceof TrailsError) log(error.method, error.httpStatus);
  else if (isWalletError(error) && error.code === 'STALE_REVIEW') reReview();
  else throw error;
}
```

| Class | `code` | Extra fields |
| --- | --- | --- |
| `WalletError` | Any `WalletErrorCode` | `message` (safe to show), `status`, `retryable` |
| `UpstreamError` | `UPSTREAM_ERROR` | `upstreamCode` (WaaS error code), `method` (WaaS RPC) |
| `TrailsError` (`/trails`) | `TRAILS_ERROR` | `method`, `httpStatus`, optional `upstreamCode` |

When a request does not complete (network error, timeout, TLS failure or an error thrown by a
custom `fetch`), each client wraps it with its own code and keeps the original as the standard
`cause` property for logging:

| Client | Code |
| --- | --- |
| WaaS, and the secret-key token exchange (`/v0.13/auth/token`) | `UPSTREAM_UNAVAILABLE` |
| Balance indexer | `INDEXER_UNAVAILABLE` |
| Trails API | `TRAILS_UNAVAILABLE`, or `TRAILS_TIMEOUT` |
| Chain RPC (Trails verification) | `CHAIN_READ_FAILED` |

`isWalletErrorCode(value)` tells whether a string is a `WalletErrorCode`, for example to narrow a swap's `error`, which can also hold upstream Trails statuses. `isWalletError` matches all three; `isUpstreamError` matches `UpstreamError` only. `status` is an
HTTP-style hint: 400 for invalid input, 403 for a typed-data policy refusal, 404 for an unknown ID,
409 for a state conflict, 500 for untrusted stored state, 502 for an upstream failure and 503 for
configuration.

`retryable` is `true` when repeating the same call, with the same input and idempotency key, is safe
and can succeed: `UPSTREAM_UNAVAILABLE`, `INDEXER_UNAVAILABLE`, `CHAIN_READ_FAILED`,
`INVALID_RESPONSE`, `RESPONSE_TOO_LARGE`, `NO_CREDENTIAL`, `CREATION_UNCERTAIN` (after two minutes),
and `UPSTREAM_ERROR` with `upstreamCode` 7206 or 7316. Everything else, including Trails failures,
needs the step in [Codes](#codes) first. When WaaS gives a reason for a refusal, the `UpstreamError`
message ends with it.

## Thrown and recorded codes

Most codes are thrown, and some are also recorded on a stored operation's `error` (or a swap's
`error`) so the outcome survives a restart. Some are only recorded: `execute` returns the operation
with `EXECUTE_REFUSED`, `FEE_ABOVE_QUOTE` or `SUBMISSION_UNCERTAIN`, and a swap step that fails
during `tick()` or `reconcile()` records its code on the swap. Settlement codes such as `SUBMISSION_UNCERTAIN` and
`RECONCILIATION_REQUIRED` are usually read from the operation rather than caught. Use
`describeOperation(operation)` for the next safe action.

## Codes

### Configuration

| Code | Meaning | What to do |
| --- | --- | --- |
| `CONFIGURATION` | Invalid factory options: secret key or API secret, OIDC, storage, executor, attestation, swaps, or cross-mode options (`executor` with `storage: 'memory'`, or `cache` with durable storage). Also thrown on first use when the OMS API refuses the secret key, issues a token for the other mode, names no usable project, or names a different project than the wallet's stored state; when `oidc.getIdToken` returns something other than `{ token, expiresAt }`; and when `SwapStore.save` returns something other than `'saved'`, `'conflict'` or `'intent-taken'`. | Fix the configuration; the message names the field. Give each project its own storage. |
| `RPC_CONFIGURATION` | A Trails chain has no valid HTTPS RPC endpoint. | Configure `chains` in `trails(...)`. |
| `UNSUPPORTED_PROTOCOL` | The Trails endpoint does not speak the required protocol version. | Point Trails at a supported endpoint. |

### Invalid input

| Code | Meaning | What to do |
| --- | --- | --- |
| `INVALID_INPUT` | A malformed argument, such as `waitForOperation` `timeoutMs`, a `txnId`, or `resolveReconciliation` input. | Fix the argument. |
| `INVALID_IDEMPOTENCY_KEY` | The key is not 8–100 letters, digits, `_` or `-`, or starts with the reserved `swp_`. | Use a valid key. |
| `INVALID_IDENTITY` | The subject is empty or longer than 128 characters. | Fix the subject. |
| `INVALID_FAMILY` | `families` is not a non-empty list of `evm`, `solana`, `tron`. | Fix `families`. |
| `INVALID_ADDRESS` | An address is not valid for its network, or a recipient is the sending wallet. | Fix the address. |
| `INVALID_AMOUNT` | An amount is not a base-unit integer in range, or exceeds the token's precision. | Pass base units (see `parseAmount`). |
| `INVALID_TRANSFER` | A transfer is missing a chain, recipient, asset or positive amount. | Complete the transfer input. |
| `INVALID_CALL` | A contract call is malformed, targets the wallet itself, or its ABI arguments do not encode. | Fix the call. |
| `INVALID_FEE` | `maxQuotedFee` or `maxBurn` is not a positive amount of sun. | Fix the value. |
| `INVALID_MESSAGE` | A message is empty, larger than 16,384 UTF-8 bytes, or (on Solana and Tron) contains a lone UTF-16 surrogate. | Fix the message. |
| `INVALID_TYPED_DATA` | Typed data is malformed, bound to another chain, a Sequence wallet `Calls` authorization, or names the wallet as `verifyingContract`. | Fix the typed data; the last two are refused by design. |
| `INVALID_PAGE` | Invalid pagination: `listOperations` `status` not `open`/`all` or `limit` outside 1–200, `swaps.list` `limit` outside 1–100, `swaps.tick` `limit` not an integer from 1 to 10, balance `page` outside 0–1000, bad `cursor`. | Fix `status`, `limit`, `page` or `cursor`. |
| `INVALID_JSON` | A value is not bounded JSON with lossless numbers. | Pass plain JSON; use strings for large integers. |
| `UNSUPPORTED_CHAIN` | The EVM chain ID is not one the SDK supports. | Use a `SupportedEvmChainId`. |
| `UNSUPPORTED_NETWORK` | The Solana or Tron network name is not supported. | Use `solana:mainnet`/`solana:devnet` or `tron:mainnet`/`tron:nile`. |
| `INVALID_SWAP` | Swap input uses unsupported assets, the same side twice, a non-positive amount or disallowed slippage. | Fix the swap input. |
| `INVALID_RECOVERY` | Recovery input or the prepared recovery does not match the swap, side, owner or balances. | Prepare recovery again with valid input. |

### Wallet state

| Code | Meaning | What to do |
| --- | --- | --- |
| `WALLET_NOT_INITIALIZED` | The family's wallet has not been created or restored on this handle (including `swaps.tick()` / `swaps.list()` before the EVM wallet is restored); an in-memory handle's `restore()` found none on WaaS; in-memory transactions never create one. | Call `createOrRestore` (durable) or `create()` where the user's wallets are first set up (in-memory). |
| `WALLET_DISABLED` | The wallet is disabled. `execute` and `send*` refuse a prepared transaction too, even if revoking the credential failed; the operation stays `quoted`. | `enable()` it, or stop using it. |
| `WALLET_CLOSED` | The in-memory handle or in-memory wallet service was closed. | Create a new handle (or service). |
| `WALLET_MISMATCH` | WaaS shows a different wallet than the one bound, the identity has several wallets for a family and none was selected, a selected wallet is not the identity's, or a swap belongs to another wallet. | For duplicates, list them with `listWallets()`, choose one (for example the one holding funds) and pass it as `wallets` to `createOrRestore` / `restore`. Otherwise investigate; do not retry blindly. |
| `WALLET_BUSY` | Too many unresolved swaps for this wallet. | Reconcile existing swaps first. |
| `CREATION_UNCERTAIN` | A create request got no answer from WaaS (timeout, dropped connection), and the wallet did not show up when re-checked. If WaaS did answer, with an error, and no wallet showed up, nothing was created: the SDK passes that error on and a later call creates again. | Try again after two minutes. Every call first looks for the wallet and uses it if it showed up; two minutes after the lost request, a call that still finds none creates it (in-memory: `restore()` meanwhile, and `create()` only after two minutes). |
| `CREDENTIAL_CHANGED` | The credential that prepared a transaction expired or was replaced (`rotateCredential`, `disable`, `close`) before `execute`; only it can execute the transaction. Nothing was sent (`provenUnsent`). | Prepare it again. |
| `NO_CREDENTIAL` | No credential is available for the request. | Retry; the SDK signs in again. |
| `IDEMPOTENCY_CONFLICT` | The idempotency key was already used with different input or mode. | Use a new key for new input. |
| `NOT_FOUND` | No operation, prepared transaction or swap has that ID, or a swap has no funding or recovery transaction with that `txnId`. | Check the ID. |
| `INVALID_STATE` | The operation is not in a state that allows the request (for example cancelling a submitted one). | Read the message and the operation's status. |
| `STORAGE_INTEGRITY` | Stored state cannot be trusted: encrypted data failed authentication (wrong key, namespace or tampered data), or a record is corrupt or not in a recognised format. For swaps, also every EVM debit while an active swap entry is unreadable (`tick()` and `list()` report it in `unreadable`). | Check `encryptionKey` and storage; needs operator attention, never ignore. |

### Review and approval

| Code | Meaning | What to do |
| --- | --- | --- |
| `APPROVAL_REQUIRED` | An immediate `send*` was used on an ID prepared for review. | Call `execute({ idempotencyKey, reviewId })`. |
| `STALE_REVIEW` | The `reviewId` (or `txnId`) does not match the prepared operation. | Review the current operation, then execute. |
| `STALE_QUOTE` | The swap `reviewId` does not match the current quote. | Review the current swap quote. |
| `STALE_RECOVERY` | The recovery `reviewId` does not match the prepared recovery. | Review the current recovery. |
| `OPERATION_CANCELLED` | `execute` was called on an operation cancelled with `cancel`; nothing was sent. | Prepare a replacement under a new key if still wanted. |
| `QUOTE_EXPIRED` | The quote expired before submission, so nothing was sent (`provenUnsent`), or an operator resolved the operation as not broadcast (`operatorResolved`). Also thrown by `swaps.confirm` within 30 seconds of the quote's expiry. | Prepare again under a new key. |
| `SPONSORSHIP_REQUIRED` | The transaction is not sponsored (and, on Tron, no `maxQuotedFee` allows paying). | Enable sponsorship, or set `maxQuotedFee` on Tron. |
| `FEE_LIMIT_EXCEEDED` | The quoted Tron fee exceeds `maxQuotedFee`, or the quote's `maxBurn` exceeds the `maxBurn` cap. Nothing was sent. | Raise the limit or retry later. |

### Execution and settlement

| Code | Meaning | What to do |
| --- | --- | --- |
| `EXECUTE_REFUSED` | WaaS refused `Execute` before claiming the transaction; nothing was sent (`provenUnsent`). This includes the wallet's guard co-signer refusing (`GuardRejected`, 7315) or being unavailable (`GuardUnavailable`, 7316). | Prepare again if still wanted; after a guard refusal, only once the cause is resolved. |
| `FEE_ABOVE_QUOTE` | WaaS re-priced the fee above the quote at `Execute`; nothing was sent. | Prepare again. |
| `SUBMISSION_UNCERTAIN` | `Execute` may have been sent; its outcome is unknown. Before recording this, the SDK sends `Execute` again with the same `txnId` up to three times (after 1, 2 and 4 seconds) while WaaS gives no verified answer or answers `TransactionBroadcastFailed` (7311); WaaS never executes one `txnId` twice. | Refresh or wait on the same operation; never send a replacement. |
| `RECONCILIATION_REQUIRED` | Still unconfirmed after the post-expiry grace window. Also thrown by `resolveReconciliation` before that window ends. | Verify out of band, then call `resolveReconciliation` after the quote's `expiresAt` plus two minutes. |
| `SIGNATURE_INVALID` | WaaS returned a signature that did not verify. | Do not use it; retry or investigate. |
| `TYPED_DATA_REFUSED` | `signing.authorizeTypedData` did not return `true`, or typed-data signing is not configured. Nothing was signed or recorded. | Treat as a policy refusal; the same key can be retried. |
| `DEBIT_PENDING` | Another debit on the chain is pending or uncertain (including a swap reservation). | Settle or reconcile it first. |
| `SWAPS_COORDINATION_REQUIRED` | The wallet has swaps coordination, but this handle was created without `swaps`. | Create the wallet with `swaps: trails(...)`. |

### Upstream and transport

| Code | Meaning | What to do |
| --- | --- | --- |
| `UPSTREAM_ERROR` | WaaS refused the request (`UpstreamError`; see `upstreamCode`, `method`). On a guarded wallet, `prepare*` and signing can answer `GuardRejected` (7315) or `GuardUnavailable` (7316). | Branch on `upstreamCode` where needed: 7316 is transient, 7315 is not. |
| `UPSTREAM_REDIRECT` | WaaS, the token exchange or Trails answered with a redirect, which is never followed. | Check the endpoint and network path. |
| `UPSTREAM_UNAVAILABLE` | A WaaS request failed before a verified response was received (network error, timeout, or the gateway refusing the API token, which is then renewed), or the secret-key token exchange failed or returned an unusable token. A transaction is not sent, and a create is not started, when no token could be obtained. | Repeat the same call with the same input and idempotency key; never use a new key for the same transfer. |
| `ATTESTATION_FAILED` | A WaaS response failed enclave attestation. | Do not bypass; check `attestation` and the endpoint. If `message` says the timestamp is stale, check the server's clock. |
| `IDENTITY_MISMATCH` | WaaS authenticated a different identity or credential. | Check the OIDC subject and issuer. |
| `INVALID_RESPONSE` | WaaS, Trails or the indexer returned a response the SDK does not accept. | Retry later; report if it persists. |
| `INVALID_METHOD` | An internal WaaS method name was rejected (SDK bug). | Report it. |
| `RESPONSE_TOO_LARGE` | An upstream response exceeded the size limit. | Retry; report if it persists. |
| `INDEXER_UNAVAILABLE` | The balance service failed. A failure to get the API token for a balance read is `UPSTREAM_UNAVAILABLE` or `CONFIGURATION` instead. | Retry later; balances are display-only. |
| `CHAIN_READ_FAILED` | A chain RPC read failed, returned a mismatched chain, or an unexpected result. | Check the RPC endpoint; retry. |

### Trails swaps

| Code | Meaning | What to do |
| --- | --- | --- |
| `TRAILS_ERROR` | Trails refused a request (`TrailsError`). | Inspect `method`, `httpStatus`, `upstreamCode`. |
| `TRAILS_TIMEOUT` | A Trails request timed out. | Reconcile before retrying a mutation. |
| `TRAILS_ABORTED` | A Trails request was aborted by its signal. Not produced through the public API in 0.3.0, which passes no signal. | Reconcile before retrying a mutation. |
| `TRAILS_UNAVAILABLE` | A Trails request did not complete. | Reconcile before retrying a mutation. |
| `SWAP_CONFLICT` | Another worker saved this swap first (the swap store's compare-and-set refused the write), or another process prepared this step's transaction less than a minute ago. | Nothing to undo: read the swap again; the other worker owns that step. `tick()` skips it on its own. |
| `SWAPS_DISABLED` | Swaps are disabled (`enabled: false`): new swaps, confirmation and funding are refused; observation and recovery continue. | Re-enable swaps to start or fund one. |
| `SWAP_UNAVAILABLE` | A swap step failed with an error that is not a `WalletError` (recorded on the swap). | `reconcile` or `tick` later. |
| `SWAP_ENVIRONMENT_CHANGED` | The swap was created with a different `trails({ environment })` value. `swaps.list()` still lists such swaps; acting on one reports this code. | Restore the original `environment`. |
| `INVALID_SWAP_QUOTE` | The Trails quote does not match the requested swap or funding contract. | Request a new quote. |
| `INTENT_ALREADY_TRACKED` | Another swap already tracks this Trails intent. | Use the existing swap. |
| `INTENT_NOT_FUNDABLE` | Trails will not accept funding for the intent. | Quote a new swap. |
| `INSUFFICIENT_BALANCE` | The on-chain balance is below the reviewed input amount. | Fund the wallet or quote a smaller swap. |
| `FUNDING_FAILED` | The funding transaction failed. | Inspect the swap; recover if needed. |
| `FUNDING_REVERTED` | The funding transaction reverted on chain. | Inspect the swap; recover if needed. |
| `FUNDING_UNKNOWN` | The funding operation record is missing. | Reconcile before proceeding. |
| `FUNDING_RECEIPT_UNVERIFIED` | The token receipt does not prove the exact reviewed deposit. | Investigate before proceeding. |
| `SETTLEMENT_REQUIRES_REVIEW` | Trails reports success, but the destination amount or recipient does not match. | Review manually. |
| `REFUND_REQUIRES_REVIEW` | Trails reports a refund that cannot be verified. | Review manually. |

### Trails recovery

| Code | Meaning | What to do |
| --- | --- | --- |
| `INVALID_RECOVERY_TRANSACTION` | The built recovery transaction does not match the reviewed authorization, or it reverted on chain. | Do not execute; prepare recovery again. |
| `NO_RECOVERABLE_BALANCE` | No recoverable balance exists on that side of the intent. | Nothing to recover there. |
| `RECOVERY_NOT_READY` | The route is still progressing. | Recover after failure or a prolonged stall. |
| `RECOVERY_PENDING` | Another recovery is active. | Reconcile it first. |
| `RECOVERY_CHANGED` | A reviewed recovery balance has changed. | Prepare recovery again. |
| `RECOVERY_EVIDENCE_PENDING` | The recovery receipt does not yet prove the received amount. | `reconcile` later. |
| `RECOVERY_EXPIRED` | The recovery review expired (five minutes after `prepareRecovery`), or its transaction expired before execution. | Prepare recovery again. |
| `RECOVERY_FAILED` | The recovery transaction failed. | Inspect, then prepare recovery again. |
| `RECOVERY_LIMIT` | The recovery history limit was reached. | Operator intervention is required. |
