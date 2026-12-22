---
'@polygonlabs/oms-wallet': minor
---

EVM addresses with a wrong EIP-55 checksum are refused before anything is sent or signed.

This covers the recipient and contract of Ethereum sends and contract calls (also on `RemoteAccessClient`), `address` arguments of contract calls, `authorizeRemoteAccess` grants, and the `to` and `token` of `oms.privacy`. A mixed-case address has to match its checksum; all-lowercase and all-uppercase addresses are accepted. The error is `OMSWalletValidationError` (`OMS_PRIVACY_INVALID_PARAMS` in `oms.privacy`).
