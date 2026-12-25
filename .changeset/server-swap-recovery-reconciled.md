---
'@polygonlabs/oms-server-wallet-sdk': patch
---

A swap recovery leaves `attention` once a transaction that needed reconciliation settles.

`phase`, `error` and the recovery's `error` kept `RECONCILIATION_REQUIRED` while the recovery went on, and even after it completed.
