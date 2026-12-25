# Publishing

> **Publishing is CI-only. Never publish or stage from a local machine.** Do not run
> `changeset version`, `changeset publish`, `npm publish`, `npm stage publish`, `pnpm publish`, or
> the internal release scripts (`scripts/pack-npm-packages.mjs`, `scripts/stage-npm-packages.mjs`) yourself. A local release bypasses the signed release
> commit and npm OIDC trusted publishing. Your job as a contributor is to land a changeset (see
> "Day-to-day") and let CI prepare the release; an npm maintainer performs the final 2FA approval.

Releases are driven by [changesets](https://github.com/changesets/changesets). The SDK
(`@polygonlabs/oms-wallet`), the React hooks (`@polygonlabs/oms-wallet-react`), the wagmi connector
(`@polygonlabs/oms-wallet-wagmi-connector`) and the privacy extension
(`@polygonlabs/oms-wallet-privacy`) release **in lockstep**: they are declared as a `fixed` group in `.changeset/config.json`, so any release bumps all of them to the same new version
regardless of which one changed.

The server SDK (`@polygonlabs/oms-server-wallet-sdk`) is **versioned independently**: it is outside
the fixed group and releases only when a changeset names it. The private `oms-wallet-protocol`
package is never published (it is in the Changesets `ignore` list); its source is copied into both
SDKs.

The React and connector source manifests keep `@polygonlabs/oms-wallet` as `workspace:^` in
`peerDependencies` and `workspace:*` in `devDependencies`. Do not replace those with literal
versions in source — changesets rewrites them to the published semver range at release time
(`bumpVersionsWithWorkspaceProtocolOnly: false`).

## Day-to-day: add a changeset

Every PR that changes files inside a workspace package must include a changeset. From the repo
root:

```bash
pnpm exec changeset
```

Pick the bump type and write a user-facing changelog entry. Selecting any package of the `fixed`
group bumps all four; the server SDK is bumped only when selected. For changes with no consumer impact (internal refactors,
chores), record an empty changeset instead:

```bash
pnpm exec changeset add --empty
```

Commit the changeset in the same commit as the code. The `Changeset check` CI job fails a PR that
touches a package without one.

## Release flow (automated)

1. Merging PRs with changesets into `master` triggers the `Release` workflow
   (`.github/workflows/npm-release-trigger.yml`), whose `release-pr` job opens or updates a
   **`changesets: Release / Deploy`** PR. That PR applies the pending changesets, bumps the fixed-group
   package versions in lockstep (and the server SDK's version when a changeset names it), and updates
   each `CHANGELOG.md`.
2. Review and merge that Release PR.
3. On merge, the workflow's `verify` job runs with no npm or GitHub write credentials. It runs the
   release gates (`pnpm run ci:verify-release`: lint, tests, build, publint, the protocol drift check
   and the server SDK's coverage), packs every publishable package with pnpm (which rewrites
   `workspace:` ranges), fails if any `workspace:` range remains, and installs the packed server SDK
   into a clean consumer. It uploads the tarballs with a manifest of their names, versions and
   SHA-512 digests.
4. When no changesets are pending, the `release` job downloads those tarballs, checks each one's SHA-512 and packed `package.json`
   against the manifest and the commit it was packed from, and stages exactly those files with
   `npm stage publish` via **OIDC trusted publishing** (no `NPM_TOKEN`). No workspace dependencies
   are installed there, and nothing is built or packed. Packages are handled one at a time, fixed-group packages first, and only versions that
   are neither tagged nor published are staged. A failure stops the job; a rerun skips what is
   already tagged. Changesets pushes a package tag and creates a GitHub Release from each staged
   package's `CHANGELOG.md` entry.
5. An npm maintainer inspects and approves the staged packages with 2FA. Approve
   `@polygonlabs/oms-wallet` first, then `@polygonlabs/oms-wallet-react`,
   `@polygonlabs/oms-wallet-wagmi-connector` and `@polygonlabs/oms-wallet-privacy`, and `@polygonlabs/oms-server-wallet-sdk` when it was staged;
   only approved packages become publicly installable.

Both the release and snapshot jobs run in the `npm-release` GitHub environment. A repository admin
restricts that environment to `master`, and each package's npm trusted publisher names it, so
nothing can be staged from an unmerged branch.

Version-bump commits are signed by GitHub's GPG key (`commitMode: github-api`) to satisfy branch
protection. The package tags and GitHub Releases record that CI staged the exact release artifacts;
they do not mean npm approval has finished.

### Approve a staged release

To inspect and approve a staged release:

```bash
npm stage list @polygonlabs/oms-wallet
npm stage list @polygonlabs/oms-wallet-react
npm stage list @polygonlabs/oms-wallet-wagmi-connector
npm stage list @polygonlabs/oms-wallet-privacy
npm stage list @polygonlabs/oms-server-wallet-sdk
npm stage view <stage-id>
npm stage approve <stage-id> # prompts for 2FA; approve every staged package
```

If one tarball stages and a later tarball fails, do not merge another release. The workflow creates
the successful package's tag before failing; after fixing the cause, rerun that workflow and the
release helper will skip the tagged stage. If staging succeeded but its package tag was not created,
reject that partial stage with `npm stage reject <stage-id>` before retrying because staging reserves
the package version.

## Local verification

Run the same gates CI runs before handing off release-affecting changes:

```bash
pnpm install --frozen-lockfile
pnpm lint      # eslint + markdownlint + prettier + typecheck
pnpm test      # release helpers + SDK, React, connector, privacy, server SDK and protocol suites (+ example workers)
pnpm build     # build packages (SDK dual CJS+ESM; React, connector, privacy and server SDK ESM) + all examples
pnpm check:exports   # publint — validates the publishable packages' exports/types
```

These are the same standard scripts the CI workflow runs (`.github/workflows/ci-trigger.yml`): the
shared `ci` composite runs lint/typecheck/test, a build job runs `build` + `check:exports`, and a
drift-check job runs the `codegen-drift-check` script, which `@polygonlabs/oms-wallet`,
`@polygonlabs/oms-wallet-react` and `@polygonlabs/oms-wallet-privacy` define (each rebuilds, then checks its public API and `API.md`), and
`oms-wallet-protocol` defines (it fails when a copy in either SDK differs from the protocol source).
The build job also runs the server SDK's coverage thresholds and packed-consumer check. The packed-consumer check installs a fresh dependency tree and runs it, so in release runs it runs only in the
credential-free `verify` job, on the exact tarball that is staged.

## Prerelease / snapshot builds

To prepare a throwaway prerelease under a non-`latest` npm dist-tag (e.g. for a downstream service
to consume ahead of a real release), manually dispatch the repo's **Release** workflow — this is
still CI, not a local release:

1. GitHub → **Actions** → **Release** → **Run workflow**.
2. Set **`mode`** to `snapshot`, and **`snapshot_tag`** to a non-semver dist-tag (e.g. `canary`,
   `pre-0.3.0`).

`mode` also offers `snapshot-dry-run` and `stable-dry-run`: they run the `verify` job and check the
artifact and npm state in a job with no environment and no OIDC, and stage nothing. Use them to
check release changes from a branch.

The workflow versions the packages that have changesets with `changeset version --snapshot <tag>`
on the runner (never committed): the whole fixed group together, and the server SDK when a changeset
names it, in the `verify` job. It writes the exact names and versions it created to a file, packs
only those, and the `snapshot` job stages exactly those tarballs. If the branch has no versioned changeset, the workflow creates a temporary patch changeset for
the fixed group only, so a snapshot of the server SDK needs a changeset that names it. The snapshot path skips git tags and GitHub Releases, so
**`snapshot_tag` must be a lowercase, non-version tag other than `latest`**. The workflow validates
the input and aborts before versioning if the tag is unsafe: lowercase letters, digits and hyphens,
in non-empty dot-separated parts, because it becomes part of a semver prerelease version, and not a
semver range such as `x` or `v1.x`, which npm refuses as a dist-tag. An npm maintainer must approve every
stage before consumers can install the result with
`pnpm add @polygonlabs/oms-wallet@<tag>`.
