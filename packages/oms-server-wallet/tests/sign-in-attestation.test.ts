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

const trustedPcr0s = ['0'.repeat(96)];

function transport(sent: RequestInit[] = []) {
  return new WaasTransport(
    new StaticAccess(),
    environmentFromSecretKey('sk_dev_live_testkey'),
    { trustedPcr0s, allowDebugEnclave: true },
    async (_url, init) => {
      sent.push(init!);
      return new Response('{}', {
        status: 200,
        headers: { 'Content-Type': 'application/json', 'X-Attestation-Document': 'document' }
      });
    }
  );
}

describe('attestation version', () => {
  it.each([
    { method: 'CommitVerifier', minimumVersion: 2 },
    { method: 'CompleteAuth', minimumVersion: 2 },
    { method: 'ListWallets', minimumVersion: 2 }
  ])(
    '$method accepts user data version $minimumVersion or newer',
    async ({ method, minimumVersion }) => {
      await transport().request(method, {}, await generateCredential());

      expect(verify).toHaveBeenCalledWith(
        expect.objectContaining({ path: `/v1/Waas/${method}`, minimumVersion })
      );
    }
  );

  it('hands the verifier what was sent and received, with a fresh nonce each time', async () => {
    const sent: RequestInit[] = [];
    const client = transport(sent);
    const credential = await generateCredential();

    await client.request('CompleteAuth', { answer: '1' }, credential);
    await client.request('CompleteAuth', { answer: '2' }, credential);

    const nonces = sent.map((init, index) => {
      const headers = new Headers(init.headers);
      expect(verify.mock.calls[index]![0]).toMatchObject({
        boundHeader: headers.get('OMS-Wallet-Signature'),
        nonce: headers.get('X-Attestation-Nonce'),
        requestBody: init.body,
        responseBody: '{}',
        trustedPcr0s: new Set(trustedPcr0s)
      });
      return headers.get('X-Attestation-Nonce');
    });
    expect(new Set(nonces).size).toBe(2);
  });

  it('fails a sign-in whose attestation does not meet the version', async () => {
    verify.mockRejectedValueOnce(new Error('requires version 2'));

    await expect(
      transport().request('CompleteAuth', {}, await generateCredential())
    ).rejects.toMatchObject({ code: 'ATTESTATION_FAILED' });
  });
});
