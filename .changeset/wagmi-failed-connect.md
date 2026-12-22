---
'@polygonlabs/oms-wallet-wagmi-connector': patch
---

A `connect` that fails, for a chain wagmi or OMS Wallet does not support or without a session, no longer leaves the connector authorized, so `reconnect` does not connect it later.
