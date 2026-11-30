import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { verifyAttestationEndorsement } from '../src/endorsement.js';

// Shared with the other WaaS SDKs: every one must accept and reject the same cases.
const vectors = JSON.parse(
  readFileSync(new URL('./fixtures/endorsement-vectors.json', import.meta.url), 'utf8')
) as {
  ttps: { name: string; publicKeysUncompressedHex: string[] }[];
  cases: { name: string; header: string; attestedPcr0: string; accept: boolean }[];
};

const ttps = vectors.ttps.map((ttp) => ttp.publicKeysUncompressedHex);
const pcr0 = vectors.cases[0].attestedPcr0;
// Two valid signatures, by ttp-a and ttp-b.
const [signatureA, signatureB] = vectors.cases[1].header.match(/:[^:]+:/g)!;
const signatures = `signatures=(${signatureA} ${signatureB})`;
const release = 'release="v1.4.0"';

function verify(header: string | null | undefined, configured = ttps): Promise<void> {
  return verifyAttestationEndorsement({ header, pcr0, ttps: configured });
}

/** A byte sequence of `length` zero bytes. */
function zeroBytes(length: number): string {
  return `:${Buffer.alloc(length).toString('base64')}:`;
}

describe('attestation endorsement vectors', () => {
  it('covers the 14 shared cases', () => {
    expect(vectors.cases).toHaveLength(14);
  });

  it.each(vectors.cases)('$name: accept $accept', async ({ header, attestedPcr0, accept }) => {
    const result = verifyAttestationEndorsement({ header, pcr0: attestedPcr0, ttps });
    if (accept) await expect(result).resolves.toBeUndefined();
    else await expect(result).rejects.toThrow(/^WaaS attestation endorsement /);
  });
});

describe('attestation endorsement header', () => {
  it.each([
    ['the documented form', `${release}, ${signatures}`],
    ['members in the other order', `${signatures}, ${release}`],
    ['no space after the comma', `${release},${signatures}`],
    ['spaces and tabs around the comma', `${release} \t,\t ${signatures}`],
    ['extra spaces in the list', `${release}, signatures=(  ${signatureA}   ${signatureB} )`]
  ])('accepts %s', async (_name, header) => {
    await expect(verify(header)).resolves.toBeUndefined();
  });

  it.each([null, undefined, ''])('rejects a missing header (%j)', async (header) => {
    await expect(verify(header)).rejects.toThrow(
      'WaaS response is missing its attestation endorsement'
    );
  });

  it.each([
    ['no release member', signatures],
    ['no signatures member', release],
    ['an extra member', `${release}, ${signatures}, extra=1`],
    ['an extra member in place of one', `${release}, extra=(${signatureA} ${signatureB})`],
    ['a duplicate release', `${release}, ${release}, ${signatures}`],
    ['a duplicate signatures', `${release}, ${signatures}, ${signatures}`],
    ['a release that is a token', `release=v1.4.0, ${signatures}`],
    ['a release that is a byte sequence', `release=:djEuNC4w:, ${signatures}`],
    ['a release that is a list', `release=("v1.4.0"), ${signatures}`],
    ['a release that is a boolean', `release, ${signatures}`],
    ['a release with an escape', `release="v1.4.0\\"", ${signatures}`],
    ['a release with a parameter', `${release};a=1, ${signatures}`],
    ['signatures that are one byte sequence', `${release}, signatures=${signatureA}`],
    ['signatures that are strings', `${release}, signatures=("a" "b")`],
    ['signatures that are integers', `${release}, signatures=(1 2)`],
    ['signatures that are a boolean', `${release}, signatures`],
    ['a list with a parameter', `${release}, ${signatures};a=1`],
    ['a signature with a parameter', `${release}, signatures=(${signatureA};a=1 ${signatureB})`],
    ['signatures separated by a tab', `${release}, signatures=(${signatureA}\t${signatureB})`],
    ['signatures separated by a comma', `${release}, signatures=(${signatureA}, ${signatureB})`],
    ['an unclosed list', `${release}, signatures=(${signatureA} ${signatureB}`],
    ['a trailing comma', `${release}, ${signatures},`],
    ['a leading comma', `, ${release}, ${signatures}`],
    ['an uppercase member name', `Release="v1.4.0", ${signatures}`],
    [
      'base64 with an invalid character',
      `${release}, signatures=(:${'!'.repeat(86)}==: ${signatureB})`
    ],
    ['base64url', `${release}, signatures=(:${'-_'.repeat(43)}==: ${signatureB})`],
    [
      'base64 without padding',
      `${release}, signatures=(${signatureA.replace('==', '')} ${signatureB})`
    ],
    [
      'a 63-byte signature',
      `${release}, signatures=(${zeroBytes(63)} ${signatureA} ${signatureB})`
    ],
    [
      'a 65-byte signature',
      `${release}, signatures=(${zeroBytes(65)} ${signatureA} ${signatureB})`
    ],
    ['an empty signature', `${release}, signatures=(:: ${signatureA} ${signatureB})`],
    [
      'more than 8 signatures',
      `${release}, signatures=(${signatureA} ${signatureB}${` ${zeroBytes(64)}`.repeat(7)})`
    ]
  ])('rejects %s', async (_name, header) => {
    await expect(verify(header)).rejects.toThrow('WaaS attestation endorsement is malformed');
  });

  it('accepts 8 signatures', async () => {
    const header = `${release}, signatures=(${`${zeroBytes(64)} `.repeat(6)}${signatureA} ${signatureB})`;
    await expect(verify(header)).resolves.toBeUndefined();
  });

  it.each([
    'v1.4',
    '1.4.0',
    'V1.4.0',
    'v01.4.0',
    'v1.04.0',
    'v1.4.00',
    'v1.4.0-rc.1',
    'v1.4.0+next',
    'v1.4.0 ',
    ' v1.4.0',
    'v1.4.0.1',
    'v１.4.0',
    'dev-20261126-7c4dafd7',
    ''
  ])('rejects the release %j before checking a signature', async (name) => {
    await expect(verify(`release="${name}", ${signatures}`)).rejects.toThrow(
      'WaaS attestation endorsement does not name a release version'
    );
  });

  it('never reads a PCR0 from the header', async () => {
    await expect(verify(`${release}, ${signatures}, pcr0="${pcr0}"`)).rejects.toThrow('malformed');
  });

  it('rejects a PCR0 that is not 48 bytes of lowercase hex', async () => {
    for (const measurement of [pcr0.toUpperCase(), `0x${pcr0}`, pcr0.slice(0, 64)]) {
      await expect(
        verifyAttestationEndorsement({
          header: `${release}, ${signatures}`,
          pcr0: measurement,
          ttps
        })
      ).rejects.toThrow('WaaS attestation PCR0 is not a 48-byte measurement');
    }
  });
});

describe('attestation endorsement trusted third parties', () => {
  const valid = `${release}, ${signatures}`;

  it.each([
    ['none', []],
    ['one', [ttps[0]]]
  ])('rejects a valid endorsement with %s configured', async (_name, configured) => {
    await expect(verify(valid, configured)).rejects.toThrow(
      'WaaS attestation endorsement has too few trusted third parties configured'
    );
  });

  it('rejects when the signers are not among the configured ones', async () => {
    await expect(verify(valid, [ttps[2], [ttps[0][1]]])).rejects.toThrow(
      'not signed by enough trusted third parties'
    );
  });

  it('rejects a key configured for two trusted third parties', async () => {
    // Otherwise ttp-a alone would pass with a signature and its `(r, n - s)` form.
    const malleated = vectors.cases.find((entry) => entry.name.includes('malleated'))!;
    await expect(verify(malleated.header, [[ttps[0][0]], [ttps[0][0]], ttps[2]])).rejects.toThrow(
      'WaaS attestation endorsement has invalid trusted third party keys configured'
    );
  });

  it.each([
    ['uppercase hex', ttps[1][0].toUpperCase()],
    ['a compressed point', `02${ttps[1][0].slice(2, 66)}`],
    ['a 0x prefix', `0x${ttps[1][0]}`]
  ])('rejects a key configured as %s', async (_name, key) => {
    await expect(verify(valid, [ttps[0], [key], ttps[2]])).rejects.toThrow(
      'WaaS attestation endorsement has invalid trusted third party keys configured'
    );
  });
});
