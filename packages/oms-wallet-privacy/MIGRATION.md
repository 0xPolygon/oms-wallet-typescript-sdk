# Migration Guide

This document records breaking changes and the steps to migrate between published
versions of `@polygonlabs/oms-wallet-privacy`.

## 0.6.0

The package now does private sends only. Upgrade it together with `@polygonlabs/oms-wallet` 0.6.0;
the two are released with the same version.

### Shield and unshield removed

`quoteShield`, `shield`, `quoteUnshield` and `unshield` were removed, together with the
`QuoteShieldParams`, `QuoteUnshieldParams`, `ShieldResult` and `UnshieldResult` types.
`PrivacyQuoteKind` is now only `'privateSend'`, and a quote's `to` is always set. The error code
`OMS_PRIVACY_INSUFFICIENT_BALANCE` was removed with them.

Use `quotePrivateSend` and `privateSend` to send from the wallet. To move tokens to an address the
wallet owns, send to that address.

### `getRecoverableBalances` replaces `getBalances`

There is no spendable private balance any more. `getBalances` was renamed to
`getRecoverableBalances`, `PrivateBalance` to `RecoverableBalance` and `GetPrivateBalancesParams` to
`GetRecoverableBalancesParams`. A `RecoverableBalance` has `network`, `token` and `amount`; `amount`
is what the removed `recoverable` field held, and the old spendable `amount` is gone.

```typescript
// Before
const balances = await omsWallet.privacy.getBalances()
const recoverable = balances.filter((balance) => balance.recoverable > 0n)

// After
const recoverable = await omsWallet.privacy.getRecoverableBalances()
```

`recover` is unchanged.

### Guest sessions are refused

While the active session is a guest session (`omsWallet.wallet.session.auth.type === 'guest'`),
every privacy method fails with the new `OMS_PRIVACY_GUEST_SESSION`, and the privacy keys loaded for
an earlier session are closed when a guest session starts. Link an account to the guest first; the
wallet can then use private sends.

### Guarded wallets

Wallets co-signed by a WaaS guard (WaaS v1.3.0) can use private sends. Before, setting up the
privacy keys failed for them because the wallet signature carried a second signer. The keys of
other wallets are derived as before.
