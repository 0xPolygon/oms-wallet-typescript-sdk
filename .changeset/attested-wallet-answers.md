---
'@polygonlabs/oms-wallet': minor
---

Listing, selecting, creating and claiming wallets verify the enclave attestation, like sign-in. An unattested or untrusted answer to `listWallets` or `useWallet` fails with `OMS_ATTESTATION_VERIFICATION_FAILED`; to `createWallet` or `claimWallet` with `OMS_WALLET_OUTCOME_UNCONFIRMED`.
