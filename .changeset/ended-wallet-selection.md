---
'@polygonlabs/oms-wallet': patch
'@polygonlabs/oms-wallet-react': patch
---

The end of a pending wallet selection by `signOut` or a new sign-in is reported as `signedOut`, and `useOMSWallet` then drops `pendingWalletSelection`.
