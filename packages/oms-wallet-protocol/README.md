# oms-wallet-protocol

WaaS wire-protocol code shared by `@polygonlabs/oms-wallet` and `@polygonlabs/oms-server-wallet-sdk`.
This package is private and never published: `pnpm --filter oms-wallet-protocol sync` copies `src/`
into `src/internal/protocol/` of both SDKs, and `codegen-drift-check` fails CI when a copy differs.

## What belongs here

Only code about how a request to WaaS, or a response from it, is built, identified or checked:

| Module | Contents |
| --- | --- |
| `attestation.ts` | AWS Nitro attestation verification, `Sequence/1` and `Sequence/2` user data, PCR0 normalisation |
| `endorsement.ts` | `X-Attestation-Endorsement` parsing and the check that enough trusted third parties signed an attested PCR0 |
| `requestSigning.ts` | Signed-request preimage, `OMS-Wallet-Signature` header, nonce rule |
| `publishableKey.ts` | Publishable key → project, API origin, stage, mode, trusted PCR0s and endorsement config |
| `addresses.ts` | Base58, Solana and Tron addresses |
| `networks.ts` | Solana and Tron network names, Tron TIP-712 chain IDs |
| `waasErrors.ts` | WaaS error codes the SDKs act on |
| `encoding.ts` | Base64, base64url, hex, constant-time compare, SHA-256 |

State, storage, sessions, retries, error classes, operation tracking, Trails and validation of
features only one SDK has stay in the SDKs. Public types stay defined in the SDKs too.

## Rules

- Edit here, then run `pnpm --filter oms-wallet-protocol sync` and commit both copies. Never edit a copy.
- Code must compile for the browser SDK's CJS (`node10`) and ESM builds and the server SDK's ESM build:
  relative imports with `.js`, no top-level `await`, no `import.meta`, Web Crypto and `fetch` only.
- Use only dependencies both SDKs declare; the sync fails otherwise.
- Keep `src/` flat: one `.ts` file per module. Import modules directly; there is no barrel file.
- Throw plain `Error`s; each SDK maps them to its own error classes.
- A change here needs a changeset naming each SDK whose behaviour changes.

## PCR0 policy

`verifyAttestationDocument` takes a `policy` for what must accept the attested PCR0:

| Policy | Accepts a PCR0 when |
| --- | --- |
| `pinned` (default) | it is in `trustedPcr0s`. The endorsement header is not read |
| `council` | `verifyAttestationEndorsement` passes: at least `threshold` distinct trusted third parties signed `waas-endorsement/1;release="<release>";pcr0="<pcr0>"` with the release named by the header and the PCR0 of the verified document |
| `both` | both hold |

The trusted third parties, the threshold and the release suffix are the stage's endorsement config,
a constant in `publishableKey.ts`. Nothing in it comes from the header, the server or a caller, and
the threshold is never worked out from the number of keys.

| Stage | Trusted third parties | Threshold | Release named by the header |
| --- | --- | --- | --- |
| Production | none yet (three planned) | 2 | `vMAJOR.MINOR.PATCH` |
| Staging | none yet (one planned) | 1 | `vMAJOR.MINOR.PATCH+next` |
| Development, local | no endorsement config | | |

The release suffix is part of the signed message, so neither Production nor Staging accepts the
other's endorsement, whoever signed it. `council` and `both` reject without a config, with a
threshold that is not an integer from 1 to the number of trusted third parties, and so with an empty
list, which is every stage today; they never fall back to `pinned`.
`tests/fixtures/endorsement-vectors.json` holds the Production and Staging cases every WaaS SDK must
accept and reject alike.

## Attestation formats

| Format | `user_data` |
| --- | --- |
| `Sequence/1` | `base64(SHA-256(METHOD + " " + PATH + "\n" + reqBody + "\n" + resBody))` |
| `Sequence/2` | `base64(SHA-256(METHOD + " " + PATH + "\n" + OMS-Wallet-Signature + "\n" + reqBody + "\n" + resBody))` |

The verifier accepts both and rejects any other version. Callers can require a minimum with
`minimumVersion`; `@polygonlabs/oms-wallet` and `@polygonlabs/oms-server-wallet` pass
`minimumVersion: 2`, so they reject `Sequence/1`.
