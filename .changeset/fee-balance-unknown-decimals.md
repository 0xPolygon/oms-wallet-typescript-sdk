---
'@polygonlabs/oms-wallet': patch
---

A fee option of a token whose decimals are unknown, or whose balance cannot be formatted, no longer shows base units as `available`: the field is absent, and `availableRaw` still holds the balance.
