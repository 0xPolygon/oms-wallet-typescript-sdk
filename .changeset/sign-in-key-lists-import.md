---
'@polygonlabs/oms-wallet': patch
---

- A session is recorded under the key that signed its sign-in request, also when the signer holds another key by the time the answer arrives.
- A wallet, access or fee option response without its list fails with `OMS_INVALID_RESPONSE`, not `OMS_VALIDATION_ERROR`.
- `importWallet` erases its copy of the private key also when no recipient key can be had.
