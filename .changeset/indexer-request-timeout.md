---
"@polygonlabs/oms-wallet": patch
---

Indexer requests fail after 30 seconds instead of waiting without limit.

The balance and history methods of `oms.indexer` reject with a retryable `OMSWalletRequestError`. A fee option lookup that times out shows the options without balances.
