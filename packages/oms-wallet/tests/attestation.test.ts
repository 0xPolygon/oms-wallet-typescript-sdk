import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import {
  normalizeTrustedPcr0s,
  verifyAttestationDocument
} from '../src/internal/protocol/attestation';
import { parsePublishableKey } from '../src/publishableKey';

// Runs the protocol copy against this package's own @peculiar/x509 and cbor-x, which the protocol
// package's tests do not use.
const fixture = JSON.parse(
  readFileSync(
    new URL('../../oms-wallet-protocol/tests/fixtures/attestation.json', import.meta.url),
    'utf8'
  )
) as {
  encodedDocument: string;
  method: string;
  path: string;
  requestBody: string;
  responseBody: string;
  nonce: string;
  pcr0: string;
  now: string;
};

describe('attestation with this package’s dependencies', () => {
  it('verifies a real WaaS attestation', async () => {
    await expect(
      verifyAttestationDocument({
        ...fixture,
        trustedPcr0s: normalizeTrustedPcr0s([fixture.pcr0]),
        now: new Date(fixture.now)
      })
    ).resolves.toBeUndefined();
  });

  it('ignores the endorsement header under the pinned policy', async () => {
    for (const policy of [undefined, 'pinned'] as const) {
      await expect(
        verifyAttestationDocument({
          ...fixture,
          trustedPcr0s: normalizeTrustedPcr0s([fixture.pcr0]),
          policy,
          endorsementHeader: 'release="v1.4.0+next", signatures=(:AA==:)',
          endorsement: { ttps: [], threshold: 2, releaseSuffix: '' },
          now: new Date(fixture.now)
        })
      ).resolves.toBeUndefined();
    }
  });

  it.each(['council', 'both'] as const)(
    'rejects under %s in every environment while no trusted third parties are configured',
    async (policy) => {
      for (const [publishableKey, reason] of [
        ['pk_live_project_key', 'too few trusted third parties configured'],
        ['pk_stg_live_project_key', 'too few trusted third parties configured'],
        ['pk_dev_live_project_key', 'endorsement is not configured for this environment']
      ]) {
        await expect(
          verifyAttestationDocument({
            ...fixture,
            trustedPcr0s: normalizeTrustedPcr0s([fixture.pcr0]),
            policy,
            endorsementHeader: 'release="v1.4.0", signatures=()',
            endorsement: parsePublishableKey(publishableKey).walletImportEndorsement,
            now: new Date(fixture.now)
          })
        ).rejects.toThrow(reason);
      }
    }
  );

  it('rejects a response it does not bind', async () => {
    await expect(
      verifyAttestationDocument({
        ...fixture,
        responseBody: '{}',
        trustedPcr0s: normalizeTrustedPcr0s([fixture.pcr0]),
        now: new Date(fixture.now)
      })
    ).rejects.toThrow('not bound to the request and response');
  });
});
