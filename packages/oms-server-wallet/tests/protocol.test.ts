import { describe, expect, it } from 'vitest';
import { canonicalJson } from '../src/json.js';
import {
  chainQuoteSchema,
  credentialId,
  generateCredential,
  signatureHeader
} from '../src/protocol.js';
import { UpstreamError, WalletError } from '../src/errors.js';
import { environmentFromSecretKey } from '../src/environment.js';
import { WaasTransport, boundedText } from '../src/transport.js';
import { StaticAccess, testIndexer } from './helpers.js';

/** A WaaS transport over `fetcher` with a fixed token, trusting the dev debug enclave. */
function testTransport(
  fetcher: typeof fetch,
  apiKey = 'sk_dev_live_testkey',
  access = new StaticAccess()
) {
  return new WaasTransport(
    access,
    environmentFromSecretKey(apiKey),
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
  it.each([
    [200, 'trust policy.'],
    [401, 'trust policy (HTTP 401). Check apiKey and apiSecret, and that the key is active.'],
    [503, 'trust policy (HTTP 503). The request failed before it reached the wallet service.']
  ])('reports the status of an unattested HTTP %i, never its body', async (status, ending) => {
    const client = testTransport(async () => new Response('{"cause":"not proven"}', { status }));

    await expect(client.request('IsValidMessageSignature', {})).rejects.toMatchObject({
      code: 'ATTESTATION_FAILED',
      retryable: false,
      message: `WaaS response could not be verified against the configured enclave ${ending}`
    });
  });

  it.each([
    [
      new UpstreamError(7200, 'Execute', { reason: 'invalid to address', httpStatus: 400 }),
      'WaaS Execute failed (code 7200): invalid to address',
      false
    ],
    [
      new UpstreamError(1003, 'UseWallet', { httpStatus: 401 }),
      'WaaS UseWallet failed (code 1003). Check apiKey and apiSecret, and that the key is active.',
      false
    ],
    [
      new UpstreamError(7207, 'UseWallet', { httpStatus: 401 }),
      'WaaS UseWallet failed (code 7207).',
      false
    ],
    [new UpstreamError(7316, 'SignMessage'), 'WaaS SignMessage failed (code 7316).', true],
    [new WalletError('UPSTREAM_UNAVAILABLE', 'No answer.', 502), 'No answer.', true],
    [new WalletError('WALLET_BUSY', 'Busy.', 409), 'Busy.', false]
  ])('says why and whether to retry: %s', (error, message, retryable) => {
    expect(error).toMatchObject({ message, retryable });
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
