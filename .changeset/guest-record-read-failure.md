---
"@polygonlabs/oms-wallet": patch
---

`signInAsGuest` fails with `OMSWalletStorageError` when the stored guest wallet IDs cannot be read, instead of signing in as if there were none.
