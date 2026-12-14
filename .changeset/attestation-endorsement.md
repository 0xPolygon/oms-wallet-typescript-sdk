---
'@polygonlabs/oms-wallet': minor
---

`OMSWallet` accepts an `attestationPolicy` that selects what must accept the enclave measurement (PCR0) during sign-in and wallet import.

- `'pinned'`, the default, is unchanged: the PCR0 must be one of the measurements shipped by the SDK.
- `'council'` instead requires enough of the trusted third parties whose public keys ship with the SDK to have signed that PCR0 for a release: two in Production, one in Staging. WaaS returns the signatures in the `X-Attestation-Endorsement` response header, which a cross-origin deployment must list in `Access-Control-Expose-Headers`.
- `'both'` requires each of the above.

Development has no trusted third parties, and this version ships no trusted third party keys for Production or Staging either, so the `OMSWallet` constructor rejects `'council'` and `'both'` with `OMSWalletValidationError`; they never fall back to `'pinned'`. Keep the default until a release ships the keys. The new `OMSWalletAttestationPolicy` type names the three values.
