import { afterEach, describe, expect, it, vi } from 'vitest';

import { WalletClientImpl } from '../src/clients/walletClient';
import { Networks } from '../src/networks';
import { MemoryStorageManager } from '../src/storageManager';
import { FakeWaas } from './fixtures/fakeWaas.js';
import {
  MockSigner,
  jsonResponse,
  restoreClient,
  seedSession,
  testEnvironment,
  waasErrorResponse
} from './fixtures/helpers.js';
vi.mock('../src/attestedFetch', async (importOriginal) =>
  (await import('./fixtures/signInAttestation')).withoutSignInAttestation(importOriginal)
);
vi.mock('../src/internal/protocol/attestation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/internal/protocol/attestation')>()),
  verifyAttestationDocument: vi.fn(async () => undefined)
}));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function createWallet(trustedPcr0s: string[] | null = null): WalletClientImpl {
  return new WalletClientImpl({
    publishableKey: 'publishable-key',
    projectId: 'project-id',
    environment: testEnvironment(),
    storage: new MemoryStorageManager(),
    redirectAuthStorage: new MemoryStorageManager(),
    credentialSigner: new MockSigner(),
    trustedPcr0s
  });
}

describe('WalletClient errors', () => {
  it.each([
    [7003, 'AnswerIncorrect', 'OMS_REQUEST_FAILED', 400, false],
    [7008, 'CommitmentConsumed', 'OMS_AUTH_COMMITMENT_CONSUMED', 400, false],
    [7200, 'InvalidRequest', 'OMS_REQUEST_FAILED', 400, false],
    [7206, 'PreconditionFailed', 'OMS_REQUEST_FAILED', 400, true],
    [7209, 'StepUpRequired', 'OMS_STEP_UP_REQUIRED', 403, false],
    [7313, 'AddressAlreadyImported', 'OMS_WALLET_ADDRESS_ALREADY_IMPORTED', 409, false],
    [7314, 'TransactionSimulationFailed', 'OMS_REQUEST_FAILED', 400, false],
    [7315, 'GuardRejected', 'OMS_GUARD_REJECTED', 403, false],
    [7316, 'GuardUnavailable', 'OMS_GUARD_UNAVAILABLE', 503, true]
  ])('maps WaaS %i %s to %s', async (waasCode, name, code, status, retryable) => {
    const waas = new FakeWaas();
    waas.install();
    waas.on('CommitVerifier', () =>
      jsonResponse({ code: waasCode, name, message: name, status }, status)
    );

    await expect(
      createWallet().startEmailAuth({ email: 'user@example.com' })
    ).rejects.toMatchObject({
      code,
      status,
      retryable,
      upstreamError: { name, code: String(waasCode) }
    });
  });

  const expired = 'This code can no longer be used. Call startEmailAuth to send a new one.';
  it.each([
    [
      7003,
      'AnswerIncorrect',
      'OMS_CODE_INCORRECT',
      'The code is incorrect. Check it and try again.'
    ],
    [7004, 'ChallengeExpired', 'OMS_CODE_EXPIRED', expired],
    [7005, 'TooManyAttempts', 'OMS_CODE_EXPIRED', expired]
  ])(
    'maps WaaS %i on an email code, keeping the sign-in',
    async (waasCode, name, code, message) => {
      const waas = new FakeWaas();
      waas.install();
      waas.on('CompleteAuth', () =>
        jsonResponse({ code: waasCode, name, message: name, status: 400 }, 400)
      );
      const wallet = createWallet();
      await wallet.startEmailAuth({ email: 'user@example.com' });

      for (let attempt = 1; attempt <= 2; attempt += 1) {
        await expect(wallet.completeEmailAuth({ code: '000000' })).rejects.toMatchObject({
          code,
          message,
          retryable: false,
          upstreamError: { code: String(waasCode) }
        });
      }
      expect(waas.requestsOf('CompleteAuth')).toHaveLength(2);
    }
  );

  it('validates requested session lifetimes locally and accepts 180 days', async () => {
    const waas = new FakeWaas();
    waas.install();
    const wallet = createWallet();

    await expect(
      wallet.startEmailAuth({ email: 'user@example.com', sessionLifetimeSeconds: 0 })
    ).rejects.toMatchObject({ code: 'OMS_VALIDATION_ERROR', operation: 'wallet.startEmailAuth' });
    await expect(
      wallet.startOidcRedirectAuth({
        provider: {
          clientId: 'google-client',
          issuer: 'https://accounts.google.com',
          authorizationUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
          providerRedirectUri: 'https://app.example/callback'
        },
        sessionLifetimeSeconds: 1.5
      })
    ).rejects.toMatchObject({
      code: 'OMS_VALIDATION_ERROR',
      operation: 'wallet.startOidcRedirectAuth'
    });
    await expect(
      wallet.signInWithOidcIdToken({
        idToken: 'invalid-token',
        issuer: 'https://accounts.google.com',
        audience: 'google-client',
        sessionLifetimeSeconds: 15_552_001
      })
    ).rejects.toMatchObject({
      code: 'OMS_VALIDATION_ERROR',
      operation: 'wallet.signInWithOidcIdToken',
      message:
        'wallet.signInWithOidcIdToken requires sessionLifetimeSeconds to be an integer between 1 and 15552000'
    });
    expect(waas.requests).toHaveLength(0);

    await expect(
      wallet.startEmailAuth({ email: 'user@example.com', sessionLifetimeSeconds: 15_552_000 })
    ).resolves.toBeUndefined();
  });

  it('maps an already-imported address from importEncryptedWallet to a stable public error', async () => {
    const waas = new FakeWaas();
    waas.install();
    const wallet = createWallet(['1'.repeat(96)]);
    await wallet.startEmailAuth({ email: 'user@example.com' });
    await wallet.completeEmailAuth({ code: waas.sentCodes.get('user@example.com')! });
    const activeWalletId = wallet.activeWallet?.id;
    waas.on(
      'ImportWallet',
      () =>
        new Response(
          JSON.stringify({
            error: 'AddressAlreadyImported',
            code: 7313,
            msg: 'address already imported',
            status: 400
          }),
          {
            status: 400,
            headers: {
              'Content-Type': 'application/json',
              'X-Attestation-Document': 'document'
            }
          }
        )
    );

    await expect(
      wallet.importEncryptedWallet({
        walletType: 'ethereum',
        keyMaterial: {
          keyId: 'key-1',
          cipherSuite: 'p256-sha256-aes256gcm',
          encapsulatedKey: 'AQID',
          ciphertext: 'BAUG'
        }
      })
    ).rejects.toMatchObject({
      code: 'OMS_WALLET_ADDRESS_ALREADY_IMPORTED',
      operation: 'wallet.importEncryptedWallet',
      status: 409,
      retryable: false,
      upstreamError: { service: 'waas', name: 'AddressAlreadyImported', code: '7313' }
    });
    expect(wallet.activeWallet?.id).toBe(activeWalletId);
  });
});

describe('requests that must not be repeated blindly', () => {
  const writes = [
    ['createWallet', 'CreateWallet', (wallet: WalletClientImpl) => wallet.createWallet()],
    [
      'claimWallet',
      'ClaimWallet',
      (wallet: WalletClientImpl) => wallet.claimWallet({ walletId: 'wallet-2' })
    ],
    [
      'importEncryptedWallet',
      'ImportWallet',
      (wallet: WalletClientImpl) =>
        wallet.importEncryptedWallet({
          walletType: 'ethereum',
          keyMaterial: {
            keyId: 'key-1',
            cipherSuite: 'p256-sha256-aes256gcm',
            encapsulatedKey: 'AQID',
            ciphertext: 'AQID'
          }
        })
    ],
    [
      'authorizeRemoteAccess',
      'AuthorizeRemoteAccess',
      (wallet: WalletClientImpl) =>
        wallet.authorizeRemoteAccess({
          credentialId: '0x' + '22'.repeat(32),
          network: Networks.amoy,
          expiresAt: '2099-01-01T00:00:00Z',
          grants: [{ kind: 'nativeTransfer', limit: 1n }]
        })
    ]
  ] as const;

  /** A session client whose requests of `method` are answered by `answer`, as attested. */
  async function setup(method: string, answer: () => Response | Promise<Response>) {
    const waas = new FakeWaas();
    waas.install();
    waas.on(method, async () => {
      const response = await answer();
      response.headers.set('X-Attestation-Document', 'document');
      return response;
    });
    const storage = new MemoryStorageManager();
    seedSession(storage);
    const wallet = await restoreClient(
      storage,
      () =>
        new WalletClientImpl({
          publishableKey: 'publishable-key',
          projectId: 'project-id',
          environment: testEnvironment(),
          storage,
          credentialSigner: new MockSigner(),
          trustedPcr0s: ['1'.repeat(96)]
        })
    );
    return { waas, wallet };
  }

  const lost = () => Promise.reject(new TypeError('fetch failed'));
  const unsettled = [
    ['a lost answer', lost],
    ['an HTTP 503 from WaaS', () => waasErrorResponse('GuardUnavailable')],
    ['an HTTP 502 from a proxy', () => new Response('<html>', { status: 502 })],
    ['an unreadable answer', () => new Response('not json')],
    ['PreconditionFailed', () => waasErrorResponse('PreconditionFailed')]
  ] as const;

  describe.each(writes)('%s', (operation, method, run) => {
    it.each(unsettled)('reports %s as an unconfirmed outcome', async (_label, answer) => {
      const { wallet } = await setup(method, answer);

      await expect(run(wallet)).rejects.toMatchObject({
        code: 'OMS_WALLET_OUTCOME_UNCONFIRMED',
        operation: `wallet.${operation}`,
        retryable: false,
        message: expect.stringContaining(
          method === 'AuthorizeRemoteAccess' ? 'listAccess' : 'listWallets'
        )
      });
    });

    it('reports a refusal by WaaS as what it is', async () => {
      const { wallet } = await setup(method, () => waasErrorResponse('UsageLimitExceeded'));

      await expect(run(wallet)).rejects.toMatchObject({
        code: 'OMS_REQUEST_FAILED',
        status: 429
      });
    });

    it.each(['ENOTFOUND', 'ECONNREFUSED'])(
      'keeps a request that never left (%s) retryable',
      async (code) => {
        const { wallet } = await setup(method, () =>
          Promise.reject(new TypeError('fetch failed', { cause: { code } }))
        );

        await expect(run(wallet)).rejects.toMatchObject({
          code: 'OMS_REQUEST_FAILED',
          retryable: true
        });
      }
    );

    it('keeps a request made offline retryable', async () => {
      const { wallet } = await setup(method, lost);
      vi.stubGlobal('navigator', { onLine: false });

      await expect(run(wallet)).rejects.toMatchObject({
        code: 'OMS_REQUEST_FAILED',
        retryable: true
      });
    });
  });

  it.each([
    ['CreateWallet', 'OMS_WALLET_OUTCOME_UNCONFIRMED'],
    ['ListWallets', 'OMS_REQUEST_FAILED']
  ])('ends an email attempt whose code was accepted when %s then fails', async (method, code) => {
    const waas = new FakeWaas();
    waas.install();
    waas.walletPageSize = 1;
    if (method === 'ListWallets') {
      waas.addWallet(waas.emailIdentity('user@example.com'), { networkFamily: 'solana' });
      waas.addWallet(waas.emailIdentity('user@example.com'));
    }
    waas.loseAnswer(method);
    const wallet = createWallet();
    await wallet.startEmailAuth({ email: 'user@example.com' });
    const answer = { code: waas.sentCodes.get('user@example.com')! };

    await expect(wallet.completeEmailAuth(answer)).rejects.toMatchObject({ code });
    await expect(wallet.completeEmailAuth(answer)).rejects.toMatchObject({
      code: 'OMS_SESSION_MISSING'
    });
  });
});

describe('redirects', () => {
  // Cloudflare Workers refuse `redirect: 'error'` while building the request.
  class WorkersRequest {
    constructor(_url: string, init?: RequestInit) {
      if (init?.redirect === 'error') throw new TypeError('Invalid redirect value');
    }
  }

  it.each([
    ['error', globalThis.Request],
    ['manual', WorkersRequest]
  ])('are never followed: WaaS requests are sent with %s', async (redirect, request) => {
    vi.stubGlobal('Request', request);
    const waas = new FakeWaas();
    const fetchMock = waas.install();
    waas.on('IsValidMessageSignature', () => jsonResponse({ isValid: true }));
    const storage = new MemoryStorageManager();
    seedSession(storage, {});
    const wallet = await restoreClient(
      storage,
      () =>
        new WalletClientImpl({
          publishableKey: 'publishable-key',
          projectId: 'project-id',
          environment: testEnvironment(),
          storage,
          redirectAuthStorage: new MemoryStorageManager(),
          credentialSigner: new MockSigner(),
          trustedPcr0s: ['1'.repeat(96)]
        })
    );

    await wallet.isValidMessageSignature({
      network: Networks.polygon,
      message: 'hello',
      signature: '0xsig'
    });
    // Signed; the fake holds no credential for the seeded session, so it is refused.
    await wallet.listWallets().catch(() => {});

    expect(waas.methods()).toEqual(
      expect.arrayContaining(['ListWallets', 'IsValidMessageSignature'])
    );
    for (const [, init] of fetchMock.mock.calls) {
      expect((init as RequestInit).redirect).toBe(redirect);
    }
  });
});
