---
'@polygonlabs/oms-wallet': minor
---

`authorizeRemoteAccess` refuses a grant field its kind does not have, such as a misspelled limit or recipient, instead of dropping it. A `NaN` or `Infinity` in a grant, in `getIdToken` custom claims or in contract call `args` is refused instead of being sent as `null`. Both fail with `OMS_VALIDATION_ERROR` naming the field, before any request.
