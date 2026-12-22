---
"@polygonlabs/oms-server-wallet-sdk": patch
---

`swaps.tick` rejects a `limit` that is not an integer, such as `NaN` or `2.5`, with `INVALID_PAGE`.
