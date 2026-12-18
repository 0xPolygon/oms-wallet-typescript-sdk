---
'@polygonlabs/oms-wallet': minor
---

Linked accounts (WaaS v1.3.0): `listAccounts`, `startEmailLink`/`completeEmailLink`, `linkOidcIdToken`, `startOidcRedirectLink`/`completeOidcRedirectLink` and `unlinkAccount` on `omsWallet.wallet`. Link requests use the attested sign-in client. A sign-in older than 10 minutes fails with `OMS_STEP_UP_REQUIRED`. Access entries carry the accountable `identity` when WaaS reports it.
