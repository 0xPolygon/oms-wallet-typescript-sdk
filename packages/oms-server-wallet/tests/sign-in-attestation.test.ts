import { afterEach, describe, expect, it, vi } from 'vitest';

import { environmentFromSecretKey } from '../src/environment.js';
import { verifyAttestationDocument } from '../src/internal/protocol/attestation.js';
import { generateCredential } from '../src/protocol.js';
import { WaasTransport } from '../src/transport.js';
import { StaticAccess } from './helpers.js';

vi.mock('../src/internal/protocol/attestation.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/internal/protocol/attestation.js')>()),
  verifyAttestationDocument: vi.fn(async () => undefined)
}));

const verify = vi.mocked(verifyAttestationDocument);

afterEach(() => {
  vi.clearAllMocks();
});

function transport() {
  return new WaasTransport(
    new StaticAccess(),
    environmentFromSecretKey('sk_dev_live_testkey'),
    { trustedPcr0s: ['0'.repeat(96)], allowDebugEnclave: true },
    async () =>
      new Response('{}', {
        status: 200,
        headers: { 'Content-Type': 'application/json', 'X-Attestation-Document': 'document' }
      })
  );
}

describe('sign-in attestation', () => {
  it.each([
    { method: 'CommitVerifier', minimumVersion: 2 },
    { method: 'CompleteAuth', minimumVersion: 2 },
    { method: 'ListWallets', minimumVersion: 1 }
  ])(
    '$method accepts user data version $minimumVersion or newer',
    async ({ method, minimumVersion }) => {
      await transport().request(method, {}, await generateCredential());

      expect(verify).toHaveBeenCalledWith(
        expect.objectContaining({ path: `/v1/Waas/${method}`, minimumVersion })
      );
    }
  );

  it('fails a sign-in whose attestation does not meet the version', async () => {
    verify.mockRejectedValueOnce(new Error('requires version 2'));

    await expect(
      transport().request('CompleteAuth', {}, await generateCredential())
    ).rejects.toMatchObject({ code: 'ATTESTATION_FAILED' });
  });
});
