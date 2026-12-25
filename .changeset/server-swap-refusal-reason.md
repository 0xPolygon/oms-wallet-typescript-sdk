---
'@polygonlabs/oms-server-wallet-sdk': patch
---

A swap or recovery whose request the wallet service refuses reports that refusal.

A refused funding transaction was reported as `SPONSORSHIP_REQUIRED` and a refused recovery signature as `INVALID_RECOVERY`; both now end with the error the request failed with.
