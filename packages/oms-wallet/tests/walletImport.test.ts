import { Aes256Gcm, CipherSuite, HkdfSha256 } from '@hpke/core';
import { XWing } from '@hpke/hybridkem-x-wing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { WalletClientImpl } from '../src/clients/walletClient';
import { MemoryStorageManager } from '../src/storageManager';
import { WalletImportCipherSuite } from '../src/types/waas';
import { base64DecodeBytes, base64EncodeBytes } from '../src/internal/protocol/encoding';
import { sealWalletImportPrivateKey, walletImportPlaintext } from '../src/walletImport';
import {
  MockSigner,
  testEnvironment,
  testStorageKeys,
  restoreClient,
  seedSession
} from './fixtures/helpers.js';
import { FakeWaas, type FakeWaasRequest } from './fixtures/fakeWaas.js';
import { testWalletAccount } from './fixtures/walletAccount.js';
import { xWingVectors } from './fixtures/xWingVectors.js';
vi.mock('../src/attestedFetch', async (importOriginal) =>
  (await import('./fixtures/signInAttestation')).withoutSignInAttestation(importOriginal)
);
vi.mock('../src/internal/protocol/attestation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/internal/protocol/attestation')>()),
  verifyAttestationDocument: vi.fn(async () => undefined)
}));

function attested(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    headers: { 'Content-Type': 'application/json', 'X-Attestation-Document': 'document' }
  });
}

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
    const publicKey = base64EncodeBytes(
      new Uint8Array(await kem.serializePublicKey(keyPair.publicKey))
    );
    let decrypted = '';
    const waas = installImportWaas({
      publicKey,
      onImport: async (request) => {
        const suite = new CipherSuite({ kem, kdf: new HkdfSha256(), aead: new Aes256Gcm() });
        const opened = await suite.open(
          {
            recipientKey: keyPair.privateKey,
            enc: base64DecodeBytes(request.body.keyMaterial.encapsulatedKey)
          },
          base64DecodeBytes(request.body.keyMaterial.ciphertext)
        );
        decrypted = new TextDecoder().decode(opened);
        return importedWalletResponse();
      }
    });

    const result = await (
      await createImportWallet()
    ).importWallet({
      type: 'ethereum',
      privateKey: `0x${'01'.repeat(32)}`
    });

    expect(result.wallet).toMatchObject({ id: 'wallet-imported', keyOrigin: 'imported' });
    expect(waas.requestsOf('GetRecipientKey')[0].body).toEqual({
      purpose: 'wallet-import',
      suite: 'mlkem768-x25519-sha256-aes256gcm'
    });
    expect(waas.requestsOf('ImportWallet')[0].body.keyMaterial).toMatchObject({
      keyId: 'key-1',
      suite: 'mlkem768-x25519-sha256-aes256gcm'
    });
    expect(decrypted).toBe(`0x${'01'.repeat(32)}`);
  });

  it('does not take a wallet of another type for the imported one', async () => {
    installImportWaas({
      onImport: () =>
        attested({
          wallet: {
            id: 'wallet-solana',
            networkFamily: 'solana',
            address: 'So1',
            keyOrigin: 'imported'
          }
        })
    });
    const wallet = await createImportWallet();
    const active = wallet.activeWallet;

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
    ).rejects.toMatchObject({ code: 'OMS_WALLET_OUTCOME_UNCONFIRMED' });
    expect(wallet.activeWallet).toEqual(active);
  });

  it('erases the private key bytes when no recipient key can be had', async () => {
    const waas = installImportWaas({ publicKey: '', onImport: () => importedWalletResponse() });
    const wallet = await createImportWallet();
    const fill = vi.spyOn(Uint8Array.prototype, 'fill');

    await expect(
      wallet.importWallet({ type: 'ethereum', privateKey: `0x${'01'.repeat(32)}` })
    ).rejects.toMatchObject({ message: 'Wallet import recipient-key response is incomplete' });

    // The plaintext of an Ethereum key is its hex text.
    expect(fill.mock.contexts).toContainEqual(new Uint8Array(66));
    expect(waas.requestsOf('ImportWallet')).toHaveLength(0);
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
    const waas = installImportWaas({ publicKey: 'AQID' });
    const wallet = await createImportWallet();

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
    expect(waas.requestsOf('GetRecipientKey')[0].body).toEqual({
      purpose: 'wallet-import',
      suite: 'p256-sha256-chacha20poly1305'
    });
    expect(waas.requestsOf('ImportWallet')[0].body).toEqual({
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
  });

  it('activates and persists an imported first wallet during manual wallet selection', async () => {
    const waas = installImportWaas();
    const storage = new MemoryStorageManager();
    const wallet = new WalletClientImpl({
      publishableKey: 'publishable-key',
      projectId: 'project-id',
      environment: testEnvironment(),
      storage,
      credentialSigner: new MockSigner(),
      trustedPcr0s: ['1'.repeat(96)]
    });

    await wallet.startEmailAuth({ email: 'user@example.com' });
    const selection = await wallet.completeEmailAuth({
      code: waas.sentCodes.get('user@example.com')!,
      walletSelection: 'manual'
    });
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
      address: '0x2222222222222222222222222222222222222222',
      keyOrigin: 'imported'
    };
    expect(result).toEqual({ wallet: importedWallet });
    expect(wallet.activeWallet).toEqual(importedWallet);
    expect(wallet.session?.auth).toEqual({ type: 'email', email: 'user@example.com' });
    expect(JSON.parse(storage.get(testStorageKeys.session) ?? 'null')).toMatchObject({
      wallet: importedWallet,
      auth: { type: 'email', email: 'user@example.com' },
      signerCredentialId: `0x04${'11'.repeat(64)}`,
      signerKeyType: 'ecdsa-p256-sha256'
    });
  });
});

function createImportWallet(): Promise<WalletClientImpl> {
  const storage = new MemoryStorageManager();
  seedSession(storage, { wallet: testWalletAccount('wallet-id', '0x' + '11'.repeat(20)) });
  return restoreClient(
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
}

function importedWalletResponse(): Response {
  return attested({
    wallet: {
      id: 'wallet-imported',
      networkFamily: 'evm',
      keyOrigin: 'imported',
      address: '0x2222222222222222222222222222222222222222'
    }
  });
}

function installImportWaas({
  publicKey = 'AQID',
  onImport = importedWalletResponse
}: {
  publicKey?: string;
  onImport?: (request: FakeWaasRequest) => Response | Promise<Response>;
} = {}): FakeWaas {
  const waas = new FakeWaas();
  waas.install();
  waas.on('GetRecipientKey', () => attested({ keyId: 'key-1', publicKey }));
  waas.on('ImportWallet', onImport);
  return waas;
}
