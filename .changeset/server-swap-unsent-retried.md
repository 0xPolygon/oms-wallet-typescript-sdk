---
'@polygonlabs/oms-server-wallet-sdk': patch
---

A swap transaction that fails before it is sent is sent on a later tick.

If the API token exchange or the wallet store failed at that moment, the swap was left `submitting` without ever sending, and ended in `RECONCILIATION_REQUIRED` with its chain held.
