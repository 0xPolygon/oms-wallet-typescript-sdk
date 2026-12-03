---
'@polygonlabs/oms-wallet': minor
---

`OMSWallet` accepts an `attestationPolicy` that selects what must accept the enclave measurement (PCR0) during wallet import.

- `'pinned'`, the default, is unchanged: the PCR0 must be one of the measurements shipped by the SDK.
- `'council'` instead requires at least two of the trusted third parties whose public keys ship with the SDK to have signed that PCR0 for a release. WaaS returns the signatures in the `X-Attestation-Endorsement` response header, which a cross-origin deployment must list in `Access-Control-Expose-Headers`.
- `'both'` requires each of the above.

This version ships no trusted third party keys for any environment, so `'council'` and `'both'` fail every wallet import with `OMS_ATTESTATION_VERIFICATION_FAILED`; they never fall back to `'pinned'`. Keep the default until a release ships the keys. The new `OMSWalletAttestationPolicy` type names the three values.
