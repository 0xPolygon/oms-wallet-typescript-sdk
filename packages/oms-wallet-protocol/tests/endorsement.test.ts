import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import type { EndorsementConfig } from '../src/endorsement.js';

import { verifyAttestationEndorsement } from '../src/endorsement.js';

interface Vectors {
  ttps: { name: string; publicKeysUncompressedHex: string[] }[];
  threshold: number;
  releaseSuffix: string;
  cases: { name: string; header: string; attestedPcr0: string; accept: boolean }[];
}

// Shared with the other WaaS SDKs: every one must accept and reject the same cases. The top level
// is the production config with its cases, `staging` the staging config with its own.
const vectors = JSON.parse(
  readFileSync(new URL('./fixtures/endorsement-vectors.json', import.meta.url), 'utf8')
) as Vectors & { staging: Vectors };

function configOf(source: Vectors): EndorsementConfig {
  return {
    ttps: source.ttps.map((ttp) => ttp.publicKeysUncompressedHex),
    threshold: source.threshold,
    releaseSuffix: source.releaseSuffix
  };
}

const production = configOf(vectors);
const staging = configOf(vectors.staging);
const ttps = production.ttps;
const pcr0 = vectors.cases[0].attestedPcr0;
// Two valid signatures, by ttp-a and ttp-b.
const [signatureA, signatureB] = vectors.cases[1].header.match(/:[^:]+:/g)!;
const signatures = `signatures=(${signatureA} ${signatureB})`;
const release = 'release="v1.4.0"';

/** Under the production config, with `configured` as its trusted third parties. */
function verify(header: string | null | undefined, configured = ttps): Promise<void> {
  return verifyAttestationEndorsement({
    header,
    pcr0,
    config: { ...production, ttps: configured }
  });
}

function expectCase(
  config: EndorsementConfig,
  entry: Vectors['cases'][number],
  accept = entry.accept
): Promise<void> {
  const result = verifyAttestationEndorsement({
    header: entry.header,
    pcr0: entry.attestedPcr0,
    config
  });
  return accept
    ? expect(result).resolves.toBeUndefined()
    : expect(result).rejects.toThrow(/^WaaS attestation endorsement /);
}

/** A byte sequence of `length` zero bytes. */
function zeroBytes(length: number): string {
  return `:${Buffer.alloc(length).toString('base64')}:`;
}

describe('attestation endorsement vectors', () => {
  it('covers the 15 production and 7 staging cases', () => {
    expect(vectors.cases).toHaveLength(15);
    expect(vectors.staging.cases).toHaveLength(7);
    expect(production).toMatchObject({ threshold: 2, releaseSuffix: '' });
    expect(production.ttps).toHaveLength(3);
    expect(staging).toMatchObject({ threshold: 1, releaseSuffix: '+next' });
    expect(staging.ttps).toHaveLength(1);
  });

  it.each(vectors.cases)('production, $name: accept $accept', (entry) =>
    expectCase(production, entry)
  );

  it.each(vectors.staging.cases)('staging, $name: accept $accept', (entry) =>
    expectCase(staging, entry)
  );

  // Whoever signed it: the release suffix and the keys keep the two environments apart.
  it.each(vectors.staging.cases)('production rejects the staging header of: $name', (entry) =>
    expectCase(production, entry, false)
  );

  it.each(vectors.cases)('staging rejects the production header of: $name', (entry) =>
    expectCase(staging, entry, false)
  );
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
      `${release}, signatures=(:${'!'.repeat(128)}: ${signatureB})`
    ],
    ['base64url', `${release}, signatures=(:${'-_'.repeat(64)}: ${signatureB})`],
    [
      'base64 with padding it does not need',
      `${release}, signatures=(${signatureA.slice(0, -1)}=: ${signatureB})`
    ],
    [
      'a 95-byte signature',
      `${release}, signatures=(${zeroBytes(95)} ${signatureA} ${signatureB})`
    ],
    [
      'a 97-byte signature',
      `${release}, signatures=(${zeroBytes(97)} ${signatureA} ${signatureB})`
    ],
    [
      'a 64-byte signature, the P-256 size',
      `${release}, signatures=(${zeroBytes(64)} ${signatureA} ${signatureB})`
    ],
    ['an empty signature', `${release}, signatures=(:: ${signatureA} ${signatureB})`],
    [
      'more than 8 signatures',
      `${release}, signatures=(${signatureA} ${signatureB}${` ${zeroBytes(96)}`.repeat(7)})`
    ]
  ])('rejects %s', async (_name, header) => {
    await expect(verify(header)).rejects.toThrow('WaaS attestation endorsement is malformed');
  });

  it('accepts 8 signatures', async () => {
    const header = `${release}, signatures=(${`${zeroBytes(96)} `.repeat(6)}${signatureA} ${signatureB})`;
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

  it.each([
    'v1.4.0',
    'v1.4.0+nextx',
    'v1.4.0+nex',
    'v1.4.0+NEXT',
    'v1.4.0+next+next',
    'v1.4.0-next',
    'v1.4.0 +next',
    'v1.4+next',
    'v01.4.0+next',
    '+next'
  ])('rejects the release %j where releases end in +next', async (name) => {
    await expect(
      verifyAttestationEndorsement({
        header: `release="${name}", ${signatures}`,
        pcr0,
        config: staging
      })
    ).rejects.toThrow('WaaS attestation endorsement does not name a release version');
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
          config: production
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

  it('rejects without a config', async () => {
    await expect(
      verifyAttestationEndorsement({ header: valid, pcr0, config: undefined })
    ).rejects.toThrow('WaaS attestation endorsement is not configured for this environment');
  });

  it.each([0, -1, 1.5, NaN, Infinity, '2' as unknown as number])(
    'rejects the threshold %j',
    async (threshold) => {
      await expect(
        verifyAttestationEndorsement({
          header: valid,
          pcr0,
          config: { ...production, threshold }
        })
      ).rejects.toThrow('WaaS attestation endorsement has an invalid threshold configured');
    }
  );

  it('rejects a threshold above the number of trusted third parties', async () => {
    await expect(
      verifyAttestationEndorsement({
        header: valid,
        pcr0,
        config: { ...production, threshold: 4 }
      })
    ).rejects.toThrow('WaaS attestation endorsement has too few trusted third parties configured');
  });

  it('needs as many distinct trusted third parties as the threshold, not two', async () => {
    const [three, two] = vectors.cases;
    const one = vectors.cases.find((entry) => entry.name === 'one signature')!;
    await expectCase({ ...production, threshold: 3 }, three, true);
    await expectCase({ ...production, threshold: 3 }, two, false);
    await expectCase({ ...production, threshold: 1 }, one, true);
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
    ['a compressed point', `02${ttps[1][0].slice(2, 98)}`],
    ['a 0x prefix', `0x${ttps[1][0]}`]
  ])('rejects a key configured as %s', async (_name, key) => {
    await expect(verify(valid, [ttps[0], [key], ttps[2]])).rejects.toThrow(
      'WaaS attestation endorsement has invalid trusted third party keys configured'
    );
  });

  it('rejects a P-256 key', async () => {
    const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
      'sign',
      'verify'
    ]);
    const key = Buffer.from(await crypto.subtle.exportKey('raw', pair.publicKey)).toString('hex');
    await expect(verify(valid, [ttps[0], [key], ttps[2]])).rejects.toThrow(
      'WaaS attestation endorsement has invalid trusted third party keys configured'
    );
  });
});
