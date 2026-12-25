---
'@polygonlabs/oms-server-wallet-sdk': patch
---

Expired recovery reviews that were never confirmed no longer use up a swap's recovery limit.

After 100 of them, `swaps.prepareRecovery` returned `RECOVERY_LIMIT` for good.
