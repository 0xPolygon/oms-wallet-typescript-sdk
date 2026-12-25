import { readFileSync } from 'node:fs';

import { Decoder, Encoder, Tag } from 'cbor-x';
import { describe, expect, it } from 'vitest';

import {
  attestationUserData,
  normalizeTrustedPcr0s,
  trustsDebugEnclave,
  verifyAttestationDocument
} from '../src/attestation.js';
import { base64DecodeBytes, base64EncodeBytes, bytesToHex, utf8 } from '../src/encoding.js';

interface AttestationFixture {
  encodedDocument: string;
  method: string;
  path: string;
  requestBody: string;
  responseBody: string;
  nonce: string;
  pcr0: string;
  now: string;
}

const fixture = JSON.parse(
  readFileSync(new URL('./fixtures/attestation.json', import.meta.url), 'utf8')
) as AttestationFixture;

describe('AWS Nitro attestation verification', () => {
  it('verifies a real WaaS attestation bound to its request and response', async () => {
    await expect(verifyFixture()).resolves.toBeUndefined();
  });

  it('rejects attestations outside the freshness window', async () => {
    const staleNow = new Date(new Date(fixture.now).getTime() + 6 * 60 * 1_000);

    await expect(verifyFixture({ now: staleNow })).rejects.toThrow(
      /timestamp is outside the accepted freshness window: it is 3\d\d s apart, so this device clock may be wrong/
    );
  });

  it.each([
    { field: 'method', overrides: { method: 'GET' } },
    { field: 'path', overrides: { path: '/v1/Waas/GetRecipientKey' } },
    { field: 'request body', overrides: { requestBody: '{"changed":true}' } }
  ])('rejects a mismatched $field binding', async ({ overrides }) => {
    await expect(verifyFixture(overrides)).rejects.toThrow('not bound to the request and response');
  });

  it('rejects a COSE document that does not use ES384', async () => {
    const encodedDocument = mutateCoseDocument((value, decoder, encoder) => {
      const protectedHeader = decoder.decode(value[0]);
      if (!(protectedHeader instanceof Map)) throw new Error('Fixture header is not a map');
      protectedHeader.set(1, -7);
      value[0] = encoder.encode(protectedHeader);
    });

    await expect(verifyFixture({ encodedDocument })).rejects.toThrow('does not use COSE ES384');
  });

  it('rejects an invalid COSE_Sign1 structure', async () => {
    const encodedDocument = mutateCoseDocument((value) => {
      value[1] = new Map([[4, new Uint8Array([1])]]);
    });

    await expect(verifyFixture({ encodedDocument })).rejects.toThrow(
      'invalid COSE_Sign1 structure'
    );
  });

  it('rejects a certificate bundle without the pinned AWS Nitro root', async () => {
    const encodedDocument = mutateAttestationPayload((payload) => {
      const certificates = payload.get('cabundle');
      if (!Array.isArray(certificates) || certificates.length < 2) {
        throw new Error('Fixture certificate bundle is incomplete');
      }
      payload.set('cabundle', [certificates[1], ...certificates.slice(1)]);
    });

    await expect(verifyFixture({ encodedDocument })).rejects.toThrow(
      'does not use the AWS Nitro root'
    );
  });

  it('rejects an incomplete AWS Nitro certificate bundle', async () => {
    const encodedDocument = mutateAttestationPayload((payload) => {
      const certificates = payload.get('cabundle');
      if (!Array.isArray(certificates) || certificates.length < 2) {
        throw new Error('Fixture certificate bundle is incomplete');
      }
      payload.set('cabundle', certificates.slice(0, -1));
    });

    await expect(verifyFixture({ encodedDocument })).rejects.toThrow(
      'certificate chain is incomplete'
    );
  });

  it('rejects untrusted measurements and mismatched request bindings', async () => {
    await expect(verifyFixture({ trustedPcr0s: new Set(['1'.repeat(96)]) })).rejects.toThrow(
      'PCR0 is not trusted'
    );
    await expect(verifyFixture({ nonce: 'different' })).rejects.toThrow('nonce does not match');
    await expect(verifyFixture({ responseBody: '{}' })).rejects.toThrow(
      'not bound to the request and response'
    );
    const tamperedBytes = base64DecodeBytes(fixture.encodedDocument);
    tamperedBytes[tamperedBytes.length - 1] ^= 1;
    const tamperedDocument = base64EncodeBytes(tamperedBytes);
    await expect(verifyFixture({ encodedDocument: tamperedDocument })).rejects.toThrow(
      'signature is invalid'
    );
  });

  describe('PCR0 policy', () => {
    const otherPcr0s = new Set(['1'.repeat(96)]);

    it('pinned, the default, ignores the endorsement', async () => {
      for (const policy of [undefined, 'pinned'] as const) {
        // Neither a malformed endorsement nor a missing one, with no trusted third parties, matters.
        await expect(
          verifyFixture({ policy, endorsementHeader: 'malformed', endorsement: undefined })
        ).resolves.toBeUndefined();
        await expect(verifyFixture({ policy })).resolves.toBeUndefined();
        // And a valid one does not make up for an unpinned PCR0.
        await expect(
          verifyFixture({ policy, trustedPcr0s: otherPcr0s, ...(await endorseFixture()) })
        ).rejects.toThrow('PCR0 is not trusted');
      }
    });

    it('council accepts an endorsed PCR0 that is not pinned', async () => {
      await expect(
        verifyFixture({ policy: 'council', trustedPcr0s: otherPcr0s, ...(await endorseFixture()) })
      ).resolves.toBeUndefined();
    });

    it('council rejects a pinned PCR0 that is not endorsed', async () => {
      const endorsement = await endorseFixture();
      await expect(
        verifyFixture({ policy: 'council', endorsement: endorsement.endorsement })
      ).rejects.toThrow('WaaS response is missing its attestation endorsement');
      await expect(
        verifyFixture({ policy: 'council', ...endorsement, endorsementHeader: 'malformed' })
      ).rejects.toThrow('WaaS attestation endorsement is malformed');
      await expect(
        verifyFixture({ policy: 'council', ...(await endorseFixture('2'.repeat(96))) })
      ).rejects.toThrow('not signed by enough trusted third parties');
    });

    it('both requires the pin and the endorsement', async () => {
      const endorsement = await endorseFixture();
      await expect(verifyFixture({ policy: 'both', ...endorsement })).resolves.toBeUndefined();
      await expect(
        verifyFixture({ policy: 'both', trustedPcr0s: otherPcr0s, ...endorsement })
      ).rejects.toThrow('PCR0 is not trusted');
      await expect(
        verifyFixture({ policy: 'both', endorsement: endorsement.endorsement })
      ).rejects.toThrow('WaaS response is missing its attestation endorsement');
    });

    it.each(['council', 'both'] as const)(
      '%s rejects with too few trusted third parties, without falling back to the pin',
      async (policy) => {
        const { endorsementHeader, endorsement } = await endorseFixture();
        for (const ttps of [[], endorsement.ttps.slice(0, 1)]) {
          await expect(
            verifyFixture({ policy, endorsementHeader, endorsement: { ...endorsement, ttps } })
          ).rejects.toThrow('too few trusted third parties configured');
        }
        // An environment with no endorsement config, such as Development.
        await expect(verifyFixture({ policy, endorsementHeader })).rejects.toThrow(
          'endorsement is not configured for this environment'
        );
      }
    );

    it('council accepts one signature where the environment asks for one', async () => {
      const { endorsementHeader, endorsement } = await endorseFixture(fixture.pcr0, '+next');
      const single = { ttps: endorsement.ttps.slice(0, 1), threshold: 1, releaseSuffix: '+next' };
      await expect(
        verifyFixture({ policy: 'council', endorsementHeader, endorsement: single })
      ).resolves.toBeUndefined();
      // The same header where releases have no suffix.
      await expect(
        verifyFixture({ policy: 'council', endorsementHeader, endorsement })
      ).rejects.toThrow('does not name a release version');
    });

    it('checks the endorsement only for a document that verified', async () => {
      const tamperedBytes = base64DecodeBytes(fixture.encodedDocument);
      tamperedBytes[tamperedBytes.length - 1] ^= 1;
      await expect(
        verifyFixture({
          policy: 'council',
          encodedDocument: base64EncodeBytes(tamperedBytes),
          ...(await endorseFixture())
        })
      ).rejects.toThrow('signature is invalid');
    });
  });

  describe('Sequence/2 through the full verifier', () => {
    // The fixture is a real Sequence/1 document. Rewriting its user_data as Sequence/2 breaks its
    // COSE signature, but user_data is checked first: a matching bound header gets past that check
    // and fails only at the signature, a mismatched one fails at the binding.
    async function sequence2Document(boundHeader: string): Promise<string> {
      const userData = await attestationUserData(2, { ...fixtureBinding(), boundHeader });
      return mutateAttestationPayload((payload) => payload.set('user_data', userData));
    }

    it('accepts the user data of the header that was sent', async () => {
      const encodedDocument = await sequence2Document('sig');
      await expect(verifyFixture({ encodedDocument, boundHeader: 'sig' })).rejects.toThrow(
        'signature is invalid'
      );
    });

    it.each([
      { name: 'a different header', boundHeader: 'attacker' },
      { name: 'no header', boundHeader: undefined }
    ])('rejects $name', async ({ boundHeader }) => {
      const encodedDocument = await sequence2Document('sig');
      await expect(verifyFixture({ encodedDocument, boundHeader })).rejects.toThrow(
        'not bound to the request and response'
      );
    });

    it('rejects a Sequence/1 document when version 2 is required', async () => {
      await expect(verifyFixture({ minimumVersion: 2 })).rejects.toThrow(
        'uses user data version 1; this request requires version 2'
      );
    });

    it('gets a Sequence/2 document past a version 2 requirement', async () => {
      const encodedDocument = await sequence2Document('sig');
      await expect(
        verifyFixture({ encodedDocument, boundHeader: 'sig', minimumVersion: 2 })
      ).rejects.toThrow('signature is invalid');
    });

    it('rejects a Sequence/1 hash relabelled as Sequence/2', async () => {
      const encodedDocument = mutateAttestationPayload((payload) => {
        const userData = new TextDecoder().decode(payload.get('user_data') as Uint8Array);
        payload.set(
          'user_data',
          new TextEncoder().encode(userData.replace('Sequence/1', 'Sequence/2'))
        );
      });
      await expect(verifyFixture({ encodedDocument })).rejects.toThrow(
        'not bound to the request and response'
      );
    });
  });

  it('rejects user data of an unsupported version', async () => {
    const encodedDocument = mutateAttestationPayload((payload) => {
      const userData = new TextDecoder().decode(payload.get('user_data') as Uint8Array);
      payload.set(
        'user_data',
        new TextEncoder().encode(userData.replace('Sequence/1', 'Sequence/3'))
      );
    });

    await expect(verifyFixture({ encodedDocument })).rejects.toThrow(
      'unsupported user data version'
    );
  });
});

// The same cases as nitrocontrol's attestation/middleware_test.go (TestMiddlewareUserData): a POST
// to /rpc with body "request" answered by "response".
describe('attestation user data', () => {
  const binding = {
    method: 'POST',
    path: '/rpc',
    requestBody: 'request',
    responseBody: 'response'
  };

  it.each([
    {
      name: 'Sequence/1 ignores the header',
      version: 1 as const,
      boundHeader: 'sig',
      preimage: 'POST /rpc\nrequest\nresponse'
    },
    {
      name: 'Sequence/2 with the header',
      version: 2 as const,
      boundHeader: 'sig',
      preimage: 'POST /rpc\nsig\nrequest\nresponse'
    },
    {
      name: 'Sequence/2 without the header',
      version: 2 as const,
      boundHeader: undefined,
      preimage: 'POST /rpc\n\nrequest\nresponse'
    }
  ])('$name', async ({ version, boundHeader, preimage }) => {
    const hash = new Uint8Array(
      await crypto.subtle.digest('SHA-256', new TextEncoder().encode(preimage))
    );
    expect(
      new TextDecoder().decode(await attestationUserData(version, { ...binding, boundHeader }))
    ).toBe(`Sequence/${version}:${base64EncodeBytes(hash)}`);
  });

  it('a Sequence/2 hash changes with the bound header', async () => {
    const signed = await attestationUserData(2, { ...binding, boundHeader: 'sig' });
    const swapped = await attestationUserData(2, { ...binding, boundHeader: 'attacker' });
    expect(new TextDecoder().decode(signed)).not.toBe(new TextDecoder().decode(swapped));
  });
});

describe('trusted PCR0s', () => {
  it('normalizes case, whitespace and a 0x prefix', () => {
    expect(normalizeTrustedPcr0s([` 0x${'AB'.repeat(48)} `])).toEqual(new Set(['ab'.repeat(48)]));
  });

  it.each([[[]], [['00']], [['zz'.repeat(48)]]])('rejects %j', (pcr0s) => {
    expect(() => normalizeTrustedPcr0s(pcr0s)).toThrow('at least one 48-byte hex PCR0');
  });

  it('recognises a trusted debug enclave', () => {
    expect(trustsDebugEnclave(normalizeTrustedPcr0s(['0'.repeat(96)]))).toBe(true);
    expect(trustsDebugEnclave(normalizeTrustedPcr0s(['1'.repeat(96)]))).toBe(false);
  });
});

function fixtureBinding() {
  return {
    method: fixture.method,
    path: fixture.path,
    requestBody: fixture.requestBody,
    responseBody: fixture.responseBody
  };
}

function verifyFixture(
  overrides: Partial<Parameters<typeof verifyAttestationDocument>[0]> = {}
): Promise<void> {
  return verifyAttestationDocument({
    encodedDocument: fixture.encodedDocument,
    method: fixture.method,
    path: fixture.path,
    requestBody: fixture.requestBody,
    responseBody: fixture.responseBody,
    nonce: fixture.nonce,
    trustedPcr0s: new Set([fixture.pcr0]),
    now: new Date(fixture.now),
    ...overrides
  });
}

/**
 * Three fresh trusted third parties needing two signatures, and an endorsement of `pcr0` by the
 * first two for the release `v1.4.0` followed by `suffix`.
 */
async function endorseFixture(
  pcr0 = fixture.pcr0,
  suffix = ''
): Promise<{
  endorsementHeader: string;
  endorsement: { ttps: string[][]; threshold: number; releaseSuffix: string };
}> {
  const algorithm = { name: 'ECDSA', namedCurve: 'P-384', hash: 'SHA-384' };
  const message = utf8(`waas-endorsement/1;release="v1.4.0${suffix}";pcr0="${pcr0}"`);
  const parties = await Promise.all(
    [0, 1, 2].map(async () => {
      const pair = await crypto.subtle.generateKey(algorithm, true, ['sign', 'verify']);
      return {
        key: bytesToHex(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey))),
        signature: base64EncodeBytes(
          new Uint8Array(await crypto.subtle.sign(algorithm, pair.privateKey, message))
        )
      };
    })
  );
  return {
    endorsementHeader: `release="v1.4.0${suffix}", signatures=(:${parties[0].signature}: :${parties[1].signature}:)`,
    endorsement: { ttps: parties.map(({ key }) => [key]), threshold: 2, releaseSuffix: '' }
  };
}

type CoseSign1Value = [Uint8Array, Map<unknown, unknown>, Uint8Array, Uint8Array];

function mutateCoseDocument(
  mutate: (value: CoseSign1Value, decoder: Decoder, encoder: Encoder) => void
): string {
  const decoder = new Decoder({ mapsAsObjects: false, copyBuffers: true });
  const encoder = new Encoder({ mapsAsObjects: false, tagUint8Array: false, useRecords: false });
  const decoded = decoder.decode(base64DecodeBytes(fixture.encodedDocument));
  const value = decoded instanceof Tag ? decoded.value : decoded;
  if (!Array.isArray(value) || value.length !== 4) {
    throw new Error('Fixture is not a COSE_Sign1 document');
  }
  mutate(value as CoseSign1Value, decoder, encoder);
  return base64EncodeBytes(
    encoder.encode(decoded instanceof Tag ? new Tag(value, decoded.tag) : value)
  );
}

function mutateAttestationPayload(mutate: (payload: Map<unknown, unknown>) => void): string {
  return mutateCoseDocument((value, decoder, encoder) => {
    const payload = decoder.decode(value[2]);
    if (!(payload instanceof Map)) throw new Error('Fixture payload is not a map');
    mutate(payload);
    value[2] = encoder.encode(payload);
  });
}
