---
'@polygonlabs/oms-wallet': minor
'@polygonlabs/oms-wallet-react': patch
---

A lost answer to a wallet creation or remote access authorization is no longer reported as retryable.

- `createWallet`, `claimWallet`, the wallet imports, `authorizeRemoteAccess` and the wallet a sign-in creates or claims fail with `OMS_WALLET_OUTCOME_UNCONFIRMED` (`retryable: false`) on a timeout, lost connection, redirect, HTTP 5xx or unreadable answer, and an import also on a wallet of another type. A 4xx that is not from the wallet service, as from a gateway, is a refused `OMS_REQUEST_FAILED`, `retryable` for 429. Check `listWallets` or `listAccess` before trying again. A request that provably never left stays a retryable `OMS_REQUEST_FAILED`.
- A `completeEmailAuth` that fails after the code was accepted ends the attempt; `useEmailSignIn` returns to `email` for an unconfirmed outcome.
