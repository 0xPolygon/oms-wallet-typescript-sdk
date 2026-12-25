---
'@polygonlabs/oms-wallet': minor
---

`getBalances` and `getTransactionHistory` report the networks that failed to answer in a new `errors` member.

Each entry is an `IndexerNetworkError` (`{ chainId, reason }`), and the list is empty when all networks answered. The balances or transactions of a listed network are missing from the result, not zero. The other networks' results are returned as before.
