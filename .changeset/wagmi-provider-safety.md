---
'@polygonlabs/oms-wallet-wagmi-connector': patch
---

The wagmi provider no longer lets a submitted transaction look like a plain failure, or act for a wallet other than the one it checked.

- A send without a transaction hash that is not `failed` carries an `OMSWalletTransactionError` (`OMS_TRANSACTION_EXECUTION_UNCONFIRMED`, with `txnId`) in the provider error's `data`. Check the transaction's status instead of sending again.
- `eth_sendTransaction`, `personal_sign` and `eth_signTypedData_v4` are refused with code `4100` if the active wallet changes while the request is being prepared.
- `eth_signTypedData_v4` refuses typed data whose `domain.verifyingContract` is the connected account. It signs the object a JSON string parses to, and refuses a string holding a number that is not a safe integer: send such a value as a string.
- A provider requested for a specific chain answers with the chain it switched to, and reports account changes and disconnects.
