---
'@polygonlabs/oms-wallet': minor
---

Guest mode (WaaS v1.3.0 device sign-in): `signInAsGuest({ walletType? })` signs in with a guest key kept on the device, creating the guest wallet once and reaching it again on later sign-ins. The session renews itself with the key when its credential ends. Linking an account while signed in as a guest upgrades it: the account takes over every guest wallet and becomes the session's identity (`LinkAndSwitchAccount`). `deleteGuestAccount()` deletes the guest key and wallet IDs. New `guestCredentialSigner` option for custom signers, session auth `{ type: 'guest' }`, and error code `OMS_GUEST_WALLET_UNREACHABLE`. Guests cannot sign reserved extension messages, and `revokeAccess` without a `sessionId` refuses a guest, since revoking the guest key's own binding would lose the guest wallet.
