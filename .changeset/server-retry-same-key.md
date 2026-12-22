---
'@polygonlabs/oms-server-wallet-sdk': patch
---

A `prepare*` or `sign*` call that fails with a `retryable` error can be repeated with the same `idempotencyKey`.

Such a failure was stored as `failed`, so repeating the call returned the stored failure. The operation now stays `preparing` and the repeat asks the wallet service again.
