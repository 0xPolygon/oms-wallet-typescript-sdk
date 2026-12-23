---
'@polygonlabs/oms-wallet': minor
---

Linked accounts (WaaS v1.3.0): `listAccounts`, `startEmailLink`/`completeEmailLink`, `linkOidcIdToken`, `startOidcRedirectLink`/`completeOidcRedirectLink` and `unlinkAccount` on `omsWallet.wallet`. Link requests use the attested sign-in client. Completing a link fails if the active wallet is not the one it was started for. A sign-in older than 10 minutes fails with `OMS_STEP_UP_REQUIRED`. Access entries carry the accountable `identity` when WaaS reports it.
