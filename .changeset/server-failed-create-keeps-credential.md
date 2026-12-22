---
'@polygonlabs/oms-server-wallet-sdk': patch
---

A failed wallet creation for one family no longer voids prepared transactions of another.

The SDK signed in again after such a failure, so executing an already prepared transaction returned `CREDENTIAL_CHANGED`.
