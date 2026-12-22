import assert from 'node:assert/strict';
import { readdir, readFile, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import semver from 'semver';

import { repositoryRoot, runChecked } from './release-common.mjs';

const changesetDirectory = path.join(repositoryRoot, '.changeset');

export function validateSnapshotTag(tag) {
  assert(tag, 'SNAPSHOT_TAG is required.');
  assert.notEqual(tag, 'latest', "The snapshot tag must not be 'latest'.");
  // The tag becomes a semver prerelease identifier (0.0.0-<tag>-<timestamp>): lowercase letters,
  // digits and hyphens, dot-separated parts that are non-empty and not numbers with leading zeros.
  assert(
    /^[a-z][a-z0-9-]*(?:\.[a-z0-9-]+)*$/.test(tag) &&
      !tag.split('.').some((part) => /^0\d+$/.test(part)),
    'The snapshot tag must start with a lowercase letter and contain only lowercase letters, numbers, hyphens, and non-empty dot-separated parts.'
  );
  // npm refuses a dist-tag that is a valid semver range, such as `x` or `v1.x`.
  assert(
    semver.validRange(tag) === null,
    'The snapshot tag must not look like a release version or range.'
  );
}

export function changesetHasRelease(content) {
  const lines = content.split(/\r?\n/);
  if (lines[0]?.trim() !== '---') return false;
  const frontmatterEnd = lines.findIndex((line, index) => index > 0 && line.trim() === '---');
  if (frontmatterEnd === -1) return false;
  return lines
    .slice(1, frontmatterEnd)
    .some((line) => /^\s*(?:"[^"]+"|'[^']+'|[^:#][^:]*):\s*(?:major|minor|patch)\s*$/.test(line));
}

export function assertSnapshotVersions(before, after, tag, fixed = []) {
  assert.equal(after.length, before.length, 'The publishable package set changed unexpectedly.');
  assert(after.length > 0, 'No publishable packages were found.');

  const changed = [];
  for (const currentPackage of after) {
    const previousPackage = before.find(({ name }) => name === currentPackage.name);
    assert(
      previousPackage,
      `Snapshot package ${currentPackage.name} was not present before versioning.`
    );
    if (currentPackage.version === previousPackage.version) continue;
    assert(
      currentPackage.version.includes(`-${tag}-`),
      `${currentPackage.name} did not receive the requested '${tag}' snapshot version.`
    );
    changed.push(currentPackage.name);
  }
  assert(changed.length > 0, 'Snapshot versioning did not change any package.');

  for (const group of fixed) {
    const members = after.filter(({ name }) => group.includes(name));
    const changedMembers = members.filter(({ name }) => changed.includes(name));
    if (changedMembers.length === 0) continue;
    assert.equal(
      changedMembers.length,
      members.length,
      `Snapshot versioning did not change every package in the fixed group of ${changedMembers[0].name}.`
    );
    const versions = new Set(members.map(({ version }) => version));
    assert.equal(versions.size, 1, 'Snapshot packages must have one fixed-group version.');
  }
}

/** The packages snapshot versioning changed, with their new versions. */
export function snapshotPackages(before, after) {
  return after
    .filter(({ name, version }) => before.find((item) => item.name === name)?.version !== version)
    .map(({ name, version }) => ({ name, version }));
}

function readReleasePackages() {
  const { stdout } = runChecked('pnpm', ['--recursive', 'list', '--depth', '-1', '--json']);
  return JSON.parse(stdout)
    .filter((workspace) => workspace.private !== true)
    .map(({ name, version }) => ({ name, version }));
}

async function readFixedGroups() {
  const config = JSON.parse(await readFile(path.join(changesetDirectory, 'config.json'), 'utf8'));
  return config.fixed ?? [];
}

async function hasVersionedChangeset() {
  const entries = await readdir(changesetDirectory);
  const changesets = entries.filter((entry) => entry.endsWith('.md') && entry !== 'README.md');
  const contents = await Promise.all(
    changesets.map((entry) => readFile(path.join(changesetDirectory, entry), 'utf8'))
  );
  return contents.some(changesetHasRelease);
}

async function main() {
  const tag = process.env.SNAPSHOT_TAG;
  validateSnapshotTag(tag);
  const snapshotPackagesFile = process.env.SNAPSHOT_PACKAGES_FILE;
  assert(snapshotPackagesFile, 'SNAPSHOT_PACKAGES_FILE is required.');

  const before = readReleasePackages();
  const fixed = await readFixedGroups();
  let temporaryChangeset;
  if (!(await hasVersionedChangeset())) {
    temporaryChangeset = path.join(changesetDirectory, `ci-snapshot-${process.pid}.md`);
    await writeFile(
      temporaryChangeset,
      `---\n"${fixed[0]?.[0] ?? before[0].name}": patch\n---\n\nCreate a temporary CI snapshot release.\n`,
      { encoding: 'utf8', flag: 'wx' }
    );
    console.log('No versioned changesets found; created a temporary snapshot changeset.');
  }

  try {
    runChecked('pnpm', ['exec', 'changeset', 'version', '--snapshot', tag], { stdio: 'inherit' });
  } finally {
    if (temporaryChangeset) {
      await unlink(temporaryChangeset).catch((error) => {
        if (error.code !== 'ENOENT') throw error;
      });
    }
  }

  const after = readReleasePackages();
  assertSnapshotVersions(before, after, tag, fixed);
  const prepared = snapshotPackages(before, after);
  // The staging step stages exactly this list.
  await writeFile(snapshotPackagesFile, `${JSON.stringify(prepared, null, 2)}\n`);
  for (const { name, version } of prepared) console.log(`Prepared snapshot ${name}@${version}.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
