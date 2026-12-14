import { Aes256Gcm, CipherSuite, HkdfSha256 } from '@hpke/core';
import { XWing } from '@hpke/hybridkem-x-wing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { WalletClientImpl } from '../src/clients/walletClient';
import type { GetRecipientKeyRequest, ImportWalletRequest } from '../src/generated/waas.gen';
import { MemoryStorageManager } from '../src/storageManager';
import { WalletImportCipherSuite } from '../src/types/waas';
import { base64DecodeBytes, base64EncodeBytes } from '../src/internal/protocol/encoding';
import { sealWalletImportPrivateKey, walletImportPlaintext } from '../src/walletImport';
import {
  MockSigner,
  createWalletWithSession,
  jsonResponse,
  testCredential,
  testEnvironment,
  testStorageKeys
} from './fixtures/helpers.js';
import { xWingVectors } from './fixtures/xWingVectors.js';
vi.mock('../src/attestation', async (importOriginal) =>
  (await import('./fixtures/signInAttestation')).withoutSignInAttestation(importOriginal)
);

function hexBytes(hex: string): Uint8Array {
  return Uint8Array.from(hex.match(/../g)!, (byte) => Number.parseInt(byte, 16));
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('wallet import', () => {
  it('seals with X-Wing and AES-256-GCM', async () => {
    const kem = new XWing();
    const keyPair = await kem.generateKeyPair();
    const publicKey = base64EncodeBytes(
      new Uint8Array(await kem.serializePublicKey(keyPair.publicKey))
    );
    const plaintext = walletImportPlaintext({
      type: 'ethereum',
      privateKey: `0x${'01'.repeat(32)}`
    });

    const sealed = await sealWalletImportPrivateKey(publicKey, plaintext);
    const suite = new CipherSuite({ kem, kdf: new HkdfSha256(), aead: new Aes256Gcm() });
    const opened = await suite.open(
      {
        recipientKey: keyPair.privateKey,
        enc: base64DecodeBytes(sealed.encapsulatedKey)
      },
      base64DecodeBytes(sealed.ciphertext)
    );

    expect(base64DecodeBytes(sealed.encapsulatedKey)).toHaveLength(1120);
    expect(new Uint8Array(opened)).toEqual(plaintext);
  });

  it.each(xWingVectors.map((vector, index) => [index, vector] as const))(
    'encapsulates Go X-Wing vector %i',
    async (_, vector) => {
      const kem = new XWing();
      const { enc, sharedSecret } = await kem.encap({
        recipientPublicKey: await kem.deserializePublicKey(hexBytes(vector.pkRm)),
        ekm: hexBytes(vector.ikmE)
      });
      expect(new Uint8Array(enc)).toEqual(hexBytes(vector.enc));
      expect(new Uint8Array(sharedSecret)).toEqual(hexBytes(vector.sharedSecret));
    }
  );

  it('refuses a recipient key that is not an X-Wing public key', async () => {
    await expect(
      sealWalletImportPrivateKey(base64EncodeBytes(new Uint8Array(91)), new Uint8Array(32))
    ).rejects.toThrow('recipient publicKey is not an X-Wing public key');
  });

  it('imports a private key sealed to an X-Wing recipient key', async () => {
    const kem = new XWing();
    const keyPair = await kem.generateKeyPair();
    const wallet = createWalletWithSession();
    const getRecipientKey = vi.fn(async (request: GetRecipientKeyRequest) => {
      expect(request).toEqual({
        purpose: 'wallet-import',
        suite: 'mlkem768-x25519-sha256-aes256gcm'
      });
      return {
        keyId: 'key-1',
        publicKey: base64EncodeBytes(
          new Uint8Array(await kem.serializePublicKey(keyPair.publicKey))
        )
      };
    });
    const importWallet = vi.fn(async (request: ImportWalletRequest) => {
      const suite = new CipherSuite({ kem, kdf: new HkdfSha256(), aead: new Aes256Gcm() });
      const opened = await suite.open(
        {
          recipientKey: keyPair.privateKey,
          enc: base64DecodeBytes(request.keyMaterial.encapsulatedKey)
        },
        base64DecodeBytes(request.keyMaterial.ciphertext)
      );
      expect(new TextDecoder().decode(opened)).toBe(`0x${'01'.repeat(32)}`);
      expect(request.keyMaterial).toMatchObject({
        keyId: 'key-1',
        suite: 'mlkem768-x25519-sha256-aes256gcm'
      });
      return {
        wallet: {
          id: 'wallet-imported',
          networkFamily: 'evm',
          keyOrigin: 'imported',
          address: '0x2222222222222222222222222222222222222222'
        }
      };
    });
    (wallet as any).walletImportClient = { getRecipientKey, importWallet };

    const result = await wallet.importWallet({
      type: 'ethereum',
      privateKey: `0x${'01'.repeat(32)}`
    });

    expect(result.wallet).toMatchObject({ id: 'wallet-imported', keyOrigin: 'imported' });
    expect(importWallet).toHaveBeenCalledOnce();
  });

  it('accepts secp256k1 hex keys for Tron imports and rejects invalid ones', () => {
    const privateKey = `0x${'01'.repeat(32)}`;

    expect(walletImportPlaintext({ type: 'tron', privateKey })).toEqual(
      new TextEncoder().encode(privateKey)
    );
    expect(walletImportPlaintext({ type: 'tron', privateKey: new Uint8Array(32).fill(1) })).toEqual(
      new Uint8Array(32).fill(1)
    );
    expect(() => walletImportPlaintext({ type: 'tron', privateKey: '0x1234' })).toThrow(
      'Tron privateKey must be 32 bytes or 64 hexadecimal characters'
    );
    expect(() => walletImportPlaintext({ type: 'tron', privateKey: '00'.repeat(32) })).toThrow(
      'Tron privateKey is outside the valid secp256k1 scalar range'
    );
  });

  it('passes Privy HPKE export material through with the matching recipient-key suite', async () => {
    const wallet = createWalletWithSession();
    const getRecipientKey = vi.fn(async (request: GetRecipientKeyRequest) => {
      expect(request).toEqual({
        purpose: 'wallet-import',
        suite: 'p256-sha256-chacha20poly1305'
      });
      return { keyId: 'key-1', publicKey: 'AQID' };
    });
    const importWallet = vi.fn(async (request: ImportWalletRequest) => {
      expect(request).toEqual({
        networkFamily: 'evm',
        format: 'private-key',
        keyMaterial: {
          keyId: 'key-1',
          suite: 'p256-sha256-chacha20poly1305',
          encapsulatedKey: 'BAUG',
          ciphertext: 'BwgJ'
        },
        reference: 'Privy wallet'
      });
      return {
        wallet: {
          id: 'wallet-imported',
          networkFamily: 'evm',
          keyOrigin: 'imported',
          address: '0x2222222222222222222222222222222222222222'
        }
      };
    });
    (wallet as any).walletImportClient = { getRecipientKey, importWallet };

    const recipient = await wallet.getWalletImportRecipientKey({
      cipherSuite: WalletImportCipherSuite.P256Sha256ChaCha20Poly1305
    });
    const result = await wallet.importEncryptedWallet({
      walletType: 'ethereum',
      reference: 'Privy wallet',
      keyMaterial: {
        keyId: recipient.keyId,
        cipherSuite: recipient.cipherSuite,
        encapsulatedKey: 'BAUG',
        ciphertext: 'BwgJ'
      }
    });

    expect(recipient).toEqual({
      keyId: 'key-1',
      cipherSuite: WalletImportCipherSuite.P256Sha256ChaCha20Poly1305,
      publicKey: 'AQID'
    });
    expect(result.wallet).toMatchObject({ id: 'wallet-imported', keyOrigin: 'imported' });
    expect(getRecipientKey).toHaveBeenCalledOnce();
    expect(importWallet).toHaveBeenCalledOnce();
  });

  it('activates and persists an imported first wallet during manual wallet selection', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = input.toString();
      if (url.endsWith('/CommitVerifier')) {
        return jsonResponse({ verifier: 'verifier-1', challenge: 'challenge-1' });
      }
      if (url.endsWith('/CompleteAuth')) {
        return jsonResponse({
          identity: { type: 'email', sub: 'user-1' },
          email: 'user@example.com',
          wallets: [],
          credential: testCredential()
        });
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    const storage = new MemoryStorageManager();
    const wallet = new WalletClientImpl({
      publishableKey: 'publishable-key',
      projectId: 'project-id',
      environment: testEnvironment(),
      storage,
      credentialSigner: new MockSigner(),
      trustedPcr0s: ['1'.repeat(96)]
    });
    const importWallet = vi.fn(async () => ({
      wallet: {
        id: 'wallet-imported',
        networkFamily: 'evm',
        keyOrigin: 'imported',
        address: '0x3333333333333333333333333333333333333333'
      }
    }));
    (wallet as any).walletImportClient = { importWallet };

    await wallet.startEmailAuth({ email: 'user@example.com' });
    const selection = await wallet.completeEmailAuth({ code: '123456', walletSelection: 'manual' });
    expect(selection).toMatchObject({ wallets: [] });
    expect(wallet.activeWallet).toBeUndefined();

    const result = await wallet.importEncryptedWallet({
      walletType: 'ethereum',
      keyMaterial: {
        keyId: 'key-1',
        cipherSuite: 'p256-sha256-aes256gcm',
        encapsulatedKey: 'AQID',
        ciphertext: 'BAUG'
      }
    });

    const importedWallet = {
      id: 'wallet-imported',
      type: 'ethereum',
      address: '0x3333333333333333333333333333333333333333',
      keyOrigin: 'imported'
    };
    expect(importWallet).toHaveBeenCalledOnce();
    expect(result).toEqual({ wallet: importedWallet });
    expect(wallet.activeWallet).toEqual(importedWallet);
    expect(wallet.session).toEqual({
      expiresAt: '2099-01-01T00:00:00Z',
      auth: { type: 'email', email: 'user@example.com' }
    });
    expect(JSON.parse(storage.get(testStorageKeys.session) ?? 'null')).toMatchObject({
      wallet: importedWallet,
      expiresAt: '2099-01-01T00:00:00Z',
      auth: { type: 'email', email: 'user@example.com' },
      signerCredentialId: `0x04${'11'.repeat(64)}`,
      signerKeyType: 'ecdsa-p256-sha256'
    });
  });
});
