import { afterEach, describe, expect, it, vi } from 'vitest';

import { WalletClientImpl } from '../src/clients/walletClient';
import { Waas } from '../src/generated/waas.gen';
import { MemoryStorageManager } from '../src/storageManager';
import { FakeWaas } from './fixtures/fakeWaas.js';
import { MockSigner, jsonResponse, testEnvironment } from './fixtures/helpers.js';
vi.mock('../src/attestation', async (importOriginal) =>
  (await import('./fixtures/signInAttestation')).withoutSignInAttestation(importOriginal)
);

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
  it('maps a consumed auth commitment to a specific error and clears the pending attempt', async () => {
    const waas = new FakeWaas();
    waas.install();
    waas.on('CompleteAuth', () =>
      jsonResponse(
        {
          code: 7008,
          name: 'CommitmentConsumed',
          message: 'The authentication commitment has already been used',
          status: 400
        },
        400
      )
    );
    const wallet = createWallet();
    await wallet.startEmailAuth({ email: 'user@example.com' });
    const code = waas.sentCodes.get('user@example.com')!;

    await expect(wallet.completeEmailAuth({ code })).rejects.toMatchObject({
      code: 'OMS_AUTH_COMMITMENT_CONSUMED',
      operation: 'wallet.completeEmailAuth',
      status: 400,
      retryable: false
    });
    await expect(wallet.completeEmailAuth({ code })).rejects.toMatchObject({
      code: 'OMS_SESSION_MISSING',
      operation: 'wallet.completeEmailAuth',
      message: 'No pending email auth attempt'
    });
    expect(waas.requestsOf('CompleteAuth')).toHaveLength(1);
  });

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
    // An unattested generated client lets the WaaS error body be parsed exactly as the wire returns it.
    const importFetch = vi.fn(async () =>
      jsonResponse(
        {
          error: 'AddressAlreadyImported',
          code: 7313,
          msg: 'address already imported',
          status: 400
        },
        400
      )
    );
    (wallet as any).walletImportClient = new Waas('https://wallet.example', importFetch);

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
