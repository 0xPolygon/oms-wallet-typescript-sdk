---
'@polygonlabs/oms-wallet-react': patch
---

`dismissRedirect` called while a redirect sign-in is still completing no longer reports `signedOut`; the status stays `loading`.
