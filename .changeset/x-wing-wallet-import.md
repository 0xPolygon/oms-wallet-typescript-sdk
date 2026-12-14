---
'@polygonlabs/oms-wallet': minor
---

`importWallet` seals the private key with HPKE X-Wing (ML-KEM-768 with X25519) and AES-256-GCM instead of DHKEM(P-256), and fails rather than falling back if WaaS refuses that suite. Needs WaaS v1.3.0. `WalletImportCipherSuite` gains `MlKem768X25519Sha256Aes256Gcm` and `MlKem768X25519Sha256ChaCha20Poly1305` for `getWalletImportRecipientKey` and `importEncryptedWallet`; for them the recipient `publicKey` is the raw 1,216-byte X-Wing key. Adds the `@hpke/hybridkem-x-wing` dependency, loaded only when importing.
