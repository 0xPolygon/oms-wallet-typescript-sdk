---
'@polygonlabs/oms-wallet': patch
---

A fee option of a token whose decimals are unknown no longer shows its base units as `available`: the field is absent, and `availableRaw` still holds the balance.
