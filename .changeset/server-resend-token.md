---
'@polygonlabs/oms-server-wallet-sdk': patch
---

Resending `Execute` takes a current API access token each time, so a token the gateway refused is not sent again.
