---
'@polygonlabs/oms-wallet': minor
'@polygonlabs/oms-server-wallet-sdk': minor
---

Execute, `PreconditionFailed` and guard handling for WaaS v1.3.0.

- New error codes `OMS_GUARD_REJECTED` and `OMS_GUARD_UNAVAILABLE` (retryable) for a wallet's guard co-signer, on prepare, sign and Execute. A first Execute refused by the guard is final and has no `txnId`; before, `GuardUnavailable` was resent and reported as unconfirmed.
- `RemoteAccessClient.executeTransaction` sends Execute again with the same `txnId` while the outcome is unknown, like the owner's send methods, and reports `OMS_TRANSACTION_EXECUTION_UNCONFIRMED` with `txnId` when it stays unknown. An Execute refused because the credential expired or was revoked is a request error with no `txnId`: nothing was submitted.
- A `PreconditionFailed` (7206) that remains after the SDK's resends is now `retryable: true`; resends wait 100 and 200 ms. `createWallet`, `claimWallet` and wallet import are not resent on 7206, because WaaS may already have stored the wallet: they fail with the new `OMS_WALLET_OUTCOME_UNCONFIRMED`.
- Server wallet SDK: Execute is sent again with the same `txnId`, up to three times, after `TransactionBroadcastFailed` (7311) or no verified answer, before an operation is recorded as `SUBMISSION_UNCERTAIN`. A refusal after an earlier send no longer counts as proof that nothing was sent. `GuardRejected` and `GuardUnavailable` on Execute record `EXECUTE_REFUSED`. A `PreconditionFailed` answer to `CreateWallet` now re-checks the wallet list instead of counting as proof that nothing was created. Every WaaS response must carry a `Sequence/2` attestation.
- Removed the fallback for wallet APIs without `GetCredential` (before WaaS v1.2.0). A `WebrpcBadRoute` answer to the expiry read now keeps the session and retries the read, as for an unreachable wallet API.
