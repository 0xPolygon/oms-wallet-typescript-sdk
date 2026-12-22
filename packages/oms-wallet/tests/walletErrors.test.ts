import { afterEach, describe, expect, it, vi } from 'vitest';

import { WalletClientImpl } from '../src/clients/walletClient';
import { MemoryStorageManager } from '../src/storageManager';
import { FakeWaas } from './fixtures/fakeWaas.js';
import { MockSigner, jsonResponse, testEnvironment } from './fixtures/helpers.js';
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
