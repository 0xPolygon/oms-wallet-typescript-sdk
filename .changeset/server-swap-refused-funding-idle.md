---
'@polygonlabs/oms-server-wallet-sdk': patch
---

A swap whose funding was refused before sending is no longer polled.

It keeps `phase: 'attention'` and `error: 'FUNDING_FAILED'`, and its `nextAt` becomes `null`.
