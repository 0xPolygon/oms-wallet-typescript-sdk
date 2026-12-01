import { describe, expect, it } from 'vitest';
import { canonicalJson } from '../src/json.js';
import {
  chainQuoteSchema,
  credentialId,
  generateCredential,
  signatureHeader
} from '../src/protocol.js';
import { UpstreamError } from '../src/errors.js';
import { environmentFromSecretKey } from '../src/environment.js';
import { WaasTransport, boundedText } from '../src/transport.js';
import { StaticAccess, testIndexer } from './helpers.js';

/** A WaaS transport over `fetcher` with a fixed token, trusting the dev debug enclave. */
function testTransport(
  fetcher: typeof fetch,
  secretKey = 'sk_dev_live_testkey',
  access = new StaticAccess()
) {
  return new WaasTransport(
    access,
    environmentFromSecretKey(secretKey),
    { trustedPcr0s: ['0'.repeat(96)], allowDebugEnclave: true },
    fetcher
  );
}
import { EVM_NETWORKS } from '../src/internal/protocol/networks.js';

describe('WaaS request protocol', () => {
  it('accepts null token fields in fee options, as live WaaS sends them for TRX', () => {
    const quote = chainQuoteSchema.parse({
      txnId: 'trx-txn-1',
      status: 'quoted',
      sponsored: false,
      expiresAt: new Date().toISOString(),
      feeOptions: [
        {
          token: {
            network: 'tron:nile',
            name: 'TRX',
            symbol: 'TRX',
            type: 'NATIVE',
            decimals: null
          },
          value: '1100000',
          displayValue: '1.1'
        }
      ]
    });
    expect(quote.feeOptions[0].token.decimals).toBeUndefined();
    // The fee feeds the reviewId digest, which must accept the parsed shape.
    expect(canonicalJson({ fee: quote.feeOptions[0] })).toContain('"value":"1100000"');
  });

  it('derives the WaaS credential hash from the typed compressed P-256 key', async () => {
    // P-256 generator point; expected hash independently computed with Node/OpenSSL.
    const publicKey =
      '0x046b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c2964fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5';
    expect(await credentialId(publicKey)).toBe(
      '0x8a39ba49dea5b8ba1c59639a9de05f60a0728ef27218003a2495ad39da62d8d0'
    );
    await expect(credentialId('0x1234')).rejects.toThrow('Invalid P-256');
  });
  it('signs the exact v1.1.0 request preimage with a verifiable P-256 credential', async () => {
    const credential = await generateCredential();
    credential.nonce = '1700000000001';
    const body = '{"network":"137","walletId":"wallet-1","message":"hello"}';
    const header = await signatureHeader(credential, '/v1/Waas/SignMessage', 'prj_test', body);
    expect(header).toContain('alg="ecdsa-p256-sha256", scope="prj_test"');
    expect(header).toContain('nonce=1700000000001');
    expect(header).toContain(`cred="${credential.id}"`);
    expect(credential.credentialId).toMatch(/^0x[0-9a-f]{64}$/);
    const sig = /sig="0x([0-9a-f]+)"/.exec(header)![1];
    const bytes = Uint8Array.from(sig.match(/../g)!, (hex) => Number.parseInt(hex, 16));
    const publicJwk = { ...credential.privateJwk };
    delete publicJwk.d;
    publicJwk.key_ops = ['verify'];
    const publicKey = await crypto.subtle.importKey(
      'jwk',
      publicJwk,
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['verify']
    );
    const expected = 'POST /v1/Waas/SignMessage\nnonce: 1700000000001\nscope: prj_test\n\n' + body;
    expect(
      await crypto.subtle.verify(
        { name: 'ECDSA', hash: 'SHA-256' },
        publicKey,
        bytes,
        new TextEncoder().encode(expected)
      )
    ).toBe(true);
    expect(
      await crypto.subtle.verify(
        { name: 'ECDSA', hash: 'SHA-256' },
        publicKey,
        bytes,
        new TextEncoder().encode(expected.replace('137', '1'))
      )
    ).toBe(false);
  });
  it('sends the bearer token, signs with its project, and fails closed when attestation is missing', async () => {
    let requestHeaders: Headers | undefined;
    const fetcher: typeof fetch = async (_url, init) => {
      requestHeaders = new Headers(init?.headers);
      return Response.json({ signature: '0x1234' });
    };
    const client = testTransport(fetcher);
    const credential = await generateCredential();
    credential.nonce = '1';
    await expect(client.request('SignMessage', {}, credential)).rejects.toMatchObject({
      code: 'ATTESTATION_FAILED'
    });
    expect(requestHeaders?.get('Authorization')).toBe('Bearer test-token');
    expect(requestHeaders?.get('Api-Key')).toBeNull();
    expect(requestHeaders?.get('Origin')).toBeNull();
    expect(requestHeaders?.get('OMS-Wallet-Signature')).toContain('scope="prj_test"');
    expect(requestHeaders?.get('X-Attestation-Nonce')).toHaveLength(24);
    expect(() => testTransport(fetcher, 'sk_live_testkey')).toThrow('Debug enclaves');
  });
  it('wraps any fetch failure as UPSTREAM_UNAVAILABLE, so a custom fetch cannot forge a WaaS refusal', async () => {
    const netClient = testTransport(async () => {
      throw new TypeError('fetch failed');
    });
    const unavailable = await netClient.request('SignMessage', {}).catch((error: unknown) => error);
    expect(unavailable).toMatchObject({ code: 'UPSTREAM_UNAVAILABLE', status: 502 });
    // The original network error is kept for logs.
    expect((unavailable as Error).cause).toMatchObject({
      name: 'TypeError',
      message: 'fetch failed'
    });

    // A custom fetch can never forge an attested WaaS refusal.
    const forging = testTransport(async () => {
      throw new UpstreamError(7206, 'Execute');
    });
    const forged = await forging.request('Execute', {}).catch((error: unknown) => error);
    expect(forged).toMatchObject({ code: 'UPSTREAM_UNAVAILABLE' });
    expect(forged).not.toBeInstanceOf(UpstreamError);
  });
});
