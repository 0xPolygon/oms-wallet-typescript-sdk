---
'@polygonlabs/oms-wallet': minor
'@polygonlabs/oms-server-wallet-sdk': minor
---

Sign-in verifies the enclave attestation on `CommitVerifier` and `CompleteAuth` and requires user-data version 2 (`Sequence/2`), which binds the request's signature header. A relay that re-signs a sign-in with its own credential now fails with `OMS_ATTESTATION_VERIFICATION_FAILED` (`ATTESTATION_FAILED` in the server wallet SDK) before a code or token is sent. Requires a WaaS release that emits `Sequence/2` attestations; sign-in fails against one that emits only `Sequence/1`. Wallet import now requires `Sequence/2` as well.
