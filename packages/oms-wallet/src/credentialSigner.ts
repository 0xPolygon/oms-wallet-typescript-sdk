import type { Hex } from 'viem';

import { keccak256, toBytes } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

import { bytesToHex } from './internal/protocol/encoding.js';
import { nextWalletNonce } from './internal/protocol/requestSigning.js';

export type CredentialSigningAlgorithm = 'ecdsa-p256-sha256' | 'ecdsa-p256k-eip191';

export interface CredentialSigner {
  readonly signingAlgorithm: CredentialSigningAlgorithm;
  credentialId(): Promise<string>;
  nextNonce(): Promise<string>;
  sign(preimage: string): Promise<string>;
  hasCredential?(): Promise<boolean>;
  clear?(): Promise<void>;
}

interface StoredWebCryptoCredential {
  id: string;
  signingAlgorithm: 'ecdsa-p256-sha256';
  credentialId: string;
  keyPair: CryptoKeyPair;
  nonce: string;
}

const credentialDbName = 'oms-wallet-sdk';
const credentialStoreName = 'credentials';
const defaultWebCryptoCredentialId = 'default-webcrypto-p256';

export class WebCryptoP256CredentialSigner implements CredentialSigner {
  readonly signingAlgorithm = 'ecdsa-p256-sha256' as const;

  /** The key in use, as last read from or written to the store. */
  private record?: StoredWebCryptoCredential;
  private initialized?: Promise<void>;

  constructor(private readonly id = defaultWebCryptoCredentialId) {}

  async credentialId(): Promise<string> {
    await this.ensureInitialized();
    // Another tab may have removed or replaced the shared key since this signer loaded it. A
    // removed key resets this signer, and the next use loads or creates one.
    const stored = await this.load();
    if (stored) this.record = stored;
    else if (stored === null) this.reset();
    if (!this.record) throw new Error('WebCrypto credential signer was cleared');
    return this.record.credentialId;
  }

  async nextNonce(): Promise<string> {
    await this.ensureInitialized();

    const nonce = await withStore('readwrite', async (store) => {
      const stored = await idbRequestToPromise<StoredWebCryptoCredential | undefined>(
        store.get(this.id)
      );
      if (!isUsableStoredCredential(stored)) {
        // Removed elsewhere (another tab signed out): the next use loads or creates a key again.
        this.reset();
        throw new Error('WebCrypto credential signer was cleared');
      }
      const record = withNextNonce(stored);
      this.record = record;
      await idbRequestToPromise(store.put(record));
      return record.nonce;
    });
    if (nonce !== undefined) return nonce;

    this.record = withNextNonce(this.record!);
    return this.record.nonce;
  }

  async sign(preimage: string): Promise<string> {
    await this.ensureInitialized();
    const signature = await crypto.subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' },
      this.record!.keyPair.privateKey,
      new TextEncoder().encode(preimage)
    );
    return `0x${bytesToHex(new Uint8Array(signature))}`;
  }

  async hasCredential(): Promise<boolean> {
    // The stored key is shared with other tabs, so it decides; without IndexedDB only memory has one.
    const stored = await this.load();
    return stored === undefined ? !!this.record : !!stored;
  }

  async clear(): Promise<void> {
    this.reset();
    await withStore('readwrite', async (store) => {
      store.delete(this.id);
    });
  }

  private async ensureInitialized(): Promise<void> {
    this.initialized ??= this.loadOrCreate();
    await this.initialized;
  }

  private async loadOrCreate(): Promise<void> {
    assertWebCryptoSupport();

    const stored = await this.load();
    if (stored) {
      this.record = stored;
      return;
    }

    const keyPair = (await crypto.subtle.generateKey(
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['sign', 'verify']
    )) as CryptoKeyPair;
    const publicKey = await crypto.subtle.exportKey('raw', keyPair.publicKey);
    this.record = {
      id: this.id,
      signingAlgorithm: this.signingAlgorithm,
      credentialId: `0x${bytesToHex(new Uint8Array(publicKey))}`,
      keyPair,
      nonce: '0'
    };

    // Another tab may have stored a key meanwhile; it wins.
    await withStore('readwrite', async (store) => {
      const existing = await idbRequestToPromise<StoredWebCryptoCredential | undefined>(
        store.get(this.id)
      );
      if (isUsableStoredCredential(existing)) {
        this.record = existing;
        return;
      }
      if (!this.record) throw new Error('WebCrypto credential signer is not initialized');
      await idbRequestToPromise(store.put(this.record));
    });
  }

  /** The stored key, `null` when there is none, or `undefined` without IndexedDB. */
  private load(): Promise<StoredWebCryptoCredential | null | undefined> {
    return withStore('readonly', async (store) => {
      const stored = await idbRequestToPromise<StoredWebCryptoCredential | undefined>(
        store.get(this.id)
      );
      return isUsableStoredCredential(stored) ? stored : null;
    });
  }

  private reset(): void {
    this.record = undefined;
    this.initialized = undefined;
  }
}

export class EthereumPrivateKeyCredentialSigner implements CredentialSigner {
  readonly signingAlgorithm = 'ecdsa-p256k-eip191' as const;
  private nonce = 0n;

  constructor(private readonly privateKey: Uint8Array) {}

  async credentialId(): Promise<string> {
    return privateKeyToAccount(privateKeyBytesToHex(this.privateKey)).address;
  }

  async nextNonce(): Promise<string> {
    this.nonce = nextWalletNonce(this.nonce);
    return this.nonce.toString();
  }

  async sign(preimage: string): Promise<string> {
    const digest = keccak256(toBytes(preimage));
    return privateKeyToAccount(privateKeyBytesToHex(this.privateKey)).signMessage({
      message: digest
    });
  }
}

function privateKeyBytesToHex(privateKey: Uint8Array): Hex {
  return `0x${bytesToHex(privateKey)}` as Hex;
}

function assertWebCryptoSupport(): void {
  if (!globalThis.crypto?.subtle) {
    throw new Error('WebCrypto SubtleCrypto is required for the default OMS credential signer');
  }
}

/**
 * Deletes the stored WebCrypto credential `id` only while it is `credentialId`, reading and deleting
 * in one IndexedDB transaction, so a credential another tab stored meanwhile (a newer sign-in) is
 * kept. A signer holding the deleted key notices on its next use. Returns false without IndexedDB,
 * where the key lives only in the signer's memory.
 */
export async function deleteStoredWebCryptoCredential(
  id: string,
  credentialId: string
): Promise<boolean> {
  const ran = await withStore('readwrite', async (store) => {
    const stored = await idbRequestToPromise<StoredWebCryptoCredential | undefined>(store.get(id));
    if (stored && sameCredentialId(stored.credentialId, credentialId)) {
      await idbRequestToPromise(store.delete(id));
    }
    return true;
  });
  return ran ?? false;
}

function sameCredentialId(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

function isUsableStoredCredential(
  stored: StoredWebCryptoCredential | undefined
): stored is StoredWebCryptoCredential {
  return Boolean(
    stored &&
    stored.signingAlgorithm === 'ecdsa-p256-sha256' &&
    stored.credentialId.startsWith('0x04') &&
    stored.keyPair?.privateKey &&
    stored.keyPair.privateKey.extractable === false
  );
}

function withNextNonce(record: StoredWebCryptoCredential): StoredWebCryptoCredential {
  let nonce = 0n;
  try {
    nonce = BigInt(record.nonce);
  } catch {
    // An unreadable stored nonce counts from zero; the next one is taken from the clock.
  }
  return { ...record, nonce: nextWalletNonce(nonce).toString() };
}

/** Runs `run` in one transaction on the credential store; `undefined` without IndexedDB. */
async function withStore<T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => Promise<T>
): Promise<T | undefined> {
  const db = await openCredentialDb();
  if (!db) return undefined;

  try {
    const tx = db.transaction(credentialStoreName, mode);
    const txDone = idbTransactionToPromise(tx);
    const result = await run(tx.objectStore(credentialStoreName));
    await txDone;
    return result;
  } finally {
    db.close();
  }
}

async function openCredentialDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return null;

  const request = indexedDB.open(credentialDbName, 1);
  request.onupgradeneeded = () => {
    const db = request.result;
    if (!db.objectStoreNames.contains(credentialStoreName)) {
      db.createObjectStore(credentialStoreName, { keyPath: 'id' });
    }
  };
  return idbRequestToPromise(request);
}

function idbRequestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function idbTransactionToPromise(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
}
