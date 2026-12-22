# Contributing

## Prerequisites

- Node.js 22 (see `.nvmrc`)
- pnpm 11.1.3, the version in `package.json#packageManager`

## Setup and checks

```bash
pnpm install --frozen-lockfile
pnpm lint && pnpm test && pnpm build
```

Run these from the repository root.

| Command | What it does |
|---|---|
| `pnpm lint` | ESLint, markdownlint, Prettier and typecheck |
| `pnpm typecheck` | `tsc -b` across the packages |
| `pnpm test` | Release-script tests and every workspace package's tests |
| `pnpm build` | Builds the packages and all examples |
| `pnpm check:exports` | Runs publint on the published packages |

For one package, use `pnpm --filter <package> <script>`, for example
`pnpm --filter @polygonlabs/oms-wallet-wagmi-connector test`.

The server SDK also has its own gates:

```bash
pnpm --filter @polygonlabs/oms-server-wallet-sdk test:coverage
pnpm --filter @polygonlabs/oms-server-wallet-sdk test:package
pnpm --filter @polygonlabs/oms-server-wallet-sdk check:api
```

## Repository

This is a pnpm workspace with a private root. The published packages live in `packages/` and runnable
demos in `examples/`, which consume the packages as an external app would. The private
`packages/oms-wallet-protocol` holds the wire-protocol code (attestation, request signing,
publishable keys, addresses) that `pnpm --filter oms-wallet-protocol sync` copies into both SDKs.

Workspace packages resolve each other from source through the `@polygonlabs/source` export
condition, so nothing needs to be built before its consumers, examples included.

## Making changes

- Follow [AGENTS.md](AGENTS.md): layout, TypeScript setup, public API rules and branch names.
- Add or update tests for behavior changes. See [TESTING.md](TESTING.md).
- Every change to a workspace package needs a changeset in the same commit
  (`pnpm exec changeset`, or `pnpm exec changeset add --empty` when nothing is released). CI
  enforces it.
- Releases are staged by CI and approved by a maintainer. Never publish from a local machine. See
  [PUBLISHING.md](PUBLISHING.md).

## Security

Do not commit secrets or `.env.local` files. Report security issues privately, as described in
[SECURITY.md](SECURITY.md).
