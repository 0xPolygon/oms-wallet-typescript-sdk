# Sign-in

OMS Wallet supports email one-time codes, OIDC ID tokens, OIDC redirects, X (OAuth 2.0) redirects and
[guest sign-in](#guest-sessions). Session storage, lifetime and sign-out are in [Sessions](sessions.md).

## Email one-time code

Email OTP is a two-step flow:

1. **`startEmailAuth({ email, sessionLifetimeSeconds? })`**: validates the requested session lifetime, clears any active session, and sends a one-time code to the user's inbox.
2. **`completeEmailAuth({ code })`**: verifies the code, then automatically selects a wallet of the requested type (see [Automatic wallet selection](#automatic-wallet-selection)). Returns `{ wallet, wallets, claimableWallets, credential }`.

## Automatic wallet selection

Every completed sign-in (email OTP, OIDC ID token, OIDC redirect) with the default automatic wallet
selection activates a wallet of the requested `walletType` (Ethereum by default) in this order:

1. The first wallet of that type the user already owns.
2. Otherwise, a claimable wallet of that type: the SDK claims it and activates it.
3. Otherwise, a newly created wallet.

If the claim fails, the sign-in fails; the SDK does not fall back to creating a wallet.

## Manual wallet selection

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

OIDC sign-in takes the same `walletSelection` option.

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

## OIDC ID token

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

## OIDC redirect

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
For custom providers, see [Custom OIDC providers](#custom-oidc-providers).

## Custom OIDC providers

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

## Sign in with X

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
email. Set `identityType: 'oauth2'` on a `CustomOidcProviderConfig` for another provider the wallet service
supports this way.

## Guest sessions

A guest signs in with a key kept on this device, without an email or provider account. The project
needs device sign-in enabled (the dashboard has no switch for it); otherwise sign-in fails with
`OMS_REQUEST_FAILED` and `upstreamError.name` `'AuthMethodUnavailable'`. The first sign-in creates the guest wallet; later sign-ins with the
same key reach it again, also after sign-out. One guest wallet per wallet type.

```typescript
const { wallet } = await omsWallet.wallet.signInAsGuest()
omsWallet.wallet.session?.auth // { type: 'guest', email: undefined }
```

When the guest's credential ends, the SDK signs in again with the guest key and the session
continues; the request the wallet service rejected fails with its request error, so retry it. If signing in again
fails, for example on a network error, the session ends with `expired` like any other, and the guest
key stays, so `signInAsGuest` returns to the same wallet. Losing the key (clearing browser data,
another browser or device) loses a guest wallet that was not upgraded. A browser can also delete
site data by itself: Safari does after 7 days of use without a
visit to the site. Ask guests
to link an account before they hold funds; `navigator.storage.persist()` asks the browser to keep
the data, which some browsers show as a prompt.

To keep the wallet, link an account with `startEmailLink`/`completeEmailLink`, `linkOidcIdToken`
or `startOidcRedirectLink`/`completeOidcRedirectLink`. For a guest the link adds the account to
every wallet the guest owns when the link completes, including ones it created or imported,
replaces the guest on them, and switches the session to that account. A `signInAsGuest` called while
a link completes waits for it. If one of those wallets cannot be reached, the link fails and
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

`signInAsGuest`, and linking from a guest session, fail with `OMS_GUEST_WALLET_UNREACHABLE` when the wallet service
reports that the key no longer owns the guest wallet. An account may own it already, so offer
account sign-in first; `deleteGuestAccount` starts over as a new guest. The SDK never creates a
replacement wallet. Other failures, such as a network error, fail as usual and leave the guest key
in place; retry the call.

## Linked accounts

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

Completing a link fails with `OMS_SESSION_MISSING` if another wallet than the one it was started
for is active. The signed-in identity stays signed in after linking. It cannot unlink itself. Unlinking stops an
identity from signing in to the wallet again, but a sign-in of it already under way keeps working
until it ends: to cut it off, unlink first, then revoke each `listAccess()` entry whose `identity`
is the unlinked one.
