---
"@polygonlabs/oms-wallet": patch
---

Fixes for sign-ins and session operations that overlap.

- A sign-in or redirect start that a newer sign-in or `signOut` overtakes now rejects with `OMS_SESSION_MISSING` and changes nothing, including one started at the same time.
- A wallet switch, creation or import, an expiry read or a guest renewal that finishes late no longer overwrites a newer sign-in or restores a session signed out in another tab.
- A signed request still waiting its turn when its session ends is not sent, and is never signed with a key that replaced the one it waited for.
- A sent transaction's status is no longer looked up once its session has ended, so a later sign-in never signs that lookup. The call rejects with the `txnId`.
- A call never continues under a later sign-in, even one of the same wallet: a transaction prepared before a sign-out or new sign-in is not executed, and the call rejects with `OMS_SESSION_MISSING`.
- A session still ends at its expiry after following a wallet switch made in another tab.
- `signInWithOidcIdToken` with an invalid token or lifetime keeps the current session.
- A session whose signing key is gone no longer deletes the stored record of another sign-in.
- `signInAsGuest` works the first time after an upgraded guest signed out or its session ended, here or in another tab.
