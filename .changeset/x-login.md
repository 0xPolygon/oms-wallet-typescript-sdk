---
'@polygonlabs/oms-wallet': minor
---

Sign in with X through `xOAuthProvider({ clientId, providerRedirectUri })` and the OIDC redirect methods. `CustomOidcProviderConfig` gains `identityType: 'oauth2'` for OAuth 2.0 providers without ID tokens, and `OMSWalletSessionAuth` gains the `oauth2` variant, whose `email` may be `undefined`. Needs WaaS v1.3.0.
