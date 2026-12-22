import { afterEach, describe, expect, it, vi } from 'vitest';

import { OMSWalletValidationError } from '../src/errors';
import { Networks } from '../src/networks';
import { OMSWallet } from '../src/omsWallet';
import { MemoryStorageManager } from '../src/storageManager';
import { FakeWaas } from './fixtures/fakeWaas.js';
import { MockSigner } from './fixtures/helpers.js';
vi.mock('../src/attestedFetch', async (importOriginal) =>
  (await import('./fixtures/signInAttestation')).withoutSignInAttestation(importOriginal)
);

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** A dev sandbox key of `project`; `keyId` tells keys of one project apart. */
function publishableKey(project: string, keyId = 'key1'): string {
  return `pk_dev_sdbx_${project}_${keyId}`;
}

/** A stand-in for the browser's localStorage. */
function stubLocalStorage(): void {
  const items = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    removeItem: (key: string) => void items.delete(key)
  });
}

describe('OMSWallet instances', () => {
  it('share one wallet in a browser, where the default storage and signing key are shared, but not across projects or environments', () => {
    stubLocalStorage();
    vi.stubGlobal('indexedDB', {});

    const first = new OMSWallet({ publishableKey: publishableKey('browser') });
    const second = new OMSWallet({ publishableKey: publishableKey('browser') });
    const otherProject = new OMSWallet({ publishableKey: publishableKey('browserother') });
    const otherEnvironment = new OMSWallet({ publishableKey: 'pk_sdbx_browser_key1' });

    expect(second.wallet).toBe(first.wallet);
    expect(second.indexer).toBe(first.indexer);
    expect(otherProject.wallet).not.toBe(first.wallet);
    expect(otherEnvironment.wallet).not.toBe(first.wallet);
  });

  it('stay separate sessions where the default session lives only in memory, as in Node', () => {
    // A server that builds one instance per user relies on this.
    expect(globalThis.localStorage).toBeUndefined();

    const firstUser = new OMSWallet({ publishableKey: publishableKey('server') });
    const secondUser = new OMSWallet({ publishableKey: publishableKey('server') });

    expect(secondUser.wallet).not.toBe(firstUser.wallet);
  });

  it('share one wallet for the same custom storage and signer, and not for others', () => {
    const storage = new MemoryStorageManager();
    const signer = new MockSigner();

    const first = new OMSWallet({
      publishableKey: publishableKey('custom'),
      storage,
      credentialSigner: signer
    });
    const second = new OMSWallet({
      publishableKey: publishableKey('custom'),
      storage,
      credentialSigner: signer
    });
    const otherUser = new OMSWallet({
      publishableKey: publishableKey('custom'),
      storage: new MemoryStorageManager(),
      credentialSigner: new MockSigner()
    });

    expect(second.wallet).toBe(first.wallet);
    expect(otherUser.wallet).not.toBe(first.wallet);
  });

  it.each([
    { label: 'a different signer', credentialSigner: () => new MockSigner() },
    { label: 'the default in-memory signer', credentialSigner: () => undefined }
  ])('refuse to share one storage with $label', ({ credentialSigner }) => {
    // Two signers saving their sessions in one storage would overwrite each other's.
    const storage = new MemoryStorageManager();
    new OMSWallet({
      publishableKey: publishableKey('clash'),
      storage,
      credentialSigner: credentialSigner()
    });

    expect(
      () =>
        new OMSWallet({
          publishableKey: publishableKey('clash'),
          storage,
          credentialSigner: credentialSigner()
        })
    ).toThrow(OMSWalletValidationError);
  });

  it('refuse to share one storage with a different attestationPolicy', () => {
    // The shared wallet would otherwise import under the policy of whichever instance came first.
    const storage = new MemoryStorageManager();
    const credentialSigner = new MockSigner();
    const key = publishableKey('policy');
    const first = new OMSWallet({ publishableKey: key, storage, credentialSigner });

    expect(
      new OMSWallet({ publishableKey: key, storage, credentialSigner, attestationPolicy: 'pinned' })
        .wallet
    ).toBe(first.wallet);
    expect(
      () =>
        new OMSWallet({
          publishableKey: key,
          storage,
          credentialSigner,
          attestationPolicy: 'council'
        })
    ).toThrow(OMSWalletValidationError);
  });

  it('reject an unknown attestationPolicy', () => {
    expect(
      () =>
        new OMSWallet({
          publishableKey: publishableKey('policy'),
          storage: new MemoryStorageManager(),
          attestationPolicy: 'Council' as 'council'
        })
    ).toThrow('attestationPolicy must be "pinned", "council" or "both".');
  });

  it('keep the session when the key of the same project changes, and send the new key', async () => {
    const waas = new FakeWaas();
    const fetchMock = waas.install();
    const storage = new MemoryStorageManager();
    const signer = new MockSigner();
    const first = new OMSWallet({
      publishableKey: publishableKey('rotated', 'old'),
      storage,
      credentialSigner: signer
    });
    await first.wallet.startEmailAuth({ email: 'user@example.com' });
    await first.wallet.completeEmailAuth({ code: waas.sentCodes.get('user@example.com')! });
    const walletId = first.wallet.activeWallet!.id;

    // The session belongs to the project and environment, not to a key.
    const rotated = new OMSWallet({
      publishableKey: publishableKey('rotated', 'new'),
      storage,
      credentialSigner: signer
    });
    await rotated.wallet.signMessage({ network: Networks.polygon, message: 'hello' });

    expect(rotated.wallet).toBe(first.wallet);
    expect(first.wallet.activeWallet?.id).toBe(walletId);
    const [, init] = fetchMock.mock.calls
      .filter(([input]) => input.toString().endsWith('/SignMessage'))
      .at(-1)!;
    expect((init?.headers as Record<string, string>)['Api-Key']).toBe(
      publishableKey('rotated', 'new')
    );
  });
});
