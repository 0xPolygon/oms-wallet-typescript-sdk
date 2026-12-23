---
'@polygonlabs/oms-server-wallet-sdk': patch
---

`getEvmBalances` handles partial and malformed input without failing the wrong way.

- A network that answers with `errorReason` and `results: null` no longer fails the whole read, and rows such a network still returns are kept. The network is listed in `errors` either way.
- A malformed token contract address is reported as `INVALID_RESPONSE`, and `chainIds` that is not an array as `UNSUPPORTED_CHAIN`, instead of errors that are not a `WalletError`.
