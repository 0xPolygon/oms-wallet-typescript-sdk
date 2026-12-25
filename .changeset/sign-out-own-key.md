---
'@polygonlabs/oms-wallet': patch
---

- `signOut` deletes only the key of the session it ends, so it keeps the key of a newer sign-in made in another tab.
- `signInWithOidcRedirect` without an `assignUrl` outside a browser fails before it ends the current session.
