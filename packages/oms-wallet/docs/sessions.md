# Sessions

## The client

`OMSWallet` is the root object of the SDK. It restores a saved session when it is created.

`OMSWallet` exposes two sub-clients:

| Property | Type | Description |
|---|---|---|
| `omsWallet.wallet` | `WalletClient` | Authentication, signing, and transaction submission. |
| `omsWallet.indexer` | `IndexerClient` | Read token balances and on-chain state. |

### Publishable-key routing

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

### Instances

Creating `OMSWallet` again for the same project and environment returns the same wallet whenever the instances already share their stored session: in a browser with the default storage and signer, or with the same `storage`, `credentialSigner` and `redirectAuthStorage` objects. Both instances then see the same active wallet, session, sign-out and expiry events, so React StrictMode, hot reloads and per-screen construction cannot leave copies that drift apart. A new publishable key for the same project and environment (a rotated key) keeps the session, and later requests send the new key. The most recently constructed instance's key is used by every instance of the same project that shares its session.

Instances whose session lives only in memory stay separate sessions: the defaults in Node, or instances given different storage objects, such as one per user on a server. Passing one `storage` object to a second instance with a different `credentialSigner` or `redirectAuthStorage` throws `OMSWalletValidationError`, because the two would overwrite each other's session; so does a different `attestationPolicy`, because the shared wallet has only one. Outside a browser the default signer keeps its key in memory, so instances sharing a `storage` must also share a `credentialSigner`.

Stored sessions are kept per project and wallet API origin, so several projects, or one project in several environments, can be used on one origin.

## Session state

Use `omsWallet.wallet.activeWallet` for the active wallet. It has the same shape as the entries `listWallets()` returns and is `undefined` when signed out. Narrow on `type` to get the address type for that wallet family; Ethereum addresses are typed as viem `Address`. Use `omsWallet.wallet.session` for credential expiry and structured auth metadata. It is defined exactly when `activeWallet` is.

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

To request an ID token for the session, see [Get a wallet ID token](wallets.md#get-a-wallet-id-token).

Pending email OTP and OIDC redirect state are not exposed through `session`; use the auth method results to drive pending UI.

## Lifetime and expiry

Every sign-in method persists the active wallet session in the configured SDK storage. The versioned session record is scoped to the publishable key project and API environment. A client rejects and clears a stored session when either scope differs. Browser storage defaults to `localStorage` when available; non-browser runtimes fall back to in-memory storage unless you provide a custom `StorageManager`. Browser signing defaults to a non-extractable WebCrypto P-256 credential using `ecdsa-p256-sha256`. Completed auth requests ask the wallet API for a 180-day session lifetime unless you pass a shorter one.

Pass `sessionLifetimeSeconds` to `startEmailAuth`, `signInWithOidcIdToken`, `startOidcRedirectAuth`, `completeOidcRedirectAuth`, or `signInWithOidcRedirect` to request a different session lifetime. Values must be integer seconds from `1` through `15552000` (180 days), exported as `MAX_SESSION_LIFETIME_SECONDS`; the default, also 180 days, is exported as `DEFAULT_SESSION_LIFETIME_SECONDS`. The wallet API also ends a session after 10 days without use. For OIDC redirects, values passed at start are stored with the pending redirect state and used on callback completion unless completion overrides them.

`session.expiresAt` is the current expiry, not a fixed end time. The wallet API slides it forward while the session is used, up to the lifetime requested at sign-in, and the SDK refreshes it: after restoring a stored session, after the local expiry is reached, and in the background after wallet activity. An idle session ends about 10 days after its last use, and never after the requested lifetime. When the local expiry passes, the SDK ends the session at once if its lifetime has run out; otherwise it reads the current expiry from the wallet API and the wallet API decides. Reading the expiry counts as use, so in a hidden or prerendering browser page that read waits until the page is shown; with a page open in the foreground and an accurate device clock, an ended session is noticed at its expiry (browsers delay timers in background tabs). A stored session whose saved expiry has passed may still be active on the wallet API, since requests after the SDK's last read can extend it there, so unless its lifetime has run out it is restored and the read after the restore decides whether it continues. When a read cannot reach the wallet API, the SDK keeps the session and retries the read while the page is shown, at most 15 minutes apart, until it succeeds. `credential.expiresAt` in auth results is the expiry at sign-in. When the local expiry is reached while the wallet API is unreachable, the SDK keeps the session and checks again later; protected operations then fail with the request error rather than `OMS_SESSION_EXPIRED`.

When the local expiry has passed and the wallet API confirms the session ended, the SDK makes the session inactive before protected wallet operations and throws `OMSWalletSessionError` with code `OMS_SESSION_EXPIRED`. The same happens when the wallet API reports that the session credential no longer exists or has expired, or, when the SDK checks the expiry, that the credential was revoked. It keeps the expired session metadata in storage until the app starts a new auth flow or calls `signOut()`, so the `expired` change is replayed after a page refresh.

To end the session, call:

```typescript
await omsWallet.wallet.signOut()
```

For what the app sees in each case, see the [session expiry flow](session-expiry-flow.md).

## Keep your UI in sync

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
| `signedOut` | There is no session any more and it did not expire: `signOut()`, a new sign-in started while signed in, or another tab taking over. Not necessarily the user's choice; don't redirect away from a sign-in in progress. Also reported when a pending wallet selection ends this way |
| `expired` | The session expired, or the wallet API no longer accepts it |

A listener added while signed out first receives the last `expired` change, if a session expired
since the last sign-in or sign-out, for example while the page was closed. Each new listener
receives it, so keep one app-level listener and keep the prompt as state.

In React, `useOMSWallet` of [`@polygonlabs/oms-wallet-react`](../../oms-wallet-react/README.md) does this. Without it, use
`useSyncExternalStore`; the getters return the same object until something changes:

```typescript
import { useCallback, useSyncExternalStore } from 'react'
import type { WalletClient } from '@polygonlabs/oms-wallet'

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

## Custom storage and signing

The default storage backend is browser `localStorage` when available, otherwise in-memory storage for wallet metadata only. The default browser signer stores its non-extractable key reference separately through WebCrypto-compatible browser storage. Provide a custom `StorageManager` when Node.js, tests, or another custom runtime needs persistence:

```typescript
import { MemoryStorageManager, OMSWallet } from '@polygonlabs/oms-wallet'

const omsWallet = new OMSWallet({
  publishableKey: 'your-publishable-key',
  storage: new MemoryStorageManager(),
})
```

OIDC redirect auth uses separate transient storage for verifier/state data. In browsers it defaults to `sessionStorage`; pass `redirectAuthStorage` to override it. Final wallet session metadata continues to use the configured `storage`.
