# Migration Guide

This document records breaking changes and the steps to migrate between published
versions of `@polygonlabs/oms-wallet`.

## 0.6.0

### Requires WaaS v1.3.0

The SDK trusts only the WaaS v1.3.0 enclave measurements (PCR0) for Production and Staging, and
sign-in and wallet import require `Sequence/2` attestations, which earlier releases do not emit.
Against an older WaaS release they fail with `OMS_ATTESTATION_VERIFICATION_FAILED`. Upgrade once
v1.3.0 runs in the environment you use.

### Session auth has `oauth2` and `guest` variants

`OMSWalletSessionAuth` gains `{ type: 'oauth2', issuer, provider, providerLabel, email }` for X and
other OAuth 2.0 providers, and `{ type: 'guest', email: undefined }` for guest sessions. Exhaustive
`switch` statements on `auth.type` need the new cases, and `provider`, `providerLabel` and `issuer`
are only on `oidc` and `oauth2`:

```typescript
// Before
const label = auth.type === 'email' ? auth.email : auth.providerLabel

// After
const label =
  auth.type === 'email'
    ? auth.email
    : auth.type === 'guest'
      ? 'Guest'
      : auth.providerLabel
```

### Error codes and messages

- `OMSWalletErrorCode` also gains `OMS_CODE_INCORRECT` and `OMS_CODE_EXPIRED` (email sign-in and
  link codes, before `OMS_REQUEST_FAILED`), `OMS_SIGN_IN_CANCELLED` (the user cancelled at the
  provider, before `OMS_VALIDATION_ERROR` with the provider's text) and
  `OMS_FEE_OPTION_NOT_SELECTED` (before `OMS_VALIDATION_ERROR`).
- Messages changed: a service reason is appended as `<message>: <reason>`, and the messages for a
  missing session, a missing email sign-in, an invalid publishable key and a 401 say what to do.
  Match on `code`, not on `message`.
- A `network` without a valid chain ID (pass a `Networks` entry), a `value` that is not a `bigint`, and an EVM
  `walletAddress` that is not `0x` plus 40 hex digits (indexer reads and signature checks) are now
  refused with `OMS_VALIDATION_ERROR` before any request.

### Smart session grants

- A `nativeTransfer` grant's `to` is optional and may be a list of recipients that share one native
  budget; omitted, the session may send to any recipient. `authorizeRemoteAccess` still accepts a
  single address, but grants read back from `listAccess`, `getRemoteAccessSession` and usage reads
  carry `to` as a list or leave it out.
- `SmartSessionGrant` gains the `contractCall` and `typedDataSign` kinds, and grants of a kind this
  SDK version does not know are read as `{ kind: 'unknown', wireKind }` instead of failing the whole
  read. Narrow on `kind` before reading `limit`, `token` or `to`. An `unknown` grant cannot be passed
  to `authorizeRemoteAccess`.

### Wallet creation is not resent on `PreconditionFailed`

`createWallet`, `claimWallet` and wallet import are no longer resent when WaaS answers
`PreconditionFailed` (7206), because WaaS may already have stored the wallet.

Those calls and `authorizeRemoteAccess` fail with the new `OMS_WALLET_OUTCOME_UNCONFIRMED`,
`retryable: false`, whenever WaaS may have acted and did not refuse: a timeout, a lost connection, a
redirect, an HTTP 5xx, an unreadable answer or a remaining 7206 (an answer that fails attestation
stays `OMS_ATTESTATION_VERIFICATION_FAILED`). A 4xx that is not WaaS's, as from a gateway, is a
refusal: `OMS_REQUEST_FAILED`, `retryable` for 429. Call `listWallets` (or sign in again), or
`listAccess` for access, before trying again. A 7206 on any other request that remains after the
SDK's resends is now `retryable: true`.

### New `WalletClient` methods and error codes

`WalletClient` gains `signInAsGuest`, `deleteGuestAccount`, `listAccounts`, `startEmailLink`,
`completeEmailLink`, `linkOidcIdToken`, `startOidcRedirectLink`, `completeOidcRedirectLink` and
`unlinkAccount`, so objects that implement it (for example typed test doubles) need them.
`OMSWalletErrorCode` gains `OMS_STEP_UP_REQUIRED`, `OMS_GUEST_WALLET_UNREACHABLE`,
`OMS_WALLET_OUTCOME_UNCONFIRMED`, `OMS_GUARD_REJECTED` and `OMS_GUARD_UNAVAILABLE`; exhaustive
`switch` statements on `code` need the new cases. In a guest session, `revokeAccess` without a
`sessionId` throws `OMSWalletValidationError`, because it would remove the only access to the guest
wallet.

### Guard errors

On wallets co-signed by a WaaS guard, preparing, signing and Execute can fail with the new
`OMS_GUARD_REJECTED` (7315) or `OMS_GUARD_UNAVAILABLE` (7316, retryable). A first Execute refused by
the guard is final and carries no `txnId`; before, `GuardUnavailable` was resent and reported as
`OMS_TRANSACTION_EXECUTION_UNCONFIRMED`.

### Inexact numbers in typed data are refused

`signTypedData`, `signTronTypedData`, `isValidTypedDataSignature` and
`isValidTronTypedDataSignature` throw `OMSWalletValidationError` for a `typedData` object that holds
`NaN`, `Infinity` or an integer number outside `Number.MAX_SAFE_INTEGER`. Pass such a value as a
`bigint` or a decimal string:

```typescript
// Before
message: { amount: 1e18 }

// After
message: { amount: 10n ** 18n }
```

### EVM addresses with a wrong checksum are refused

A mixed-case EVM address whose EIP-55 checksum does not match now fails with
`OMSWalletValidationError` before anything is sent or signed: the recipient and contract of
Ethereum sends and contract calls (on `RemoteAccessClient` too), `address` arguments of contract
calls, and the addresses in `authorizeRemoteAccess` grants. `oms.privacy` refuses its `to` and
`token` the same way, with `OMS_PRIVACY_INVALID_PARAMS`. Addresses written all in lowercase or all
in uppercase carry no checksum and are accepted. Copy a refused address again from its source; do
not just change its case.

### EVM balance and history results have `errors`

`BalancesResult` and `TransactionHistoryResult` have a new required member, `errors`
(`IndexerNetworkError[]`, `{ chainId, reason }`), listing the networks that failed to answer. It is
empty when all of them answered. Their balances or transactions are missing from the result, not
zero. Code that builds these types itself, such as a test double of `IndexerClient`, has to add
`errors: []`.

### Wallet import seals with X-Wing

`importWallet` seals the private key with HPKE X-Wing (ML-KEM-768 with X25519) and fails rather than
falling back if WaaS refuses that suite. Code that calls `getWalletImportRecipientKey` and
`importEncryptedWallet` itself passes its own `cipherSuite` and is unchanged.

### Other calls and failures that changed

- A contract call or token transfer on the active wallet's own address, including `sendTransaction`
  with `data`, is refused with `OMS_VALIDATION_ERROR`.
- `authorizeRemoteAccess` refuses a grant field its kind does not have, and grants, custom claims
  and contract call `args` refuse `NaN` and `Infinity`.
- A credential signer that throws fails the call with `OMS_STORAGE_ERROR`. Whatever `onPrepared`,
  `selectFeeOption`, `assignUrl` or `replaceUrl` throws is an `OMS_VALIDATION_ERROR` with it as
  `cause`.
- `listWallets`, `useWallet`, `createWallet` and `claimWallet` verify the enclave attestation, like
  sign-in.
- A non-2xx answer without an attestation document, as from a server that is down, is an
  `OMS_REQUEST_FAILED` with its status, `retryable` for 429 and 5xx, not an
  `OMS_ATTESTATION_VERIFICATION_FAILED`.
- A fee option of a token with unknown decimals, or with a balance that cannot be formatted, has no
  `available`; use `availableRaw`.
- WaaS requests do not follow HTTP redirects.

## 0.4.0

### Active wallet replaces `walletAddress`

`omsWallet.wallet.walletAddress` was removed. Read the active wallet from
`omsWallet.wallet.activeWallet`, which is a `WalletAccount` (`id`, `type`, `address`, `reference`,
`keyOrigin`) or `undefined` when signed out. Narrowing on `type` gives Ethereum wallets a viem
`Address`, so the `listWallets()` lookup from 0.3.0 is no longer needed:

```typescript
import { WalletType } from '@polygonlabs/oms-wallet'

// Before
const address = omsWallet.wallet.walletAddress

// After
const activeWallet = omsWallet.wallet.activeWallet
if (activeWallet?.type === WalletType.Ethereum) {
  const ethereumAddress = activeWallet.address // viem Address
}
```

The `walletAddress` field was also removed from `WalletActivationResult` and the auth results
(`CompleteEmailAuthResult`, `CompleteOidcIdTokenAuthResult`, `CompleteOidcRedirectAuthResult`). Use
`result.wallet.address`.

### `session` is `undefined` when signed out

`OMSWalletSessionState` was renamed to `OMSWalletSession`, and `omsWallet.wallet.session` is now
`OMSWalletSession | undefined`. Previously it returned an object whose fields were all `undefined`.
The `walletAddress` field was removed, and `expiresAt` and `auth` are now always defined. `session`
is defined exactly when `activeWallet` is.

```typescript
// Before
const email = omsWallet.wallet.session.auth?.email

// After
const email = omsWallet.wallet.session?.auth.email
```

`activeWallet` and `session` now return frozen objects, the same object until the value changes.
Code that changed a returned object must copy it first.

### `onSessionChange` replaces `onSessionExpired`

`onSessionExpired` was removed. `onSessionChange` reports every change of `activeWallet` or
`session`, with a `reason`: `signedIn`, `walletChanged`, `expiryUpdated`, `signedOut`, or `expired`.
An `expired` change carries the expired session as `expiredSession`, an `OMSWalletExpiredSession`,
which replaces `OMSWalletSessionExpiredEvent`. It gained `wallet: WalletAccount | undefined`
(`undefined` when the credential expired during a pending manual wallet selection), and its
`session` no longer carries `walletAddress`. `OMSWalletSessionExpiredListener` became
`OMSWalletSessionChangeListener`.

```typescript
// Before
omsWallet.wallet.onSessionExpired(({ wallet, session, expiredAt }) => showSignIn(session.auth))

// After
omsWallet.wallet.onSessionChange((event) => {
  if (event.reason === 'expired') showSignIn(event.expiredSession.session.auth)
})
```

Listeners now run shortly after the change instead of during the call that made it. The expiry
replay is unchanged: a listener added while signed out first receives the last `expired` change.
Changes made in other tabs of the same origin are applied and reported too, including a wallet
switch, so all tabs show the same active wallet. See
[Keep your UI in sync](https://github.com/0xPolygon/oms-wallet-typescript-sdk/blob/master/packages/oms-wallet/docs/sessions.md#keep-your-ui-in-sync).

A session whose signing key another tab or process removed or replaced now reports its end on
every path: `expired` when its stored record is still its own or its expiry passed, `signedOut`
when another sign-in replaced it. Previously only background checks reported it, always as an
expiry. An operation that finds a session ended this way fails with `OMS_SESSION_EXPIRED` when it
reports `expired`.

### One-time sign-in after upgrading

Saved sessions now record the wallet's type and are stored under project-scoped keys (see "Stored
sessions are kept per project and environment" below). 0.4.0 does not restore sessions saved by
0.3.x, so users sign in once after upgrading. The 0.3.x records are left in storage unread.

### Session expiry extends with use

`session.expiresAt` is now the current expiry rather than a fixed end time. The wallet API extends
it with use, up to the lifetime requested at sign-in, and the SDK refreshes it after restoring a
session, when the local expiry is reached, and after wallet activity. Do not treat `expiresAt` as
final; listen to `onSessionChange` instead, which reports each update as `expiryUpdated`. `credential.expiresAt` in auth results is the expiry at
sign-in and is not updated.

- A session active in memory whose local expiry has passed is checked with the wallet API before it
  is ended, so a protected operation can succeed on it. If the wallet API cannot be reached, the
  session is kept and the operation fails with the request error (for example `OMS_REQUEST_FAILED`)
  instead of `OMS_SESSION_EXPIRED`.
- An idle session ends about 10 days after its last use, and never after the requested lifetime.
  When the local expiry passes, a session whose lifetime has run out ends at once, without asking
  the wallet API; otherwise the SDK reads the expiry (once the page is shown, since reading counts
  as use) and the wallet API decides. With a page in the foreground and an accurate device clock,
  the `expired` change arrives at the expiry. A stored session whose saved expiry has passed is
  restored unless its lifetime has run out, and the expiry read after the restore decides whether
  it continues. When a read cannot reach the wallet API, the SDK keeps the session and retries the
  read while the page is shown, so the session is settled soon after the network returns.
- When the wallet API rejects the session credential as not found or expired (WaaS `KeyNotFound`
  7202 or `KeyExpired` 7203), the session ends like a local expiry and the operation fails with
  `OMSWalletSessionError` (`OMS_SESSION_EXPIRED`), with the same shape as a local expiry: the WaaS
  error is its `cause`, and it has no `upstreamError`. This includes a rejected transaction execute,
  which never ran. A status lookup that fails after a transaction was submitted keeps
  `OMS_TRANSACTION_STATUS_LOOKUP_FAILED` and its `txnId`. The session also ends this way when the
  SDK's expiry check reports the credential revoked (WaaS `Unauthorized` 7207); `Unauthorized` from
  other requests is a request error and keeps the session.
- `MAX_SESSION_LIFETIME_SECONDS` is 180 days (`15552000`); previously lifetimes above 30 days were
  rejected.
- When `sessionLifetimeSeconds` is omitted, auth now requests 180 days (`DEFAULT_SESSION_LIFETIME_SECONDS`,
  the maximum) instead of one week. A session still ends after 10 days without use; pass a shorter
  `sessionLifetimeSeconds` if you need a hard limit. On wallet API versions without sliding expiry,
  the requested lifetime is clamped to the server maximum (30 days) and there is no idle timeout, so
  the default gives a fixed 30-day session there.

### Transactions refused before submission fail as request errors

When the wallet API refuses to submit a transaction because simulation shows it would revert (WaaS
`TransactionSimulationFailed`, 7314), the write now fails with `OMSWalletRequestError`
(`OMS_REQUEST_FAILED`, status 400, `upstreamError.code` `'7314'`) instead of
`OMS_TRANSACTION_EXECUTION_UNCONFIRMED`. The transaction was closed as failed and never submitted, so
there is no `txnId` to check. The same applies when the wallet API refuses the execute request
before submitting anything: an invalid request signature (`'7201'`, status 400), an exceeded
credential usage limit (`'7205'`, status 429), a nonce still rejected after the SDK's resends
(`'7206'`, status 412), or `Unauthorized` (`'7207'`, status 401). A Tron execute refused while the
wallet API prices it again (`'7200'` `InvalidRequest` or `'7310'` `InvalidFeeOption`, status 400)
and an execute request the SDK never sent (signing failed, or the 30-second request deadline passed
before it was sent) fail the same way. Other execute failures keep
`OMS_TRANSACTION_EXECUTION_UNCONFIRMED`.

### Signed requests time out after 30 seconds

Requests signed with the session credential, including the expiry read, and requests of a
`RemoteAccessClient` now fail with
`OMS_REQUEST_FAILED` (`retryable: true`) when they do not complete within 30 seconds, counted from
the start, including the wait for other session requests, the signing and reading the whole
response. The call returns by then even if the signer has not finished; a signature that finishes
later is never sent. Previously a request that
never completed could block every later wallet call. An execute request that was already sent when it
timed out keeps `OMS_TRANSACTION_EXECUTION_UNCONFIRMED`.

### Invalid Ethereum wallet addresses are rejected

A wallet returned by WaaS (auth, `listWallets`, `useWallet`, `createWallet`, import) whose Ethereum
address is not a valid hex address now fails with `OMSWalletResponseError` (`OMS_INVALID_RESPONSE`)
instead of being returned as a viem `Address`. Checksum casing is not enforced.

### Exhaustive wallet-type checks

`WalletType` gained `Tron` and `WalletAccount` gained `TronWalletAccount`. Exhaustive `switch`
statements over either need a `tron` case. `ImportWalletParams` gained a `type: 'tron'` variant, so
code that matches on it needs the same case. `WalletClient` gained `signTronMessage`,
`signTronTypedData`, `isValidTronMessageSignature`, `isValidTronTypedDataSignature`,
`sendTronTransaction`, `callTronContract` and `listAccessPage`, and `IndexerClient` gained
`getTronBalances`, so objects that implement these interfaces (for example typed test doubles) need
them.

### Signature verification takes an address, not a wallet ID

`walletId` was removed from `IsValidMessageSignatureParams`, `IsValidTypedDataSignatureParams`,
`IsValidSolanaMessageSignatureParams`, `IsValidTronMessageSignatureParams`, and
`IsValidTronTypedDataSignatureParams`. Pass `walletAddress`, or omit it to verify against the active
wallet's address. Requests now always send `networkFamily` and `walletAddress` and never a wallet ID.

```typescript
// Before
await omsWallet.wallet.isValidMessageSignature({ walletId, message, signature })

// After
await omsWallet.wallet.isValidMessageSignature({ walletAddress, message, signature })
// or, for the active wallet
await omsWallet.wallet.isValidMessageSignature({ message, signature })
```

When `walletAddress` is omitted, the SDK now checks the active wallet locally before sending a
request. Without an active session it throws `OMSWalletSessionError` (`OMS_SESSION_MISSING`, or
`OMS_SESSION_EXPIRED` for an expired session) instead of a backend request error. If the
active wallet belongs to another family, for example `isValidSolanaMessageSignature` with an active
Ethereum wallet, it throws `OMSWalletValidationError` instead of a backend error. Passing
`walletAddress` still works while signed out. As with other wallet operations, a locally expired
session found this way is first refreshed with the wallet API; if it has ended, it is cleared and
your `onSessionChange` listeners receive `expired`.

An empty or whitespace-only `walletAddress` now throws `OMSWalletValidationError`
(`walletAddress must not be empty`) before any request. Previously `""` silently fell back to the
active wallet's address. Omit `walletAddress` to verify against the active wallet.

### `walletType` replaces `type` for wallet creation and encrypted import

`createWallet` and `ImportEncryptedWalletParams` take `walletType`, matching the auth methods.
`ImportWalletParams` keeps its `type` discriminant.

```typescript
// Before
await omsWallet.wallet.createWallet({ type: WalletType.Tron })
await omsWallet.wallet.importEncryptedWallet({ type: WalletType.Solana, keyMaterial })

// After
await omsWallet.wallet.createWallet({ walletType: WalletType.Tron })
await omsWallet.wallet.importEncryptedWallet({ walletType: WalletType.Solana, keyMaterial })
```

TypeScript rejects `type` in an object literal. Untyped JavaScript that still passes
`createWallet({ type })` silently creates an Ethereum wallet, the default, so search for these calls.
`importEncryptedWallet({ type })` from untyped JavaScript sends no wallet type and is rejected:
during a pending manual wallet selection with a local `OMSWalletValidationError` before any request,
otherwise by the wallet API with an `UnsupportedWalletType` request error.

### Fee token fields use `logoUrl` and `tokenId`

`FeeToken` (now exported) renamed `logoURL` to `logoUrl` and `tokenID` to `tokenId`. Fee options
passed to `selectFeeOption` and returned by `RemoteAccessClient.prepareTransaction` no longer carry
the old keys at runtime.

```typescript
// Before
const icon = option.feeOption.token.logoURL

// After
const icon = option.feeOption.token.logoUrl
```

### `upstreamError.code` is a string

`OMSWalletUpstreamError.code` is now `string | undefined`. Numeric WebRPC codes are stringified, so
code that compares or switches on numbers must compare strings.

```typescript
// Before
if (error.upstreamError?.code === 7313) {}

// After
if (error.upstreamError?.code === '7313') {}
```

TypeScript flags comparisons and `switch` cases against numbers, but untyped JavaScript, values
typed `any`, and serialized logs now see a string.

### `callContract` rejects full function signatures

`callContract` (and the new `callTronContract`) now throws `OMSWalletValidationError`
(`OMS_VALIDATION_ERROR`) before any request when `method` is not a bare function name, for example
`'transfer(address,uint256)'`. Pass `'transfer'`; the wallet service builds the signature from the
`args` types. Previously the request reached WaaS and failed with a request error.

### `AuthMode` lists only OIDC redirect modes

`AuthMode.OTP` and `AuthMode.IDToken` were removed; no SDK parameter accepted them. `AuthMode` now
contains `AuthCode` and `AuthCodePKCE`, the same values as `OidcAuthMode`.

### Client interfaces renamed

`OMSWalletClient` is now `WalletClient` and `OMSWalletIndexerClient` is now `IndexerClient`. They
remain the types of `omsWallet.wallet` and `omsWallet.indexer`.

```typescript
// Before
import type { OMSWalletClient, OMSWalletIndexerClient } from '@polygonlabs/oms-wallet'

// After
import type { WalletClient, IndexerClient } from '@polygonlabs/oms-wallet'
```

### Stricter indexer and redirect-state parsing

Indexer responses are read only with the gateway's field names (`balance`, `tokenIds` on transfers,
`tokenId` on token metadata and metadata assets). Test doubles that still return the old alternate
spellings now fail with `OMS_INVALID_RESPONSE`. A pending OIDC redirect record without a valid
`walletType` is rejected with `Pending OIDC redirect auth is invalid` instead of continuing with an
Ethereum wallet.

### Access pages include paging metadata

`AccessGrantPage` gained an optional `page` (`limit`, `cursor`), so pages yielded by
`listAccessPages` now include it when WaaS returns paging data. Use the new `listAccessPage` to read
one page and resume from `page.cursor`. Update deep-equality assertions on yielded pages.

### Claimable wallets

Automatic wallet selection now claims a preallocated wallet: when the user owns no wallet of the
requested type but one is claimable, sign-in claims and activates it instead of creating a wallet.
A rejected claim fails the sign-in. See
[Claimable wallets](https://github.com/0xPolygon/oms-wallet-typescript-sdk/blob/master/packages/oms-wallet/docs/sign-in.md#claimable-wallets).

`CompleteEmailAuthResult`, `CompleteOidcIdTokenAuthResult` and `CompleteOidcRedirectAuthResult`
gained `claimableWallets`, `PendingWalletSelection` gained `claimableWallets` and
`claimAndSelectWallet`, and `WalletClient` gained `claimWallet`, so objects that implement these
interfaces (for example typed test doubles) need them. Update deep-equality assertions on sign-in
results.

### Instances of one project share one wallet

Creating `OMSWallet` again for the same project and environment, with the default browser storage and
signer or the same `storage`, `credentialSigner` and `redirectAuthStorage` objects, now returns the
same wallet instead of a separate copy of the session. Signing out, switching wallets and session
expiry through one instance apply to the other. A rotated publishable key of the same project keeps
the session. Node defaults, and instances with different storage objects, stay separate sessions.
Passing one `storage` object with a different `credentialSigner` or `redirectAuthStorage` now throws
`OMSWalletValidationError`. Outside a browser the default signer keeps its key in memory, so two
instances sharing one `storage` must also share one `credentialSigner`.

### Stored sessions are kept per project and environment

The session, its signing key and redirect state are stored under keys that name the
project and wallet API origin, so several projects or environments on one origin no longer replace
each other's session. 0.4.0 does not restore 0.3.x sessions anyway (see above), so there is nothing
to migrate; the unscoped 0.3.x records are left in storage unread.

### Signed requests go one at a time

Requests signed with one credential, including the session expiry read, are sent one at a time, in
order, by every client in the process and across tabs where the browser supports Web Locks.
Concurrent calls from this app no longer fail with a stale nonce (`PreconditionFailed`, 7206), but a
burst of calls takes longer: each waits for the one before it, within its 30-second deadline.
Requests signed elsewhere with the same credential (another process or device, or an older SDK
version) can still interleave, so the SDK keeps resending a rejected nonce.

### Wagmi connector

`@polygonlabs/oms-wallet-wagmi-connector` now reads `wallet.activeWallet` instead of
`wallet.walletAddress`. Upgrade both packages together; they are released with the same version.
Custom `OMSWalletLike` implementations need `activeWallet` and `onSessionChange`; see the
connector's `MIGRATION.md`. The connector now follows the session while connected: it disconnects
when the session ends or a non-Ethereum wallet becomes active, and changes the account when another
Ethereum wallet becomes active.

## 0.3.0

### Wallet addresses and provenance

`walletAddress` and `WalletAccount.address` widened from viem's Ethereum `Address` type to `string`
because wallet results can now contain Ethereum or Solana accounts. Existing Ethereum code must
narrow `wallet.type` before passing an address to viem or another Ethereum-only API:

```typescript
import { WalletType } from '@polygonlabs/oms-wallet'

const wallet = await omsWallet.wallet.createWallet()

if (wallet.wallet.type === WalletType.Ethereum) {
  const ethereumAddress = wallet.wallet.address
  // Pass `ethereumAddress` to viem or another Ethereum-only API here.
}
```

Every `WalletAccount` now has a required `keyOrigin` field. Wallets returned by the SDK already
include it. Tests, mocks, or adapters that construct `WalletAccount` values directly must set it to
`WalletKeyOrigin.Enclave` or `WalletKeyOrigin.Imported`.

### Access grants and revocation

`AccessGrant` changed from an alias of `WalletCredential` to a discriminated union of
`DirectAccessGrant` and `RemoteAccessGrant`. Code that constructs access-grant fixtures must now set
`type`. Narrow on `grant.type` before reading the remote session ID, metadata, or grants:

```typescript
for (const grant of await omsWallet.wallet.listAccess()) {
  if (grant.type === 'remote') {
    // Use these fields to display the remote app/session and its authorized permissions.
    console.log(grant.sessionId, grant.metadata, grant.grants)
  }
}
```

The public `revokeAccess` parameter was renamed from `targetCredentialId` to `credentialId`. Pass an
optional `sessionId` to revoke only one remote session for that credential:

```typescript
// 0.2.0
await omsWallet.wallet.revokeAccess({ targetCredentialId: credentialId })

// 0.3.0
await omsWallet.wallet.revokeAccess({ credentialId })
await omsWallet.wallet.revokeAccess({ credentialId, sessionId })
```

### Sponsored fee selectors

When `selectFeeOption` is provided, sponsored transactions now invoke it with an empty array before
execution. Treat the empty array as the sponsored case and return `undefined` to continue, or throw
to stop execution. `FeeOptionSelector.firstAvailable` already handles both sponsored and
non-sponsored transactions.

```typescript
import { FeeOptionSelector, Networks } from '@polygonlabs/oms-wallet'

await omsWallet.wallet.sendTransaction({
  network: Networks.amoy,
  to: '0x1111111111111111111111111111111111111111',
  value: 1n,
  selectFeeOption: FeeOptionSelector.firstAvailable,
})
```
