---
"@polygonlabs/oms-wallet": patch
---

Invalid `statusPolling` options now fail every send before anything is prepared, as `sendTransaction` does.
