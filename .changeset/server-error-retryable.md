---
'@polygonlabs/oms-server-wallet-sdk': minor
---

`WalletError` has `retryable`, and error messages say more.

`retryable` is `true` when the same call can be repeated safely and may succeed. `UpstreamError.message` ends with the reason the wallet service gave, and unauthorized or unverified HTTP errors report the status and what to check.
