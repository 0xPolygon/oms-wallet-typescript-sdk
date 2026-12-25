---
'@polygonlabs/oms-wallet-react': patch
---

`useOMSWallet` drops `pendingWalletSelection` when choosing from it fails because its session ended, for example after `signOut` or a new sign-in.
