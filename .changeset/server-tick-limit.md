---
"@polygonlabs/oms-server-wallet-sdk": patch
---

`swaps.tick` rejects a `limit` that is not an integer from 1 to 10, such as `NaN`, `2.5`, `0` or `11`, with `INVALID_PAGE` instead of clamping it.
