---
'@polygonlabs/oms-wallet': minor
'@polygonlabs/oms-wallet-react': patch
---

`sendSolanaTransfer`, `sendTronTransaction`, `callContract` and `callTronContract` take `onPrepared`, like `sendTransaction`: it is awaited with the `txnId` before anything is submitted, and throwing stops the transaction. `useSendTransaction().callContract` reports the `txnId` while pending.
