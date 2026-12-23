# Security model

In browsers, wallet API requests are signed with a non-extractable WebCrypto P-256 credential.
Persisted session data contains wallet and auth metadata only; the browser credential stays managed
by WebCrypto. Outside a browser, session metadata and the default signer's key are kept in memory
unless you provide a custom `StorageManager` or `credentialSigner`. Wallet API requests never follow
redirects.

## Attestation

Sign-in (email, OIDC ID token, OIDC redirect and guest), account linking, wallet import, and
listing, selecting, creating and claiming wallets verify the AWS Nitro enclave attestation the wallet
service attaches to each response
(`X-Attestation-Document`): the certificate chain, PCR0, freshness, nonce, signature and the binding
to the request and response. All of them require a `Sequence/2` attestation, which also binds the
request's signature header. The wallet service ties a new session to the credential that signed the
request, so this proves the enclave answered this client's credential and not one a relay put in its
place.

The accepted enclave measurements are managed per OMS environment. Development uses Nitro debug
mode, whose all-zero PCR0 does not identify a specific enclave image; use only disposable test keys
there. Staging and Production accept only the release measurements shipped by the SDK.

## Attestation policy

`attestationPolicy` on `OMSWallet` selects what must accept the enclave's measurement (PCR0), for
all of those alike:

| `attestationPolicy` | Accepts the enclave when |
|---|---|
| `'pinned'` (default) | its PCR0 is one of the measurements shipped by the SDK |
| `'council'` | enough of the trusted third parties whose public keys ship with the SDK signed that PCR0 for a release: two in Production, one in Staging. The wallet service returns their signatures in the `X-Attestation-Endorsement` response header |
| `'both'` | both of the above hold |

Development has no trusted third parties, and this SDK version ships no trusted third party keys
for Production or Staging either, so the `OMSWallet` constructor rejects `'council'` and `'both'`
with `OMSWalletValidationError`. They never fall back to `'pinned'`. `'pinned'` does not read the
endorsement header.

## Attestation failures

A missing, malformed, stale or untrusted attestation, or a `Sequence/1` one, fails with
`OMS_ATTESTATION_VERIFICATION_FAILED`, as does a missing, malformed or insufficiently signed
endorsement under the `'council'` and `'both'` policies. A non-2xx answer without an attestation
document, as from a server that is down, is not one: it is an `OMS_REQUEST_FAILED` with its status,
and its body is not read. Do not retry or send key material after an
attestation failure until the SDK trust policy or the backend attestation has been corrected. A
failed `CompleteAuth` check ends the email attempt, since the code may already have been used; start
sign-in again.

Wallet import reports an already-managed address as `OMS_WALLET_ADDRESS_ALREADY_IMPORTED`.

## Stored state

Completed wallet-session metadata is restored when `OMSWallet` is created, so apps keep an active
session after a refresh or restart. Pending email OTP state is kept in memory. Pending OIDC redirect
state is kept in `sessionStorage` by default. Neither is exposed through `session`.

## Reserved messages

`signMessage` refuses messages that start with `OMS Wallet reserved message:`. See
[Extensions](wallets.md#extensions).
