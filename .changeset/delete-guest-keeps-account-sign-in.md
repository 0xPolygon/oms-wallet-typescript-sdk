---
"@polygonlabs/oms-wallet": patch
---

`deleteGuestAccount()` no longer drops an account sign-in that is waiting for a wallet selection.

It now signs out only a guest session, and ends a `signInAsGuest` that is still running.
