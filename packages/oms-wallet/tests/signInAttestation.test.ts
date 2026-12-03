import { afterEach, describe, expect, it, vi } from 'vitest';

import { WalletClientImpl } from '../src/clients/walletClient';
import { verifyAttestationDocument } from '../src/internal/protocol/attestation';
import { MemoryStorageManager } from '../src/storageManager';
import { MockSigner, requestCount, testCredential, testEnvironment } from './fixtures/helpers';

vi.mock('../src/internal/protocol/attestation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/internal/protocol/attestation')>()),
  verifyAttestationDocument: vi.fn(async () => undefined)
}));

const verify = vi.mocked(verifyAttestationDocument);

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

function attestedResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'X-Attestation-Document': 'document' }
  });
}

const completeAuthBody = {
  identity: { type: 'email', sub: 'user-1' },
  email: 'user@example.com',
  wallets: [],
  credential: testCredential()
};

function createWallet(): WalletClientImpl {
  return new WalletClientImpl({
    publishableKey: 'publishable-key',
    projectId: 'project-id',
    environment: testEnvironment(),
    storage: new MemoryStorageManager(),
    credentialSigner: new MockSigner(),
    trustedPcr0s: ['1'.repeat(96)]
  });
}

function sentHeaders(fetchMock: ReturnType<typeof vi.fn>, call: number): Headers {
  return new Headers((fetchMock.mock.calls[call] as unknown as [string, RequestInit])[1].headers);
}

describe('sign-in attestation', () => {
  it('requires Sequence/2 bound to the signature header on CommitVerifier and CompleteAuth', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) =>
      input.toString().endsWith('/CommitVerifier')
        ? attestedResponse({ verifier: 'verifier-1', challenge: 'challenge-1' })
        : attestedResponse(completeAuthBody)
    );
    vi.stubGlobal('fetch', fetchMock);
    const wallet = createWallet();

    await wallet.startEmailAuth({ email: 'user@example.com' });
    // The sign-in attestation is what is under test; wallet creation after it is not.
    vi.spyOn(wallet as any, 'completeWalletAuth').mockResolvedValue({});
    await wallet.completeEmailAuth({ code: '123456' });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    for (const [call, method] of [
      [0, 'CommitVerifier'],
      [1, 'CompleteAuth']
    ] as const) {
      const sent = sentHeaders(fetchMock, call);
      expect(sent.get('OMS-Wallet-Signature')).toMatch(/^alg="/);
      expect(verify).toHaveBeenNthCalledWith(
        call + 1,
        expect.objectContaining({
          path: expect.stringMatching(new RegExp(`/${method}$`)),
          boundHeader: sent.get('OMS-Wallet-Signature'),
          nonce: sent.get('X-Attestation-Nonce'),
          minimumVersion: 2
        })
      );
    }
  });

  it('sends no code when the CommitVerifier response is not attested', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json({ verifier: 'verifier-1', challenge: 'challenge-1' }, { status: 200 })
      )
    );
    const wallet = createWallet();

    await expect(wallet.startEmailAuth({ email: 'user@example.com' })).rejects.toMatchObject({
      code: 'OMS_ATTESTATION_VERIFICATION_FAILED',
      operation: 'wallet.startEmailAuth'
    });
    await expect(wallet.completeEmailAuth({ code: '123456' })).rejects.toMatchObject({
      message: 'No pending email auth attempt'
    });
  });

  it('ends the email attempt when the CompleteAuth attestation fails', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) =>
      input.toString().endsWith('/CommitVerifier')
        ? attestedResponse({ verifier: 'verifier-1', challenge: 'challenge-1' })
        : attestedResponse(completeAuthBody)
    );
    vi.stubGlobal('fetch', fetchMock);
    const wallet = createWallet();
    await wallet.startEmailAuth({ email: 'user@example.com' });
    verify.mockRejectedValueOnce(new Error('WaaS attestation is not bound to the request'));

    await expect(wallet.completeEmailAuth({ code: '123456' })).rejects.toMatchObject({
      code: 'OMS_ATTESTATION_VERIFICATION_FAILED',
      operation: 'wallet.completeEmailAuth'
    });
    // The answer may already be used, so a retry must restart sign-in instead of resending it.
    await expect(wallet.completeEmailAuth({ code: '123456' })).rejects.toMatchObject({
      message: 'No pending email auth attempt'
    });
    expect(requestCount(fetchMock, '/CompleteAuth')).toBe(1);
  });

  it('keeps the email attempt after an attested error such as a wrong code', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) =>
      input.toString().endsWith('/CommitVerifier')
        ? attestedResponse({ verifier: 'verifier-1', challenge: 'challenge-1' })
        : attestedResponse(
            { code: 7200, name: 'InvalidRequest', message: 'InvalidRequest', status: 400 },
            400
          )
    );
    vi.stubGlobal('fetch', fetchMock);
    const wallet = createWallet();
    await wallet.startEmailAuth({ email: 'user@example.com' });

    await expect(wallet.completeEmailAuth({ code: '000000' })).rejects.toMatchObject({
      code: 'OMS_REQUEST_FAILED'
    });
    await expect(wallet.completeEmailAuth({ code: '123456' })).rejects.toMatchObject({
      code: 'OMS_REQUEST_FAILED'
    });
    expect(requestCount(fetchMock, '/CompleteAuth')).toBe(2);
  });

  it('requires Sequence/2 for OIDC ID-token sign-in', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) =>
      input.toString().endsWith('/CommitVerifier')
        ? attestedResponse({ verifier: 'verifier-1' })
        : attestedResponse({ ...completeAuthBody, identity: { type: 'oidc', sub: 'user-1' } })
    );
    vi.stubGlobal('fetch', fetchMock);
    const wallet = createWallet();
    vi.spyOn(wallet as any, 'completeWalletAuth').mockResolvedValue({});
    const payload = btoa(JSON.stringify({ exp: 4_102_444_800 }))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');

    await wallet.signInWithOidcIdToken({
      idToken: `e30.${payload}.sig`,
      issuer: 'https://issuer.example.com',
      audience: 'client-id'
    });

    expect(verify).toHaveBeenCalledTimes(2);
    for (const [call] of verify.mock.calls.entries()) {
      expect(verify.mock.calls[call][0]).toMatchObject({ minimumVersion: 2 });
    }
  });
});
