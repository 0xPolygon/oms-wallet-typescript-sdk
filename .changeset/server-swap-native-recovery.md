---
'@polygonlabs/oms-server-wallet-sdk': patch
---

A native swap recovery is verified even when its intent address receives funds again afterwards.

Balances are read at the block of the recovery transaction. Before, such a refill left the recovery pending for good and its chain held.
