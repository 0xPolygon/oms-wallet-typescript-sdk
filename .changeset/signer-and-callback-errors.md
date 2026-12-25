---
'@polygonlabs/oms-wallet': patch
---

- A credential signer that throws while reading, creating, using or deleting its key fails the call with `OMS_STORAGE_ERROR`, not with a validation or request error. This includes a key that cannot be deleted on sign-out.
- Whatever an app callback (`onPrepared`, `selectFeeOption`, `assignUrl`, `replaceUrl`) throws is reported as `OMS_VALIDATION_ERROR` with the thrown value as `cause`, also when it carries an HTTP `status`.
