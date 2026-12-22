# OMS Wallet TypeScript SDK

Build non-custodial EVM, Solana, and Tron wallet experiences in TypeScript with OMS Wallet: email and OIDC
auth, session restore, message signing, transaction submission, attested opt-in key import, smart
sessions, and token balance queries.

[API reference](https://docs.polygon.technology/wallets/sdk/typescript/api-reference)

**Requirements:** Node.js 22+ for Node runtimes and local builds. Browser apps
need a modern browser with WebCrypto support.

## Before You Start

- Use an OMS publishable key for your project. Use sandbox/dev keys for local development and testnet flows.
- Browser apps work out of the box. Node.js and other custom runtimes should provide custom storage when they need persistent sessions.
- Start with a sign-in, sign-message, or balance-read flow. Transaction examples below use Polygon Amoy; mainnet transactions can move real funds.

## Installation

Install the published SDK package in your application:

```bash
pnpm add @polygonlabs/oms-wallet
```

For npm or yarn projects:

```bash
npm install @polygonlabs/oms-wallet
yarn add @polygonlabs/oms-wallet
```

Then initialize OMS Wallet with your OMS publishable key:

```typescript
import { OMSWallet } from '@polygonlabs/oms-wallet'

const omsWallet = new OMSWallet({
  publishableKey: 'your-publishable-key',
})
```

The SDK derives the wallet API and indexer endpoints from the publishable key prefix.

## Quick Start

```typescript
import { Networks, OMSWallet, WalletType } from '@polygonlabs/oms-wallet'

const omsWallet = new OMSWallet({
  publishableKey: 'your-publishable-key',
})

// 1. Send a one-time code to the user's email
await omsWallet.wallet.startEmailAuth({ email: 'user@example.com' })

// 2. User enters the code from their inbox.
const { wallet } = await omsWallet.wallet.completeEmailAuth({ code: '123456' })
if (wallet.type !== WalletType.Ethereum) throw new Error('Expected an Ethereum wallet')

// 3. The wallet is ready
console.log('Wallet address:', wallet.address)

// 4. Prove the wallet can sign without moving funds.
const signature = await omsWallet.wallet.signMessage({
  network: Networks.amoy,
  message: 'hello from OMS Wallet',
})
console.log('Signature:', signature)

// 5. Read balances from the chains your app needs.
const balances = await omsWallet.indexer.getBalances({
  walletAddress: wallet.address,
  networks: [Networks.polygon, Networks.base, Networks.arbitrum],
  includeMetadata: true,
})
console.log('Balances:', balances)
```

## Overview

`OMSWallet` exposes two sub-clients:

| Property | Type | Description |
|---|---|---|
| `omsWallet.wallet` | `WalletClient` | Authentication, signing, and transaction submission. |
| `omsWallet.indexer` | `IndexerClient` | Read token balances and on-chain state. |

## Security Model

The SDK stores completed wallet-session metadata in the configured storage so apps can restore an active session after refresh or restart. Pending email OTP and OIDC redirect state are transient and are not exposed through `session`.

In browsers, wallet API requests are signed with a non-extractable WebCrypto P-256 credential. Persisted session data contains wallet and auth metadata only; the browser credential remains managed by WebCrypto. Non-browser runtimes fall back to in-memory storage unless you provide a custom `StorageManager`.

Completed auth requests ask for the maximum session lifetime, 180 days, by default; you can request a shorter one. The session's `expiresAt` is its current expiry: the wallet API extends it with use, up to the requested lifetime, and the SDK refreshes it. A session active in memory whose local expiry has passed is checked with the wallet API before it is treated as ended; a stored session whose local expiry passed less than about 12 hours ago is restored and checked with the wallet API, and one that passed longer ago is discarded on restore without asking it. Call `signOut()` to end the session and clear active wallet state.

## Authentication Flow

OMS supports email-based OTP, OIDC ID-token auth, and OIDC authorization-code redirect auth. It
also supports [Sign in with X](#sign-in-with-x) (OAuth 2.0) and [guest sessions](#guest-mode).

### Email OTP Auth

Email OTP is a two-step flow:

1. **`startEmailAuth({ email, sessionLifetimeSeconds? })`** — validates the requested session lifetime, clears any active session, and sends a one-time code to the user's inbox.
2. **`completeEmailAuth({ code })`** — verifies the code, then automatically selects a wallet of the requested type (see [Automatic wallet selection](#automatic-wallet-selection)). Returns `{ wallet, wallets, claimableWallets, credential }`.

Use manual wallet selection when the app needs to present wallet choices:

```typescript
const selection = await omsWallet.wallet.completeEmailAuth({
  code: '123456',
  walletSelection: 'manual',
})

await selection.selectWallet({ walletId: selection.wallets[0].id })
// or:
await selection.createAndSelectWallet({ reference: 'main' })
// or, to claim a preallocated wallet:
await selection.claimAndSelectWallet({ walletId: selection.claimableWallets[0].id })
```

The returned pending selection is bound to the verified auth flow and signer. Hold that object and complete selection through it instead of saving `{ wallets }` and later calling global wallet activation methods.

### Automatic wallet selection

Every completed sign-in (email OTP, OIDC ID token, OIDC redirect) with the default automatic wallet
selection activates a wallet of the requested `walletType` (Ethereum by default) in this order:

1. The first wallet of that type the user already owns.
2. Otherwise, a claimable wallet of that type: the SDK claims it and activates it.
3. Otherwise, a newly created wallet.

If the claim fails, the sign-in fails; the SDK does not fall back to creating a wallet.

### Claimable wallets

A project can preallocate a receive-only wallet for a user's email address before that user signs
in, so the address can be funded ahead of time. After the user signs in with that verified email
(email OTP, or an OIDC provider that reports it as verified), the wallet is claimable: claiming
links it to the user and lets their session sign with it. The wallet API reports claimable wallets
only when sign-in completes; `listWallets()` does not include them until they are claimed.

- `result.claimableWallets` on a completed sign-in lists the wallets still claimable, of every type.
  A wallet claimed during that sign-in is not included.
- `selection.claimableWallets` on a pending manual selection lists the claimable wallets of the
  requested type; `selection.claimAndSelectWallet({ walletId })` claims one and activates it.
- `omsWallet.wallet.claimWallet({ walletId })` claims a wallet from an active session and makes it
  the active wallet, like `useWallet`.

```typescript
const result = await omsWallet.wallet.completeEmailAuth({ code: '123456' })

const solanaClaim = result.claimableWallets.find((wallet) => wallet.type === WalletType.Solana)
if (solanaClaim) {
  await omsWallet.wallet.claimWallet({ walletId: solanaClaim.id })
}
```

A rejected claim (the wallet is not allocated to the user's verified email, or was already claimed)
fails with `OMSWalletRequestError` (`OMS_REQUEST_FAILED`, `upstreamError.name` `'AccountNotFound'`)
and leaves the active wallet and pending selection unchanged.

### OIDC Redirect Auth

For simple browser apps, call `signInWithOidcRedirect` from a sign-in action.
Pass one of the immutable `OmsRelayOidcProviders` values for Google or Apple.
For these OMS-relayed providers, the method calls `startOidcRedirectAuth`, derives the
current page as `omsRelayReturnUri`, and navigates with `window.location.assign`:

```typescript
import { OmsRelayOidcProviders } from '@polygonlabs/oms-wallet'

void omsWallet.wallet.signInWithOidcRedirect({ provider: OmsRelayOidcProviders.google })
void omsWallet.wallet.signInWithOidcRedirect({ provider: OmsRelayOidcProviders.apple })

// On the callback page:
const result = await omsWallet.wallet.completeOidcRedirectAuth()
if (result && 'wallet' in result) {
  console.log('Wallet address:', result.wallet.address)
}
```

For router-driven apps, use the explicit start/complete methods:

```typescript
const { authorizationUrl } = await omsWallet.wallet.startOidcRedirectAuth({
  provider: OmsRelayOidcProviders.google,
  omsRelayReturnUri: `${window.location.origin}/auth/callback`, // optional in browser apps
})

window.location.assign(authorizationUrl)

// On the callback route:
const result = await omsWallet.wallet.completeOidcRedirectAuth()
if (result && 'wallet' in result) {
  console.log('Wallet address:', result.wallet.address)
}
```

OIDC redirect auth also supports manual wallet selection by passing
`walletSelection: 'manual'` to `startOidcRedirectAuth` or
`completeOidcRedirectAuth`. Options passed at start are stored with the pending
redirect state and used after the provider redirects back.

For SDK built-in Google and Apple providers, `omsRelayReturnUri` is the URL where the OMS relay returns the user after Google or Apple redirects to the OMS callback. In browser convenience flows, the SDK derives it from the current page URL when omitted. Custom OIDC providers do not use `omsRelayReturnUri`; configure their OAuth callback with `providerRedirectUri` instead:

| Flow | Provider config | App return URL | Provider OAuth callback |
|---|---|---|---|
| OMS relay Google/Apple | `OmsRelayOidcProviders.google` / `.apple` | `omsRelayReturnUri` | OMS relay callback derived as `{apiBase}/auth/waas/callback/{google\|apple}` |
| Custom OIDC provider | `CustomOidcProviderConfig` | `providerRedirectUri` | `providerRedirectUri` |
| Google/Apple without SDK relay | Direct custom config for Google or Apple | `providerRedirectUri` | `providerRedirectUri` |

Pass `loginHint` only when you want to prefill or select a specific Google
account, such as during session-expiry reauth. When omitted, the SDK falls back
to the previous active session email when one exists before the redirect auth
attempt starts. To force no `login_hint` for a call, pass `loginHint: ''`.

Pending redirect state is stored in `sessionStorage` by default. Final wallet session metadata continues to use the configured SDK storage.

`OmsRelayOidcProviders.google` and `OmsRelayOidcProviders.apple` are deeply
frozen, opaque SDK values. Their client IDs, scopes, authorization parameters,
and PKCE auth-code mode are not caller-editable. The SDK derives their provider
callback URL from the publishable-key environment as
`{apiBase}/auth/waas/callback/{provider}`.
For custom providers, see [Custom OIDC Providers](#custom-oidc-providers).

### OIDC ID-Token Auth

For OIDC ID-token flows, obtain the provider token in your app or backend flow,
then pass it to the SDK with the issuer and audience:

```typescript
const result = await omsWallet.wallet.signInWithOidcIdToken({
  idToken: googleIdToken,
  issuer: 'https://accounts.google.com',
  audience: 'YOUR_WEB_CLIENT_ID',
})

console.log('Wallet address:', result.wallet.address)
```

An ID token works once: get a fresh one for each sign-in or link attempt.

Use `walletSelection: 'manual'` with `signInWithOidcIdToken` when your app needs
to present its own wallet picker after the token is verified.

### Session State

Every sign-in method persists the active wallet session in the configured SDK storage. The versioned session record is scoped to the publishable key project and API environment. A client rejects and clears a stored session when either scope differs. Browser storage defaults to `localStorage` when available; non-browser runtimes fall back to in-memory storage unless you provide a custom `StorageManager`. Browser signing defaults to a non-extractable WebCrypto P-256 credential using `ecdsa-p256-sha256`. Completed auth requests ask the wallet API for a 180-day session lifetime unless you pass a shorter one.

Pass `sessionLifetimeSeconds` to `startEmailAuth`, `signInWithOidcIdToken`, `startOidcRedirectAuth`, `completeOidcRedirectAuth`, or `signInWithOidcRedirect` to request a different session lifetime. Values must be integer seconds from `1` through `15552000` (180 days), exported as `MAX_SESSION_LIFETIME_SECONDS`; the default, also 180 days, is exported as `DEFAULT_SESSION_LIFETIME_SECONDS`. The wallet API also ends a session after 10 days without use. For OIDC redirects, values passed at start are stored with the pending redirect state and used on callback completion unless completion overrides them.

Use `omsWallet.wallet.activeWallet` for the active wallet. It has the same shape as the entries `listWallets()` returns and is `undefined` when signed out. Narrow on `type` to get the address type for that wallet family; Ethereum addresses are typed as viem `Address`. Use `omsWallet.wallet.session` for credential expiry and structured auth metadata. It is defined exactly when `activeWallet` is.

`session.expiresAt` is the current expiry, not a fixed end time. The wallet API slides it forward while the session is used, up to the lifetime requested at sign-in, and the SDK refreshes it: after restoring a stored session, after the local expiry is reached, and in the background after wallet activity. An idle session ends about 10 days after its last use, and never after the requested lifetime. When the local expiry passes, the SDK ends the session at once if its lifetime has run out; otherwise it reads the current expiry from the wallet API and the wallet API decides. Reading the expiry counts as use, so in a hidden or prerendering browser page that read waits until the page is shown; with a page open in the foreground and an accurate device clock, an ended session is noticed at its expiry (browsers delay timers in background tabs). A stored session whose saved expiry has passed may still be active on the wallet API, since requests after the SDK's last read can extend it there, so unless its lifetime has run out it is restored and the read after the restore decides whether it continues. When a read cannot reach the wallet API, the SDK keeps the session and retries the read while the page is shown, at most 15 minutes apart, until it succeeds. `credential.expiresAt` in auth results is the expiry at sign-in. When the local expiry is reached while the wallet API is unreachable, the SDK keeps the session and checks again later; protected operations then fail with the request error rather than `OMS_SESSION_EXPIRED`.

```typescript
import { WalletType } from '@polygonlabs/oms-wallet'

const activeWallet = omsWallet.wallet.activeWallet
if (!activeWallet) {
  // Show sign-in.
} else if (activeWallet.type === WalletType.Ethereum) {
  console.log('EVM address:', activeWallet.address) // viem Address
}

const session = omsWallet.wallet.session
const accountEmail = session?.auth.email
const authLabel =
  session?.auth.type === 'oidc' || session?.auth.type === 'oauth2'
    ? session.auth.providerLabel ?? session.auth.provider ?? session.auth.issuer
    : session?.auth.type === 'email'
      ? 'Email'
      : session?.auth.type === 'guest'
        ? 'Guest'
        : 'Signed out'
```

`activeWallet` and `session` return frozen objects, and the same object until the value changes, so you can compare reads by reference.

Use `omsWallet.wallet.getIdToken({ ttlSeconds, customClaims })` to request an ID token for the active wallet session.

Pending email OTP and OIDC redirect state are not exposed through `session`; use the auth method results to drive pending UI.

### Keep your UI in sync

`onSessionChange` calls your listener after every change of `activeWallet` or `session`: a
sign-in, a wallet switch, an expiry update, a sign-out, or an expiry, including ones made in
other tabs of your app. Subscribe first, then read `activeWallet` and `session`, so no change is
missed. Listeners run shortly after the change, never during the call that made it, so the getters
are always the current state.

```typescript
const unsubscribe = omsWallet.wallet.onSessionChange((event) => {
  // event.activeWallet and event.session are the state right after the change.
  renderWallet(event.activeWallet, event.session)

  if (event.reason === 'expired') {
    // Prefill reauthentication with the expired session. `wallet` is undefined when it expired
    // during a pending manual wallet selection.
    showSignIn(event.expiredSession.session.auth)
  }
})
renderWallet(omsWallet.wallet.activeWallet, omsWallet.wallet.session)

// Later, when the listener is no longer needed (for example when a component unmounts):
unsubscribe()
```

`event.reason` is one of:

| Reason | Meaning |
| --- | --- |
| `signedIn` | A sign-in made a wallet active, here or in another tab |
| `walletChanged` | Another wallet of the same sign-in became active, here or in another tab |
| `expiryUpdated` | `session.expiresAt` moved; safe to ignore unless you show it |
| `signedOut` | There is no session any more and it did not expire: `signOut()`, a new sign-in started while signed in, or another tab taking over. Not necessarily the user's choice; don't redirect away from a sign-in in progress |
| `expired` | The session expired, or the wallet API no longer accepts it |

A listener added while signed out first receives the last `expired` change, if a session expired
since the last sign-in or sign-out, for example while the page was closed. Each new listener
receives it, so keep one app-level listener and keep the prompt as state.

In React, `useOMSWallet` of [`@polygonlabs/oms-wallet-react`](#react) does this. Without it, use
`useSyncExternalStore`; the getters return the same object until something changes:

```typescript
import { useCallback, useSyncExternalStore } from 'react'

function useOMSWalletSession(wallet: WalletClient) {
  const subscribe = useCallback((onChange: () => void) => wallet.onSessionChange(onChange), [wallet])
  const activeWallet = useSyncExternalStore(subscribe, () => wallet.activeWallet)
  const session = useSyncExternalStore(subscribe, () => wallet.session)
  return { activeWallet, session }
}
```

Tabs of one origin share the session: a sign-in, wallet switch, or sign-out in one tab is applied
in the others, which receive the matching change. A session that ended on its own in another tab is
noticed when the tab is shown or at its next wallet call.

When the local expiry has passed and the wallet API confirms the session ended, the SDK makes the session inactive before protected wallet operations and throws `OMSWalletSessionError` with code `OMS_SESSION_EXPIRED`. The same happens when the wallet API reports that the session credential no longer exists or has expired, or, when the SDK checks the expiry, that the credential was revoked. It keeps the expired session metadata in storage until the app starts a new auth flow or calls `signOut()`, so the `expired` change is replayed after a page refresh.

To end the session, call:

```typescript
await omsWallet.wallet.signOut()
```

## Core Workflows

### Manage and Import Wallets

`listWallets`, `useWallet`, `claimWallet`, and `createWallet` manage the wallets attached to the
authenticated account ([claimable wallets](#claimable-wallets) are not listed until claimed). Every returned wallet includes `keyOrigin`, which is `WalletKeyOrigin.Enclave` for a key
created by WaaS and `WalletKeyOrigin.Imported` for an imported key.

Sign-in and wallet import verify AWS Nitro enclave attestations against the measurements managed
by each OMS environment, and both require a `Sequence/2` attestation. Development uses Nitro debug
mode, whose all-zero PCR0 does not identify a specific enclave image; use only disposable test keys
there. Staging and Production accept only the release measurements shipped by the SDK.

`attestationPolicy` on `OMSWallet` selects what must accept the enclave's measurement (PCR0), for
sign-in and wallet import alike:

| `attestationPolicy` | Accepts the enclave when |
|---|---|
| `'pinned'` (default) | its PCR0 is one of the measurements shipped by the SDK |
| `'council'` | enough of the trusted third parties whose public keys ship with the SDK signed that PCR0 for a release: two in Production, one in Staging. WaaS returns their signatures in the `X-Attestation-Endorsement` response header |
| `'both'` | both of the above hold |

Development has no trusted third parties, and this SDK version ships no trusted third party keys
for Production or Staging either, so the `OMSWallet` constructor rejects `'council'` and `'both'`
with `OMSWalletValidationError`. They never fall back to `'pinned'`. `'pinned'` does not read the
endorsement header.

```typescript
import {
  OMSWallet,
  WalletImportCipherSuite,
  WalletKeyOrigin,
  WalletType,
} from '@polygonlabs/oms-wallet'

const omsWallet = new OMSWallet({
  publishableKey: 'your-publishable-key',
})

const { wallet } = await omsWallet.wallet.importWallet({
  type: WalletType.Ethereum,
  privateKey: process.env.TEST_EVM_PRIVATE_KEY!,
  reference: 'Imported test wallet',
})

console.log(wallet.keyOrigin === WalletKeyOrigin.Imported)
```

The high-level method validates the key locally, fetches an attested recipient key, verifies the
Nitro certificate chain, PCR0, freshness, nonce, signature, and request/response binding, and HPKE
encrypts the private key before sending it, with the post-quantum hybrid X-Wing KEM (ML-KEM-768 with
X25519) and AES-256-GCM (`mlkem768-x25519-sha256-aes256gcm`). If WaaS refuses that suite, the import
fails; it does not fall back to a classical suite. EVM and Tron keys (both secp256k1) can be 32 raw bytes
or hexadecimal text; Solana keys can be a 32-byte seed, 64-byte keypair, or unambiguous base58 text. Pass raw bytes when
a valid base58 encoding is itself exactly 32 or 64 characters, because those string lengths are
rejected as ambiguous. Imported keys are never stored by the SDK. Import also works while a manual
wallet selection is pending, provided its wallet type matches the pending selection.

Custody systems that perform HPKE themselves can call `getWalletImportRecipientKey` followed by
`importEncryptedWallet`. These advanced methods expose base64 key material and all WaaS-supported
`WalletImportCipherSuite` values; the SDK still verifies attestation on both requests. For the X-Wing
suites, `publicKey` is the raw 1,216-byte X-Wing key (base64), not SPKI DER.

For a Privy server-wallet migration, request Privy's supported suite and send the returned public
key to an application-backend endpoint that calls Privy's wallet export API. Never call Privy with
an app secret from browser code.

```typescript
const recipient = await omsWallet.wallet.getWalletImportRecipientKey({
  cipherSuite: WalletImportCipherSuite.P256Sha256ChaCha20Poly1305,
})

// Replace this path with your application backend endpoint.
const response = await fetch('/api/export-privy-wallet', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ recipientPublicKey: recipient.publicKey }),
})

if (!response.ok) {
  throw new Error('Privy wallet export failed')
}

const privyExport = await response.json() as {
  encapsulated_key: string
  ciphertext: string
}

await omsWallet.wallet.importEncryptedWallet({
  walletType: WalletType.Ethereum,
  keyMaterial: {
    keyId: recipient.keyId,
    cipherSuite: recipient.cipherSuite,
    encapsulatedKey: privyExport.encapsulated_key,
    ciphertext: privyExport.ciphertext,
  },
})
```

The backend's Privy export request uses `encryption_type: "HPKE"` and
`recipient_public_key: recipient.publicKey`. Privy exports an individual wallet private key; derive
the intended child key before import when migrating from a mnemonic or HD root.

Sign-in verifies enclave attestations too: the `CommitVerifier` and `CompleteAuth` requests behind
email, OIDC ID-token, and OIDC redirect sign-in must return a `Sequence/2` attestation, which binds
the request's signature header. WaaS ties the new session to the credential that signed the
request, so this proves the enclave answered this client's credential and not one a relay put in
its place.

For cross-origin browser use, the WaaS deployment must include `X-Attestation-Document` in
`Access-Control-Expose-Headers` so the SDK can read and verify it, and `X-Attestation-Endorsement`
too for the `'council'` and `'both'` policies.

### Sign and Verify EVM Messages

EVM message signing requires an active Ethereum wallet and a network. Verification can omit the
network for EOA signatures but requires it for smart-wallet signatures. Every `isValid…Signature`
method verifies against `walletAddress`, which needs no session, or against the active wallet's
address when `walletAddress` is omitted. Omitting it without an active session throws
`OMSWalletSessionError`; omitting it while the active wallet belongs to another family throws
`OMSWalletValidationError` before any request.

```typescript
import { Networks, WalletType } from '@polygonlabs/oms-wallet'

const activeWallet = omsWallet.wallet.activeWallet
if (activeWallet?.type !== WalletType.Ethereum) {
  throw new Error('An Ethereum wallet is required')
}

const signature = await omsWallet.wallet.signMessage({
  network: Networks.amoy,
  message: 'some message to sign',
})

const isValid = await omsWallet.wallet.isValidMessageSignature({
  network: Networks.amoy,
  walletAddress: activeWallet.address,
  message: 'some message to sign',
  signature,
})
```

### Sign and Verify Typed Data

```typescript
import { Networks, WalletType } from '@polygonlabs/oms-wallet'

const typedData = {
  domain: { name: 'Checkout', version: '1', chainId: 80002n },
  types: {
    Order: [
      { name: 'orderId', type: 'uint256' },
      { name: 'amount', type: 'uint256' },
    ],
  },
  primaryType: 'Order',
  message: { orderId: 1042n, amount: 1_000_000n },
} as const

const activeWallet = omsWallet.wallet.activeWallet
if (activeWallet?.type !== WalletType.Ethereum) {
  throw new Error('An Ethereum wallet is required')
}

const signature = await omsWallet.wallet.signTypedData({
  network: Networks.amoy,
  typedData,
})

const isValid = await omsWallet.wallet.isValidTypedDataSignature({
  network: Networks.amoy,
  walletAddress: activeWallet.address,
  typedData,
  signature,
})
```

`typedData` is an object or a JSON string. In an object, pass an integer above
`Number.MAX_SAFE_INTEGER` as a `bigint` or a decimal string: the sign and verify methods, including
`RemoteAccessClient.signTypedData`, refuse such a number, `NaN` and `Infinity` with
`OMSWalletValidationError`. A JSON string is sent as it is, and its values are not checked.

### Query Balances

```typescript
const activeWallet = omsWallet.wallet.activeWallet
if (activeWallet?.type !== WalletType.Ethereum) throw new Error('No active Ethereum wallet')

const result = await omsWallet.indexer.getBalances({
  networks: [Networks.polygon, Networks.base, Networks.arbitrum],
  walletAddress: activeWallet.address,
  includeMetadata: true,
})

for (const b of result.nativeBalances) {
  console.log(b.symbol, b.balance)
}

for (const b of result.balances) {
  console.log(b.contractInfo?.symbol, b.balance, b.contractInfo?.decimals)
}

for (const error of result.errors) {
  console.warn(error.chainId, error.reason)
}
```

`errors` lists the networks that failed to answer: their balances are missing from the result, not
zero. `getTransactionHistory` reports them the same way, and their transactions are missing.

### Query Solana Balances

Use `getSolanaBalances` for native SOL and fungible SPL-token balances. Omit `networks` to query both
Solana Mainnet and Devnet, or pass either supported network explicitly. Results contain
precision-safe raw and formatted balance strings. Individual network failures are reported in
`errors` without discarding balances returned by the other requested network.

```typescript
import { SolanaNetworks } from '@polygonlabs/oms-wallet'

const result = await omsWallet.indexer.getSolanaBalances({
  walletAddress: 'vn3YnndV3gGu7DrHSQAPfywmba7QPq18SvA7PSiytAV',
  networks: [SolanaNetworks.mainnet, SolanaNetworks.devnet],
  includeMetadata: true,
})

for (const balance of result.balances) {
  console.log(balance.network, balance.symbol, balance.formattedBalance)
}

for (const error of result.errors) {
  console.warn(error.network, error.reason)
}
```

Solana wallets support off-chain message signing and verification without a network argument because
off-chain messages are not cluster-specific. Solana verification has a separate method from EVM
message verification:

```typescript
import { WalletType } from '@polygonlabs/oms-wallet'

const { wallet } = await omsWallet.wallet.createWallet({ walletType: WalletType.Solana })

const signature = await omsWallet.wallet.signSolanaMessage({
  message: 'some message to sign',
})

const isValid = await omsWallet.wallet.isValidSolanaMessageSignature({
  walletAddress: wallet.address,
  message: 'some message to sign',
  signature,
})
```

Use `sendSolanaTransfer` for native SOL or SPL-token transfers. Amounts use the asset's smallest
unit: lamports for SOL and base units for SPL tokens. Transfers use relayer mode by default, so the
network fee is sponsored. If an SPL transfer must create the recipient's associated token account,
WaaS returns fee options for the account rent; the SDK uses a supplied fee selector or the first
option by default. Pass `mode: TransactionMode.Native` to explicitly prepare a self-funded transfer
instead.

```typescript
import { SolanaNetworks } from '@polygonlabs/oms-wallet'

const solTransfer = await omsWallet.wallet.sendSolanaTransfer({
  network: SolanaNetworks.devnet,
  asset: 'SOL',
  to: '3gFktQX6vki5M2DzN8Y1ESPUJ4fJ8o6hVQWf8vYvPypD',
  amount: 1_000_000n, // 0.001 SOL
})

const splTransfer = await omsWallet.wallet.sendSolanaTransfer({
  network: SolanaNetworks.devnet,
  asset: 'So11111111111111111111111111111111111111112',
  to: '3gFktQX6vki5M2DzN8Y1ESPUJ4fJ8o6hVQWf8vYvPypD',
  amount: 1n,
})

console.log(solTransfer.txnHash ?? solTransfer.txnId)
console.log(splTransfer.txnHash ?? splTransfer.txnId)
```

For SPL transfers, the recipient is a wallet address rather than an associated token account. WaaS
uses the recipient's existing associated token account or creates it when necessary. In relayer mode,
only the rent for a newly created token account is paid through the returned fee options.

Pass `contractAddresses` to filter balances to specific token contracts. Omit `networks` to query mainnets by default, or pass `networkType: 'TESTNETS'` / `'ALL'`. With `includeMetadata: true`, ERC-20 decimals are available as `contractInfo.decimals`. The response is paginated; pass `page` when requesting later pages.

### Tron Wallets

Tron wallets are EOAs and always execute in native mode, so the Tron methods take no `mode`
parameter. Create one with `createWallet({ walletType: WalletType.Tron })`, sign in with
`walletType: WalletType.Tron`, or import a secp256k1 private key with `type: 'tron'`. Tron addresses
are Base58Check strings (`T…`). Supported networks are `TronNetworks.mainnet` and
`TronNetworks.nile`. TRC-10 tokens are not supported.

```typescript
import { TronNetworks, WalletType } from '@polygonlabs/oms-wallet'

const { wallet } = await omsWallet.wallet.createWallet({ walletType: WalletType.Tron })

const signature = await omsWallet.wallet.signTronMessage({ message: 'some message to sign' })
const isValid = await omsWallet.wallet.isValidTronMessageSignature({
  walletAddress: wallet.address,
  message: 'some message to sign',
  signature,
})

// Replace with the Base58Check (`T…`) address that should receive the funds.
const recipient = '<recipient T… address>'

// TRX transfer. Values are in sun (1 TRX = 1,000,000 sun).
const trxTransfer = await omsWallet.wallet.sendTronTransaction({
  network: TronNetworks.nile,
  to: recipient,
  value: 1_000_000n,
})

// TRC-20 transfer. The wallet service ABI-encodes the call; address arguments accept `T…`.
const trc20Transfer = await omsWallet.wallet.callTronContract({
  network: TronNetworks.nile,
  contractAddress: 'TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf',
  method: 'transfer',
  args: [
    { type: 'address', value: recipient },
    { type: 'uint256', value: '1000000' },
  ],
})
```

`signTronTypedData` and `isValidTronTypedDataSignature` sign and verify TIP-712 typed data, whose
address values may be Base58Check.

Omitting `data` from `sendTronTransaction` sends a plain TRX transfer. Passing `data`, even `'0x'`,
makes the transaction a contract call: `'0x'` calls the recipient contract's payable fallback.

Tron transactions report `status: 'pending'` with a `txnHash` until the block is solidified (about a
minute), so status polling returns as soon as the hash is available (`statusResolution: 'resolved'`).

Every Tron account gets a daily free bandwidth allowance (600 points, about two TRX transfers),
so prepared Tron transactions are often `sponsored` even without a relayer. When the allowance is
spent, WaaS quotes the TRX to burn as a single native fee option, which a fee selector receives like
any other fee option.

Pass `maxBurn` (sun, `bigint`) to `sendTronTransaction` or `callTronContract` to cap what the sealed
transaction can burn, sponsored or not: bandwidth, any account activation and its whole `fee_limit`.
WaaS fits the transaction under the cap and reports the bound it applied. The SDK refuses a quote
that reports no bound or one above the cap before Execute, so nothing is sent.

Use `getTronBalances` for TRX and TRC-20 balances. Omit `networks` to query both Tron Mainnet and
Nile, or pass either network explicitly. Results have the same structure as `getSolanaBalances`
(`status`, `balances`, and per-network `errors`) with precision-safe raw and formatted balance
strings. Token entries differ: TRC-20 entries have `tokenStandard: 'trc20'` and `contractAddress`,
where Solana SPL entries have `tokenProgram` and `mintAddress`. Pass `contractAddresses` or `excludedContractAddresses` to filter tokens.
Individual network failures are reported in `errors` without discarding balances returned by the
other requested network.

```typescript
const balances = await omsWallet.indexer.getTronBalances({
  walletAddress: wallet.address,
  networks: [TronNetworks.nile],
})

for (const balance of balances.balances) {
  console.log(balance.network, balance.symbol, balance.formattedBalance)
}
```

### Query Transaction History

```typescript
const activeWallet = omsWallet.wallet.activeWallet
if (activeWallet?.type !== WalletType.Ethereum) throw new Error('No active Ethereum wallet')

const history = await omsWallet.indexer.getTransactionHistory({
  walletAddress: activeWallet.address,
  networks: [Networks.polygon, Networks.base, Networks.arbitrum],
  includeMetadata: true,
})

for (const transaction of history.transactions) {
  console.log(transaction.txnHash, transaction.timestamp)
}
```

### Sending Transactions

`sendTransaction` can move real funds on mainnet. Start on a testnet such as Polygon Amoy, fund the wallet from a faucet, and use a small value before switching to production networks.

Install `viem` when using `parseUnits` for transaction values:

```bash
pnpm add viem
```

`sendTransaction` has four overloaded signatures: native transfers, raw `data` calls, ABI-encoded
contract calls, and one that accepts the `SendTransactionParams` union. The examples below cover the
first three.

#### First Testnet Transfer

```typescript
import { FeeOptionSelector, Networks } from '@polygonlabs/oms-wallet'
import { parseUnits } from 'viem'

const tx = await omsWallet.wallet.sendTransaction({
  network: Networks.amoy,
  to: '0x1111111111111111111111111111111111111111',
  value: parseUnits('0.001', 18), // 0.001 testnet POL
  selectFeeOption: FeeOptionSelector.firstAvailable,
})

console.log(tx.txnHash ?? tx.txnId)
```

#### Raw Data Transaction

```typescript
const tx = await omsWallet.wallet.sendTransaction({
  network: Networks.amoy,
  to: '0x2222222222222222222222222222222222222222',
  data: '0x12345678',
})
```

#### ABI-Encoded Contract Call (via viem)

Pass an ABI and function name — the SDK encodes the calldata automatically using viem.

```typescript
import { parseUnits } from 'viem'

const erc20Abi = [
  {
    name: 'transfer',
    type: 'function',
    inputs: [
      { name: 'to', type: 'address' },
      { name: 'amount', type: 'uint256' },
    ],
  },
] as const

const tx = await omsWallet.wallet.sendTransaction({
  network: Networks.amoy,
  to: '0x3333333333333333333333333333333333333333',
  abi: erc20Abi,
  functionName: 'transfer',
  args: ['0x1111111111111111111111111111111111111111', parseUnits('0.001', 18)],
})
```

#### Call a Contract (method string + args)

```typescript
import { parseUnits } from 'viem'

const tx = await omsWallet.wallet.callContract({
  network: Networks.amoy,
  contractAddress: '0x3333333333333333333333333333333333333333',
  method: 'transfer',
  args: [
    { type: 'address', value: '0x1111111111111111111111111111111111111111' },
    { type: 'uint256', value: parseUnits('0.001', 18).toString() },
  ],
})
```

Pass the function name only (`'transfer'`, not `'transfer(address,uint256)'`). The wallet service
builds the signature from the `args` types, and the SDK rejects a full signature locally.

`sendTransaction` and `callContract` prepare and execute the transaction, then poll the wallet API for
the latest transaction status. The response includes `txnId`, `status`, and `txnHash`
when the transaction has been published. `statusResolution` is `resolved` when
polling finds a terminal status or transaction hash, and `timed-out` when the
polling deadline is reached.

To return immediately after execute without status polling, pass
`waitForStatus: false`. You can then call `getTransactionStatus` with the
returned `txnId`.

```typescript
import { parseUnits } from 'viem'

const tx = await omsWallet.wallet.sendTransaction({
  network: Networks.amoy,
  to: '0x1111111111111111111111111111111111111111',
  value: parseUnits('0.001', 18),
  waitForStatus: false,
})

const status = await omsWallet.wallet.getTransactionStatus({ txnId: tx.txnId })
```

With `waitForStatus: false`, the response has `statusResolution: 'not-requested'`.

To tune polling, pass `statusPolling`:

```typescript
import { parseUnits } from 'viem'

await omsWallet.wallet.sendTransaction({
  network: Networks.amoy,
  to: '0x1111111111111111111111111111111111111111',
  value: parseUnits('0.001', 18),
  statusPolling: {
    timeoutMs: 30_000,
    intervalMs: 1_000,
  },
})
```

The send, contract call and signing methods, `authorizeRemoteAccess`, `revokeAccess`,
`unlinkAccount` and `getIdToken` act for the wallet that is active when they are called, with the
arguments they were called with: changing the params object afterwards has no effect. Every request a call makes (Prepare, Execute, signing) is for that wallet: if another wallet
is active by then, the call fails with `OMSWalletSessionError` instead of acting for the new wallet.
Fee balances given to `selectFeeOption` are that wallet's. Callbacks such as `selectFeeOption` and
`onPrepared` can run after a switch; Execute is then refused. A failure before Execute leaves the
prepared transaction unexecuted.

To store the transaction ID before anything is submitted, pass `onPrepared`. It runs after the
wallet API prepares the transaction and before it is executed; throwing from it stops the
transaction.

```typescript
import { parseUnits } from 'viem'

const tx = await omsWallet.wallet.sendTransaction({
  network: Networks.amoy,
  to: '0x1111111111111111111111111111111111111111',
  value: parseUnits('0.001', 18),
  onPrepared: (txnId) => saveTxnId(txnId),
})
```

If the wallet API returns fee options, pass a selector to choose one. The
selector receives `FeeOptionWithBalance` values. For Ethereum fees, `balance`
contains the matching `TokenBalance` when available. For Ethereum, Solana, and Tron fees,
`available` is formatted with the token decimals, `availableRaw` keeps the raw integer
value, and `decimals` is the token decimal count used for formatting. Use
`FeeOptionSelector.firstAvailable` to choose the first option the wallet can
pay on Ethereum, Solana, or Tron, or return `option.selection` from a custom selector. A
sponsored transaction invokes the selector with an empty array. Resolve with `undefined`
after acknowledging the free fee, or throw to stop execution.
`FeeOptionSelector.firstAvailable` returns `undefined` for that empty array and continues
execution as before.

```typescript
const tx = await omsWallet.wallet.sendTransaction({
  network: Networks.amoy,
  to: '0x3333333333333333333333333333333333333333',
  data: '0x12345678',
  selectFeeOption: async (feeOptions) => {
    if (feeOptions.length === 0) {
      // Present the sponsored transaction for confirmation here.
      return undefined
    }
    const selected = feeOptions.find(option => option.feeOption.token.symbol === 'USDC')
    return selected?.selection
  },
})
```

## Advanced Configuration

### Publishable-Key Routing

`OMSWallet` derives service endpoints from the publishable key. Wallet requests use the API base URL directly; indexer requests use the same environment-specific API base.

| Publishable key prefix | API base URL |
|---|---|
| `pk_local_sdbx_` | `https://sandbox-api.local.polygon-dev.technology` |
| `pk_local_live_` | `https://api.local.polygon-dev.technology` |
| `pk_dev_sdbx_` | `https://sandbox-api.dev.polygon-dev.technology` |
| `pk_dev_live_` | `https://api.dev.polygon-dev.technology` |
| `pk_stg_sdbx_` | `https://sandbox-api.stg.polygon-dev.technology` |
| `pk_stg_live_` | `https://api.stg.polygon-dev.technology` |
| `pk_sdbx_` | `https://sandbox-api.polygon.technology` |
| `pk_live_` | `https://api.polygon.technology` |

### Custom OIDC Providers

Create a `CustomOidcProviderConfig` and pass it directly to an OIDC redirect
method. Custom configs require `providerRedirectUri`.
They cannot use `omsRelayReturnUri`.

```typescript
import { type CustomOidcProviderConfig } from '@polygonlabs/oms-wallet'

const acmeProvider = {
  clientId: 'acme-client-id',
  issuer: 'https://login.acme.example',
  authorizationUrl: 'https://login.acme.example/oauth/authorize',
  provider: 'acme',
  providerLabel: 'Acme',
  providerRedirectUri: 'https://app.example/auth/callback',
  scopes: ['openid', 'email', 'profile'],
} satisfies CustomOidcProviderConfig

await omsWallet.wallet.signInWithOidcRedirect({ provider: acmeProvider })
```

Provider configs are the source of truth for OIDC scopes. If `scopes` is omitted or empty, the SDK does not send a `scope` authorization parameter. OIDC auth mode defaults to PKCE; pass `authMode` when a provider needs a different authorization-code mode.

### Sign In with X

X is an OAuth 2.0 provider without ID tokens (identity type `oauth2`). Use your own X app: register the redirect URI as its callback URL and
configure the app's client ID and secret for the project. `xOAuthProvider` returns a custom
provider config:

```typescript
import { xOAuthProvider } from '@polygonlabs/oms-wallet'

await omsWallet.wallet.signInWithOidcRedirect({
  provider: xOAuthProvider({
    clientId: 'x-client-id',
    providerRedirectUri: 'https://app.example/auth/x',
  }),
})
```

X expires the authorization code 30 seconds after the redirect, so call `completeOidcRedirectAuth`
as soon as the callback page loads. The session's `auth` is `{ type: 'oauth2', issuer:
'https://x.com', provider: 'x', ... }`; its `email` is `undefined` for accounts without a confirmed
email. Set `identityType: 'oauth2'` on a `CustomOidcProviderConfig` for another provider WaaS
supports this way.

### Custom Storage and Signing

The default storage backend is browser `localStorage` when available, otherwise in-memory storage for wallet metadata only. The default browser signer stores its non-extractable key reference separately through WebCrypto-compatible browser storage. Provide a custom `StorageManager` when Node.js, tests, or another custom runtime needs persistence:

```typescript
import { MemoryStorageManager, OMSWallet } from '@polygonlabs/oms-wallet'

const omsWallet = new OMSWallet({
  publishableKey: 'your-publishable-key',
  storage: new MemoryStorageManager(),
})
```

OIDC redirect auth uses separate transient storage for verifier/state data. In browsers it defaults to `sessionStorage`; pass `redirectAuthStorage` to override it. Final wallet session metadata continues to use the configured `storage`.

### Instances

Creating `OMSWallet` again for the same project and environment returns the same wallet whenever the instances already share their stored session: in a browser with the default storage and signer, or with the same `storage`, `credentialSigner` and `redirectAuthStorage` objects. Both instances then see the same active wallet, session, sign-out and expiry events, so React StrictMode, hot reloads and per-screen construction cannot leave copies that drift apart. A new publishable key for the same project and environment (a rotated key) keeps the session, and later requests send the new key. The most recently constructed instance's key is used by every instance of the same project that shares its session.

Instances whose session lives only in memory stay separate sessions: the defaults in Node, or instances given different storage objects, such as one per user on a server. Passing one `storage` object to a second instance with a different `credentialSigner` or `redirectAuthStorage` throws `OMSWalletValidationError`, because the two would overwrite each other's session; so does a different `attestationPolicy`, because the shared wallet has only one. Outside a browser the default signer keeps its key in memory, so instances sharing a `storage` must also share a `credentialSigner`.

Stored sessions are kept per project and wallet API origin, so several projects, or one project in several environments, can be used on one origin.

## Reference

### Networks

The SDK exports `Networks`, `findNetworkById(chainId)`, and `findNetworkByName(name)` for the networks currently configured by OMS. Each network has `id`, `name`, `nativeTokenSymbol`, `explorerUrl`, and `displayName`. `name` is the registry/routing slug, while `displayName` is the user-facing label. `Network` is a closed SDK type: use a `Networks` value or a successful lookup result.

The `network` parameter on all transaction and signing methods accepts a `Network` from the SDK registry:

```typescript
import { Networks, findNetworkById } from '@polygonlabs/oms-wallet'

await omsWallet.wallet.signMessage({ network: Networks.amoy, message: 'some message to sign' })

console.log(Object.values(Networks))
console.log(findNetworkById(80002)) // Networks.amoy
```

| Key | id | name | display name | native token | explorerUrl |
|---|---:|---|---|---|---|
| `Networks.mainnet` | 1 | `mainnet` | Ethereum | ETH | `https://etherscan.io` |
| `Networks.sepolia` | 11155111 | `sepolia` | Sepolia | ETH | `https://sepolia.etherscan.io` |
| `Networks.polygon` | 137 | `polygon` | Polygon | POL | `https://polygonscan.com` |
| `Networks.amoy` | 80002 | `amoy` | Polygon Amoy | POL | `https://amoy.polygonscan.com` |
| `Networks.arbitrum` | 42161 | `arbitrum` | Arbitrum | ETH | `https://arbiscan.io` |
| `Networks.arbitrumSepolia` | 421614 | `arbitrum-sepolia` | Arbitrum Sepolia | ETH | `https://sepolia.arbiscan.io` |
| `Networks.optimism` | 10 | `optimism` | Optimism | ETH | `https://optimistic.etherscan.io` |
| `Networks.optimismSepolia` | 11155420 | `optimism-sepolia` | Optimism Sepolia | ETH | `https://sepolia-optimism.etherscan.io` |
| `Networks.base` | 8453 | `base` | Base | ETH | `https://basescan.org` |
| `Networks.baseSepolia` | 84532 | `base-sepolia` | Base Sepolia | ETH | `https://sepolia.basescan.org` |
| `Networks.bsc` | 56 | `bsc` | BSC | BNB | `https://bscscan.com` |
| `Networks.bscTestnet` | 97 | `bsc-testnet` | BSC Testnet | BNB | `https://testnet.bscscan.com` |
| `Networks.arbitrumNova` | 42170 | `arbitrum-nova` | Arbitrum Nova | ETH | `https://nova.arbiscan.io` |
| `Networks.avalanche` | 43114 | `avalanche` | Avalanche | AVAX | `https://subnets.avax.network/c-chain` |
| `Networks.avalancheTestnet` | 43113 | `avalanche-testnet` | Avalanche Testnet | AVAX | `https://subnets-test.avax.network/c-chain` |
| `Networks.katana` | 747474 | `katana` | Katana | ETH | `https://katanascan.com` |

Solana and Tron networks are string identifiers rather than `Network` values: `SolanaNetworks.mainnet`
(`'solana:mainnet'`), `SolanaNetworks.devnet` (`'solana:devnet'`), `TronNetworks.mainnet`
(`'tron:mainnet'`), and `TronNetworks.nile` (`'tron:nile'`).

### Errors

Public methods throw `OMSWalletError` subclasses with stable SDK fields such as `code`, `operation`, `status`, and `retryable`. When a failure comes from a remote OMS service response or transport failure, the error also includes `upstreamError` with normalized wallet API or indexer details for logging and service-specific troubleshooting. For `OMSWalletError` values, branch application logic on the SDK-level `code`. `upstreamError.code` is a string; numeric WebRPC codes are stringified (for example `'7313'`). When the service explains the error, `upstreamError.cause` holds its reason, for example `'wallet is not activated on chain: it must receive TRX or a token before it can send'` behind the generic message `'The request was invalid'`; `message` carries both, as `<generic message>: <reason>`. A 401 that is not about the session says to check the publishable key and the page's origin. [`docs/error-contracts.md`](docs/error-contracts.md#error-codes) lists every code with what to do. `operation` values are exported as the `WalletOperation`, `IndexerOperation`, and `RemoteAccessOperation` constants, typed `OMSWalletOperation`.

For transaction writes, `OMS_TRANSACTION_EXECUTION_UNCONFIRMED` means the SDK has a `txnId` from preparation, but the execute request failed before the SDK could confirm whether the transaction was submitted, after sending Execute again with the same `txnId` up to three times (WaaS never executes one `txnId` twice). The SDK resends only when the last attempt got no final WaaS answer: a transport failure or timeout, `'7311'` (`TransactionBroadcastFailed`), or a 5xx. Any other WaaS answer stops the resends, and so does the SDK seeing, before starting one, that the session that sent the first request has ended or that the active wallet has changed; a resend answered with an error leaves the write unconfirmed, with that `upstreamError`, because the earlier send may still land. For EVM relayer transactions WaaS sends the stored bundle again if the relayer never accepted it; for Solana and Tron a resend returns the transaction's current status without broadcasting again, so the write then resolves through status polling. An EVM resend that WaaS sends to the relayer restarts WaaS's 2-minute grace window, so a transaction the relayer never accepted can stay `pending` for up to 2 minutes after the last such resend before it turns `failed`. Do not call the send method again, or prepare a replacement while the status is `pending`: that prepares a new transaction; check `getTransactionStatus` with the `txnId`. If the wallet API rejects the session credential on the first Execute (WaaS `KeyNotFound` 7202 or `KeyExpired` 7203), the write fails with `OMS_SESSION_EXPIRED` instead; nothing was submitted. If the wallet API refuses the transaction because simulation shows it would revert (WaaS `TransactionSimulationFailed`, `upstreamError.code` `'7314'`), the write fails with `OMSWalletRequestError` (`OMS_REQUEST_FAILED`, status 400) instead: the transaction was closed as failed and never submitted. First Execute requests the wallet API refuses before submitting anything also fail with `OMS_REQUEST_FAILED`: `upstreamError.code` `'7201'` (invalid request signature), `'7205'` (credential usage limit exceeded), `'7206'` (still answered after the resends below), or `'7207'` (`Unauthorized`), and so do execute requests on any network refused before WaaS claims the transaction with `'7200'` (`InvalidRequest`, for example session grants or an insufficient balance), `'7308'` (`TransactionNotFound`) or `'7310'` (`InvalidFeeOption`, for example a cost above the quote), and execute requests the SDK never sent because signing failed or the request deadline passed first. A first Execute refused by the wallet's guard co-signer is also final and has no `txnId`: `OMS_GUARD_REJECTED` (`'7315'`) or `OMS_GUARD_UNAVAILABLE` (`'7316'`, retryable). Preparing and signing on a guarded wallet fail with the same codes. Signed wallet API requests fail after 30 seconds, counting their wait for other session requests, their signing and the whole response; the call returns by then even if the signer has not finished, and a signature that finishes later is never sent. `OMS_TRANSACTION_STATUS_LOOKUP_FAILED` means the transaction was submitted but status polling failed, so retry status lookup with the returned `txnId`. `retryable` describes the failed SDK operation, not the whole user intent.

Requests signed with one credential are sent one at a time, in order, by every client in the process and across tabs where the browser supports Web Locks, so the wallet API does not reject them for a stale nonce. Requests signed elsewhere with the same credential (another process or device, or an older SDK version) can still interleave. When the wallet API answers a signed request with `PreconditionFailed` (7206), because its nonce was not the highest or the account changed while it ran, the SDK signs the request again with a fresh nonce and resends it, up to 2 times, before the error surfaces as retryable. The wallet API answers 7206 before the method takes effect, so this applies to transaction writes too. `createWallet`, `claimWallet` and wallet import are the exception: WaaS stores the wallet before it grants the session access, and that grant can answer 7206, so the SDK does not resend them and fails with `OMS_WALLET_OUTCOME_UNCONFIRMED`; call `listWallets` before trying again.

Wallet import reports an already-managed address as `OMS_WALLET_ADDRESS_ALREADY_IMPORTED` and a
missing, malformed, stale, or untrusted enclave attestation as
`OMS_ATTESTATION_VERIFICATION_FAILED`, as well as a missing, malformed, or insufficiently signed
endorsement under the `'council'` and `'both'` policies. Do not retry or send key material after an attestation
failure until the SDK trust policy or backend attestation has been corrected.

Sign-in reports a missing, malformed, stale, untrusted, or `Sequence/1` attestation as
`OMS_ATTESTATION_VERIFICATION_FAILED`. A failed `CompleteAuth` check ends the email attempt, since
the code may already have been used; start sign-in again.

```typescript
import { OMSWalletError } from '@polygonlabs/oms-wallet'

try {
  await omsWallet.wallet.startEmailAuth({ email: 'user@example.com' })
} catch (err) {
  if (err instanceof OMSWalletError) {
    console.log(err.code, err.operation, err.upstreamError)
  }
}
```

### Linked Accounts

A wallet can have several linked identities: emails, OIDC accounts, X accounts. Each has full
owner rights and can sign in on any device and reach the wallet. Linking and unlinking act on the
active wallet and need a sign-in less than 10 minutes old; otherwise they fail with
`OMS_STEP_UP_REQUIRED` and the user signs in again first.

```typescript
const accounts = await omsWallet.wallet.listAccounts()

// Email: a code goes to the address being linked.
await omsWallet.wallet.startEmailLink({ email: 'second@example.com' })
await omsWallet.wallet.completeEmailLink({ code: '123456' })

// An ID token the app obtained.
await omsWallet.wallet.linkOidcIdToken({ idToken, issuer, audience })

// A redirect provider. On the callback page, `completeOidcRedirectLink` resolves `true` once it
// linked the account; `completeOidcRedirectAuth` ignores the callback.
const { authorizationUrl } = await omsWallet.wallet.startOidcRedirectLink({
  provider: xOAuthProvider({ clientId, providerRedirectUri }),
})
window.location.assign(authorizationUrl)
await omsWallet.wallet.completeOidcRedirectLink()

await omsWallet.wallet.unlinkAccount({ identity: accounts[1].identity })
```

The signed-in identity stays signed in after linking. It cannot unlink itself. Unlinking stops an
identity from signing in to the wallet again, but a sign-in of it already under way keeps working
until it ends: to cut it off, unlink first, then revoke each `listAccess()` entry whose `identity`
is the unlinked one.

### Guest Mode

A guest signs in with a key kept on this device, without an email or provider account. The project
needs device sign-in enabled. The first sign-in creates the guest wallet; later sign-ins with the
same key reach it again, also after sign-out. One guest wallet per wallet type.

```typescript
const { wallet } = await omsWallet.wallet.signInAsGuest()
omsWallet.wallet.session?.auth // { type: 'guest', email: undefined }
```

When the guest's credential ends, the SDK signs in again with the guest key and the session
continues; the request WaaS rejected fails with its request error, so retry it. If signing in again
fails, for example on a network error, the session ends with `expired` like any other, and the guest
key stays, so `signInAsGuest` returns to the same wallet. Losing the key (clearing browser data,
another browser or device) loses a guest wallet that was not upgraded. A browser can also delete
site data by itself: Safari does after 7 days of use without a
visit to the site. Ask guests
to link an account before they hold funds; `navigator.storage.persist()` asks the browser to keep
the data, which some browsers show as a prompt.

To keep the wallet, link an account with `startEmailLink`/`completeEmailLink`, `linkOidcIdToken`
or `startOidcRedirectLink`/`completeOidcRedirectLink`. For a guest the link adds the account to
every wallet the guest owns, including ones it created or imported, replaces the guest on them, and
switches the session to that account. If one of those wallets cannot be reached, the link fails and
the guest is left as it was, so it can be tried again. If the connection drops while the upgrade
completes, the SDK checks whether it went through and finishes it, or does so when the link is tried
again. If only selecting the wallet fails, the link call rejects but `session.auth` is already the
account: call `useWallet` with the wallet's ID. After the upgrade,
`session.auth` becomes its email, OIDC or X sign-in, and the user signs in with it from then on.
The guest key signs the upgraded session and is deleted when that session ends, by `signOut` or
expiry; the next `signInAsGuest` then starts a new guest. A guest cannot unlink accounts and cannot use extensions that sign reserved messages, such as private
send. `revokeAccess` without a `sessionId` refuses a guest with `OMSWalletValidationError`: the guest
key's own binding is the only thing that reaches the guest wallet, so revoking it would lose the
wallet. Revoking a guest's remote sessions works as usual.

`deleteGuestAccount()` signs a guest out and deletes the guest key and the guest's wallet IDs from
this device. After an upgrade it only deletes what is left of the guest. With a custom
`credentialSigner`, pass `guestCredentialSigner` too: a second signer whose key sign-in and
sign-out leave alone.

`signInAsGuest`, and linking from a guest session, fail with `OMS_GUEST_WALLET_UNREACHABLE` when WaaS
reports that the key no longer owns the guest wallet. An account may own it already, so offer
account sign-in first; `deleteGuestAccount` starts over as a new guest. The SDK never creates a
replacement wallet. Other failures, such as a network error, fail as usual and leave the guest key
in place; retry the call.

### Manage Access

`listAccess` returns a discriminated `AccessGrant` union. Narrow on `type` before using remote-only
session metadata, or pass `{ type: 'direct' }` / `{ type: 'remote' }` to filter the request.

```typescript
const grants = await omsWallet.wallet.listAccess()

for (const grant of grants) {
  console.log(grant.credentialId, grant.expiresAt, grant.isCaller)
  if (grant.type === 'remote') {
    console.log(grant.sessionId, grant.metadata, grant.grants)
  }
}

for await (const page of omsWallet.wallet.listAccessPages({ pageSize: 25 })) {
  console.log('Page:', page.grants)
}

// Or read one page at a time, passing the previous page's cursor to continue.
const firstPage = await omsWallet.wallet.listAccessPage({ pageSize: 25 })
const nextPage = firstPage.page?.cursor
  ? await omsWallet.wallet.listAccessPage({ pageSize: 25, cursor: firstPage.page.cursor })
  : undefined

await omsWallet.wallet.revokeAccess({ credentialId: grants[0].credentialId })
```

### Smart Sessions

The wallet owner can inspect a remote credential and authorize a bounded Ethereum session. The
authorization result (`walletId`, `sessionId`) is sent to the remote application, which uses it to
operate within the granted limits.

```typescript
const credentialId = 'remote-credential-id'
const metadata = await omsWallet.wallet.inspectRemoteCredential({ credentialId })

// Display `metadata` to the wallet owner and continue only after they approve.
console.log(metadata)

// After the owner approves:
const session = await omsWallet.wallet.authorizeRemoteAccess({
  credentialId,
  network: Networks.polygon,
  expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
  grants: [
    { kind: 'nativeTransfer', to: '0x1111111111111111111111111111111111111111', limit: 1_000_000_000_000_000n },
    { kind: 'erc20Transfer', token: '0x2222222222222222222222222222222222222222', limit: 10_000_000n, cumulative: true },
  ],
})

const sessionDetails = await omsWallet.wallet.getRemoteAccessSession({
  sessionId: session.sessionId,
})
const usage = await omsWallet.wallet.getRemoteAccessSessionUsage({
  sessionId: session.sessionId,
  network: Networks.polygon,
})

await omsWallet.wallet.revokeAccess({
  credentialId,
  sessionId: session.sessionId,
})
```

A wallet can have up to 100 active remote sessions by default. Beyond that, `authorizeRemoteAccess`
fails with `OMSWalletRequestError` (`OMS_REQUEST_FAILED`, status 409, `upstreamError.code` `'7208'`,
not retryable); revoke an existing session with `revokeAccess` and authorize again.

Grant kinds:

- `nativeTransfer`: native value up to `limit` in total, to the `to` recipients (one address or a
  list), or to anyone when `to` is omitted.
- `erc20Transfer`: `transfer` calls on `token` up to `limit` in total over the session; pass
  `cumulative: false` to apply `limit` to each call instead.
- `contractCall`: calls to `to` with the method `signature` pins, such as
  `transfer(address to,uint256 amount)`, whose `params` meet each constraint (`equal`, `notEqual`,
  `gte`, `lte`; `cumulative` sums a `uintN` parameter over the session).
- `typedDataSign`: EIP-712 signatures for the pinned `domain`, `types` and `primaryType`, whose
  message `fields` meet each constraint, up to `maxUses` in all and, with `window`, up to
  `window.maxUses` per window of `window.duration` seconds from `window.start`.

A grant kind this SDK version does not know is read back as `{ kind: 'unknown', wireKind }`;
`authorizeRemoteAccess` refuses it.

A backend uses `RemoteAccessClient` with its own persistent credential signer. Registration returns
the WaaS credential ID that the owner authorizes; it is distinct from the signer's public address.
The backend must store the owner's returned `walletId` and `sessionId` out of band.

```typescript
import {
  EthereumPrivateKeyCredentialSigner,
  Networks,
  RemoteAccessClient,
  feeOptionSelection,
} from '@polygonlabs/oms-wallet'
import { hexToBytes } from 'viem'

const signer = new EthereumPrivateKeyCredentialSigner(
  hexToBytes(process.env.RAC_PRIVATE_KEY as `0x${string}`),
)
const remoteAccess = new RemoteAccessClient({
  publishableKey: process.env.OMS_PUBLISHABLE_KEY!,
  credentialSigner: signer,
})

const registered = await remoteAccess.registerCredential({
  lifetimeSeconds: 7 * 24 * 60 * 60,
  metadata: {
    appName: 'Example admin',
    appUrl: 'https://admin.example',
    appLogoUrl: '',
    custom: {},
  },
})

// Send registered.credentialId to the owner, then receive and persist the
// walletId and sessionId returned by authorizeRemoteAccess.
// These reads are scoped by the backend credential: one RAC can only see
// sessions that owners authorized for that RAC.
const sessions = await remoteAccess.listSessions()
for await (const page of remoteAccess.listSessionPages({ pageSize: 25 })) {
  console.log(page.sessions)
}
const sessionDetails = await remoteAccess.getSession({ sessionId })
const usage = await remoteAccess.getSessionUsage({ sessionId, network: Networks.amoy })

const prepared = await remoteAccess.prepareTransaction({
  walletId,
  sessionId,
  network: Networks.amoy,
  to: '0x1111111111111111111111111111111111111111',
  value: 1_000_000_000_000_000n,
})

const feeOption = prepared.sponsored ? undefined : prepared.feeOptions[0]
if (!prepared.sponsored && !feeOption) throw new Error('No fee option available')

await remoteAccess.executeTransaction({
  txnId: prepared.txnId,
  feeOption: feeOption ? feeOptionSelection(feeOption, 0) : undefined,
})

const status = await remoteAccess.getTransactionStatus({ txnId: prepared.txnId })

// Under a typedDataSign grant: every signature counts against the grant's uses.
const signature = await remoteAccess.signTypedData({
  walletId,
  sessionId,
  network: Networks.amoy,
  typedData,
})
```

The signer must allocate strictly increasing nonces across concurrent backend instances. A
long-running single process can reuse `EthereumPrivateKeyCredentialSigner`; distributed runtimes
should wrap `CredentialSigner` with a shared atomic nonce store. The
[`examples/smart-session`](../../examples/smart-session) Cloudflare example uses D1 for this.

## Examples

Runnable examples live in the
[repository](https://github.com/0xPolygon/oms-wallet-typescript-sdk/tree/master/examples):

| Example | What it shows | Live demo |
|---|---|---|
| [`react`](https://github.com/0xPolygon/oms-wallet-typescript-sdk/tree/master/examples/react) | Email, Google, and Apple sign-in, guest sign-in, Sign in with X (local dev server only), linked accounts, signing, transactions, balances, wallet management, Privy wallet import, Solana, and Tron | [Live demo](https://0xpolygon.github.io/oms-wallet-typescript-sdk/react-example/) |
| [`wagmi`](https://github.com/0xPolygon/oms-wallet-typescript-sdk/tree/master/examples/wagmi) | The wagmi connector with the MetaMask connector and the Trails widget | [Live demo](https://0xpolygon.github.io/oms-wallet-typescript-sdk/wagmi-example/) |
| [`trails-actions`](https://github.com/0xPolygon/oms-wallet-typescript-sdk/tree/master/examples/trails-actions) | Trails swap, Earn deposit, and Earn withdrawal flows | [Live demo](https://0xpolygon.github.io/oms-wallet-typescript-sdk/trails-actions-example/) |
| [`custom-google-redirect`](https://github.com/0xPolygon/oms-wallet-typescript-sdk/tree/master/examples/custom-google-redirect) | Google as a custom OIDC provider with a localhost redirect URI | Local only |
| [`custom-auth0-id-token`](https://github.com/0xPolygon/oms-wallet-typescript-sdk/tree/master/examples/custom-auth0-id-token) | Passing an Auth0-issued ID token to `signInWithOidcIdToken` | Local only |
| [`node`](https://github.com/0xPolygon/oms-wallet-typescript-sdk/tree/master/examples/node) | Email OTP sign-in and message signing from a terminal | Local only |
| [`node-contract-deploy-example`](https://github.com/0xPolygon/oms-wallet-typescript-sdk/tree/master/examples/node-contract-deploy-example) | Compiling and deploying an ERC-20 on Polygon Amoy from Node | Local only |
| [`smart-session`](https://github.com/0xPolygon/oms-wallet-typescript-sdk/tree/master/examples/smart-session) | Backend-owned RACs serving smart sessions approved by owner wallets, on a Cloudflare Worker | Local only |

See the [repository README](https://github.com/0xPolygon/oms-wallet-typescript-sdk#readme) for how
to run them.

## Extensions

`extend` returns a new `OMSWallet` with the members one or more extensions add, without changing the
original; `wallet` and `indexer` stay the same objects. Extensions cannot add `wallet`, `indexer` or
`extend`, or replace a member the wallet already has, such as one an earlier extension added. An
extension returns a plain object; its properties, getters included, become read-only members.

```typescript
import { OMSWallet } from '@polygonlabs/oms-wallet'
import { privacy } from '@polygonlabs/oms-wallet-privacy'

const oms = new OMSWallet({ publishableKey }).extend(privacy())
await oms.privacy.getRecoverableBalances()
```

An extension is a function `(oms, context) => members`. `context.signReservedMessage` signs messages
that start with `OMS Wallet reserved message:`, which `signMessage` refuses. It is available to any
code that calls `extend`, and is refused in a guest session, so it keeps those signatures from code that can only ask the wallet to
sign, such as a connected dApp, not from the app itself.

## Private send

[`@polygonlabs/oms-wallet-privacy`](https://www.npmjs.com/package/@polygonlabs/oms-wallet-privacy)
adds `oms.privacy`: send tokens so that the recipient's transfer has no on-chain link to the sender.
See its README.

## React

[`@polygonlabs/oms-wallet-react`](https://www.npmjs.com/package/@polygonlabs/oms-wallet-react) has a
provider and headless hooks for sign-in state, email sign-in, transactions and balances.

## Wagmi connector

To use OMS Wallet with [wagmi](https://wagmi.sh), install
[`@polygonlabs/oms-wallet-wagmi-connector`](https://www.npmjs.com/package/@polygonlabs/oms-wallet-wagmi-connector)
from npm. It is an ESM-only package that adapts an active Ethereum wallet from this SDK to wagmi's
connector API.

## API Reference

See [API.md](./API.md) for the full method and type reference.

## License

Apache-2.0. See [LICENSE](./LICENSE).
