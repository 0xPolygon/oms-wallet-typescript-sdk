---
'@polygonlabs/oms-server-wallet-sdk': patch
---

A wallet with its own store can clear its copy of a swap recovery that another one ended.

`swaps.resolveReconciliation` returned `NOT_FOUND` for it, and EVM debits on that chain stayed `DEBIT_PENDING`.
