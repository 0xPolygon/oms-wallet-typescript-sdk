---
"@polygonlabs/oms-wallet": patch
---

A wallet switch during a wallet call no longer makes it use the new wallet.

`callContract`, `sendSolanaTransfer`, `sendTronTransaction`, `callTronContract`, `signSolanaMessage`, `signTronMessage`, `signTronTypedData`, `authorizeRemoteAccess`, `revokeAccess`, `unlinkAccount`, `getIdToken`, `startEmailLink`, `linkOidcIdToken` and `startOidcRedirectLink` now work like `sendTransaction`:

- They act for the wallet active when they are called, and fail with `OMSWalletSessionError` if another wallet is active by the time they would send a request.
- They use the arguments they were called with. Changing the params object afterwards has no effect.
- Solana and Tron fee options show the balances of that wallet.

A send stopped before Execute reports its own method as `error.operation`, not `wallet.sendTransaction`.
