---
'@polygonlabs/oms-wallet': minor
'@polygonlabs/oms-server-wallet-sdk': minor
---

Targets WaaS v1.3.0.

- The SDKs trust only the v1.3.0 enclave measurements (PCR0) for Production and Staging. Earlier releases emit only `Sequence/1` attestations, which sign-in no longer accepts.
- **Breaking:** a `nativeTransfer` grant's `to` is optional and may be a list of recipients that share one native budget; omitted, the session may send to any recipient. `authorizeRemoteAccess` still accepts a single address. Sessions read back carry `to` as a list.
- New `contractCall` grants pin one contract method by ABI signature, with optional constraints on `address`, `bool`, `bytes32` and `uintN` parameters.
- New `typedDataSign` grants authorize EIP-712 signing for a pinned domain, with optional field constraints, a lifetime `maxUses` and usage windows. Session usage reports `uses` and the current `window`.
- A grant kind the SDK does not know is read as `{ kind: 'unknown', wireKind }` instead of failing the whole `listAccess`, `getRemoteAccessSession` or usage read.
