---
'@polygonlabs/oms-wallet-privacy': minor
---

**Breaking:** the package does private sends only. `quoteShield`, `shield`, `quoteUnshield`, `unshield` and the spendable private balance are removed; `getBalances` is renamed `getRecoverableBalances` and returns `RecoverableBalance` (`network`, `token`, `amount`). Guest sessions are refused with `OMS_PRIVACY_GUEST_SESSION`. Wallets co-signed by a WaaS v1.3.0 guard can set up privacy keys. See `MIGRATION.md`.
