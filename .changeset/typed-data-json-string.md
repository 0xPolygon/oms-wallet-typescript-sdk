---
"@polygonlabs/oms-wallet": patch
---

Typed data is signed and verified with exact integers above 2^53.

- The wallet client and `RemoteAccessClient` send `typedData` to the wallet API as a JSON string. A `typedData` string you pass is sent as it is.
- A `typedData` object that holds `NaN`, `Infinity` or an integer number outside `Number.MAX_SAFE_INTEGER` is refused with `OMSWalletValidationError`: pass it as a `bigint` or a decimal string. The values in a JSON string are not checked.
- The wagmi connector no longer parses and re-encodes the JSON string of `eth_signTypedData_v4`, which rounded unquoted integers above 2^53.
