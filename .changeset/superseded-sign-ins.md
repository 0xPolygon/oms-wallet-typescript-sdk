---
"@polygonlabs/oms-wallet": patch
---

Fixes for sign-ins and session operations that overlap.

- A sign-in or redirect start that a newer sign-in or `signOut` overtakes now rejects with `OMS_SESSION_MISSING` and changes nothing, including one started at the same time.
- A wallet switch, creation or import, an expiry read or a guest renewal that finishes late no longer overwrites a newer sign-in or restores a session signed out in another tab.
- A signed request still waiting its turn when its session ends is not sent, and is never signed with a key that replaced the one it waited for.
- A session still ends at its expiry after following a wallet switch made in another tab.
- `signInWithOidcIdToken` with an invalid token or lifetime keeps the current session.
