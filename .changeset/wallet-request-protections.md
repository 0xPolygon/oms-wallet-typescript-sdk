---
'@polygonlabs/oms-wallet': minor
---

- A contract call or token transfer on the active wallet's own address, including `sendTransaction` with `data`, is refused with `OMS_VALIDATION_ERROR` before any request. A plain native transfer to the wallet itself is allowed, with `data` omitted or empty; an empty `data` string is no data on EVM and Tron.
- Wallet API requests never follow redirects.
- Waiting for a transaction status is timed with a monotonic clock, so setting the device clock no longer changes it.
