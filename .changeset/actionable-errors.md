---
'@polygonlabs/oms-wallet': minor
'@polygonlabs/oms-wallet-privacy': patch
'@polygonlabs/oms-wallet-wagmi-connector': patch
---

Errors say what to do next.

- `message` ends with the service's reason when it gives one, and a 401 that is not about the session says to check the publishable key and the page's allowed origins. Messages for an invalid publishable key, a missing session or email sign-in, an unattested HTTP error, an unreadable redirect `state` and an unreadable 5xx name the cause and the next step.
- New error codes `OMS_CODE_INCORRECT`, `OMS_CODE_EXPIRED`, `OMS_SIGN_IN_CANCELLED` and `OMS_FEE_OPTION_NOT_SELECTED`.
- A `network` without a valid chain ID (pass a `Networks` entry), a `value` that is not a `bigint` and a malformed EVM `walletAddress` (indexer reads and signature checks) are refused with `OMS_VALIDATION_ERROR` before any request.
- The most recently constructed `OMSWallet`'s publishable key is used by every instance of the same project that shares its session.
