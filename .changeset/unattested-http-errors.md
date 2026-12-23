---
'@polygonlabs/oms-wallet': minor
---

A non-2xx answer without an attestation document, as from a server that is down, fails with `OMS_REQUEST_FAILED`, the HTTP status and `retryable` for 429 and 5xx, instead of `OMS_ATTESTATION_VERIFICATION_FAILED`. Its body is not read.
