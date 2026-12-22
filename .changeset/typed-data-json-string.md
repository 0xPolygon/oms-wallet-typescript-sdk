---
"@polygonlabs/oms-wallet": patch
---

Typed data is signed and verified with exact integers above 2^53.

- The wallet client and `RemoteAccessClient` send `typedData` to the wallet API as a JSON string. A `typedData` string you pass is sent as it is.
- The wagmi connector no longer parses and re-encodes the JSON string of `eth_signTypedData_v4`, which rounded unquoted integers above 2^53.
