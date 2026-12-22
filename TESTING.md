# TESTING.md

How testing works in this repo. `AGENTS.md` points here so agents know how to verify changes.

> The SDK lives in `packages/oms-wallet`. Paths below (`tests/`, `type-tests/`, `src/`) are relative
> to that package, and SDK-scoped scripts (`test`, `test:types`, `test:watch`, `check:public-api`,
> `generate:api`, `check:api`) run either from inside `packages/oms-wallet` or from the repo root with
> `pnpm --filter @polygonlabs/oms-wallet <script>`. The root `pnpm test` runs the release-helper unit
> tests, then every workspace package's `test` script (SDK, connector, smart-session example, Privy
> import Worker).

## Frameworks & tools

- **Test runner:** [Vitest](https://vitest.dev/) v4+
- **Type tests:** `tsc --noEmit` via `test:types` (compile-time API assertions in `type-tests/`)
- **Packaged API check:** TypeScript AST comparison of built declarations with a committed public API baseline
- **No coverage enforcement** currently — focus is on behavioral correctness
- **Environment:** `dotenv` loaded via `vitest.config.ts`; tests run serially (`fileParallelism: false`)

## Unit tests

- **Scope:** SDK behavior against an in-memory WaaS (`tests/fixtures/fakeWaas.ts`) and other stubbed
  network boundaries. Tests assert public wallet/indexer
  behavior, request payloads, error mapping, OIDC state handling, pagination, transaction status,
  and type-level API contracts — not internal implementation details.
- **Location:** `tests/**/*.test.ts` (shared helpers live in `tests/fixtures/` and are not collected as tests)
- **Run:** `pnpm --filter @polygonlabs/oms-wallet exec vitest run` (or `pnpm --filter @polygonlabs/oms-wallet test`, which runs this then the type tests)
- **Package tests:** `packages/oms-wallet-wagmi-connector/tests/**/*.ts` run from that package with
  `pnpm --filter @polygonlabs/oms-wallet-wagmi-connector test`
- **React hooks:** `packages/oms-wallet-react/tests/**/*.test.ts` run in jsdom against a fake of the
  public core interface (`tests/fake.ts`) with `pnpm --filter @polygonlabs/oms-wallet-react test`
- **Server SDK:** `packages/oms-server-wallet/tests/**/*.test.ts` run with
  `pnpm --filter @polygonlabs/oms-server-wallet-sdk test`; `test:coverage` enforces its coverage
  thresholds and `test:package` installs the packed archive into a clean consumer. `test:live` is a
  manual, funded acceptance run against Solana devnet and Tron Nile, never part of CI.
- **Protocol package:** `packages/oms-wallet-protocol/tests/**/*.test.ts` cover the shared WaaS
  protocol code once (attestation `Sequence/1` and `Sequence/2`, endorsements, request signing, publishable keys,
  addresses) with `pnpm --filter oms-wallet-protocol test`. The SDK suites test the copies only
  through their public behaviour.
- **Release helpers:** `scripts/release-common.test.mjs` and `scripts/prepare-npm-snapshot.test.mjs`
  use Node's built-in test runner to validate fixed-group and independent-package, artifact
  (SHA-512, packed manifest, listed files) and snapshot-tag safeguards without contacting npm
- **API docs generator:** `packages/oms-wallet/scripts/generate-api-docs.test.cjs` covers the
  generator that produces `API.md`; run it with
  `pnpm --filter @polygonlabs/oms-wallet test:api-generator`

## Integration / type tests

- **Scope:** Compile-time API contract tests — verify that exported TypeScript types match
  expected shapes. These catch public API regressions that runtime tests cannot.
- **Location:** `type-tests/oidcProviderTypes.ts`
- **Run:** `pnpm --filter @polygonlabs/oms-wallet test:types`
- **Note:** A few existing tests in `tests/` seed private wallet state via `(wallet as any)` to
  exercise established session fixtures. Use public methods or small fixtures for new coverage.

## When to run what

| Scenario | Command |
|---|---|
| Any change inside a workspace package | `pnpm exec changeset` (or `--empty` if non-shippable) |
| Verifying a release-affecting change | `pnpm lint && pnpm test && pnpm build && pnpm check:exports` |
| Changed staged-publishing logic | `pnpm test:release` plus a local `pnpm pack` manifest inspection |
| Changed SDK behavior | `pnpm --filter @polygonlabs/oms-wallet exec vitest run` |
| Changed React hooks | `pnpm --filter @polygonlabs/oms-wallet-react test` |
| Changed React hooks types/build | `pnpm --filter @polygonlabs/oms-wallet-react check:api` |
| Changed wagmi connector behavior | `pnpm --filter @polygonlabs/oms-wallet-wagmi-connector test` |
| Changed wagmi connector types/build | `pnpm --filter @polygonlabs/oms-wallet-wagmi-connector build` |
| Changed React example | `pnpm build:example` |
| Changed Trails Actions example | `pnpm build:trails-actions-example` |
| Changed wagmi React example | `pnpm build:wagmi-example` |
| Changed Node example | `pnpm build:node-example` |
| Changed Node contract deploy example | `pnpm build:node-contract-deploy-example` |
| Changed public types / `src/index.ts` | `pnpm --filter @polygonlabs/oms-wallet test:types` |
| Changed built declarations or package exports | `pnpm build && pnpm --filter @polygonlabs/oms-wallet check:public-api` |
| Changed public API (regenerate `API.md`) | `pnpm --filter @polygonlabs/oms-wallet generate:api` |
| Verify `API.md` and the public API baseline are current | `pnpm --filter @polygonlabs/oms-wallet check:api` |
| Changed the API docs generator | `pnpm --filter @polygonlabs/oms-wallet test:api-generator` |
| Full pre-handoff check | `pnpm typecheck && pnpm test` |
| Watch mode during development | `pnpm --filter @polygonlabs/oms-wallet test:watch` |
| High-risk paths (auth, signing, tx, storage) | Add a focused regression test, then `pnpm test` |

## Conventions

- Test filenames should make their public behavior area clear. Broad clients may be split across focused files such as `walletSession.test.ts`, `walletTransactions.test.ts`, `walletSigning.test.ts`, and `walletAccess.test.ts`.
- Bug fixes should include a regression test that would have caught the bug
- Do not add tests that assert private implementation — test the externally visible promise
- Network boundaries are stubbed; don't require live secrets for `pnpm test`

### Public error contract tests

- Use `docs/error-contracts.md` as the audit matrix for public SDK/connector error surfaces,
  recovery semantics, `upstreamError` expectations, and owning tests.
- Exercise real public runtime APIs such as `omsWallet.wallet.*`, `omsWallet.indexer.*`, exported storage
  managers, signers, or wagmi connector/provider methods.
- Do not snapshot manually constructed `OMSWalletError` subclasses unless the error class or helper
  is the unit under test.
- Mock only external boundaries: `fetch`, browser globals, storage availability, signer behavior,
  timers, or backend responses.
- Snapshot only stable public fields: `name`, `code`, `operation`, `message`, `status`,
  `retryable`, `txnId`, and `upstreamError`.
- Do not snapshot `stack`, raw `cause`, generated WebRPC internals, request headers, timestamps,
  or full backend payloads.
- Keep backend/upstream mapping tests representative rather than exhaustive per method; cover
  each transport family through real public calls.
- Include `upstreamError` only when the tested path truthfully crosses a remote service or
  transport boundary; SDK-local failures should assert no `upstreamError`.
- Snapshot changes are not automatically regressions. Decide whether the new error shape is the
  intended public contract: if correct, update the snapshot and any related docs/type tests; if
  accidental, fix the implementation. Never update snapshots blindly.
- Treat `code` and `operation` as stronger contract fields than `message`. Message changes are
  allowed when intentional, but they should be reviewed as user-visible API/UX changes.
- `upstreamError` is normalized diagnostic detail from a remote OMS service response or transport
  failure. Application logic should usually branch on the SDK-level `code`.
- `retryable` describes the failed SDK operation, not the whole user intent. A retryable status
  lookup failure does not mean a transaction write should be blindly resent.

## Execution summary

| Goal | Command |
|---|---|
| Run SDK unit tests | `pnpm --filter @polygonlabs/oms-wallet exec vitest run` |
| Run type tests | `pnpm --filter @polygonlabs/oms-wallet test:types` |
| Run everything | `pnpm test` |
| Run release-helper tests | `pnpm test:release` |
| Typecheck (no emit) | `pnpm typecheck` |
| Check packaged declarations | `pnpm --filter @polygonlabs/oms-wallet check:public-api` |
| Regenerate `API.md` | `pnpm --filter @polygonlabs/oms-wallet generate:api` |
| Check `API.md` and baseline | `pnpm --filter @polygonlabs/oms-wallet check:api` |
| Test the API docs generator | `pnpm --filter @polygonlabs/oms-wallet test:api-generator` |
| Watch mode | `pnpm --filter @polygonlabs/oms-wallet test:watch` |
