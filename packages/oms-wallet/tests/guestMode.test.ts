import { createHash } from 'node:crypto';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { WalletClientImpl } from '../src/clients/walletClient';
import { MemoryStorageManager } from '../src/storageManager';
import {
  MockSigner,
  jsonResponse,
  testCredential,
  testEnvironment,
  testStorageKeys,
  waasErrorResponse
} from './fixtures/helpers.js';
vi.mock('../src/attestation', async (importOriginal) =>
  (await import('./fixtures/signInAttestation')).withoutSignInAttestation(importOriginal)
);

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const MAIN_CREDENTIAL = '0x04' + '11'.repeat(64);
const GUEST_CREDENTIAL = '0x04' + '33'.repeat(64);
const GUEST_WALLET = {
  id: 'guest-wallet',
  networkFamily: 'evm',
  keyOrigin: 'enclave',
  address: '0x3333333333333333333333333333333333333333'
};

class ClearableSigner extends MockSigner {
  cleared = 0;

  async clear(): Promise<void> {
    this.cleared += 1;
  }
}

type Request = { method: string; body: Record<string, unknown> };
type Answer = (method: string, body: Record<string, unknown>) => Response | undefined;

/** Answers guest sign-in and wallet requests; `answer` overrides any method. */
function stubWaas(answer: Answer = () => undefined): Request[] {
  const requests: Request[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const method = input.toString().split('/').pop()!;
      const body = JSON.parse(init?.body as string) as Record<string, unknown>;
      requests.push({ method, body });
      const answered = answer(method, body);
      if (answered) return answered;
      switch (method) {
        case 'CommitVerifier':
          return jsonResponse(
            body.identityType === 'device'
              ? { verifier: 'key-hash', challenge: '' }
              : { verifier: 'v-1', challenge: 'client-salt' }
          );
        case 'CompleteAuth':
          return jsonResponse({
            identity: { type: 'device', sub: '0xkeyhash' },
            wallets: [],
            credential: testCredential()
          });
        case 'CreateWallet':
        case 'UseWallet':
          return jsonResponse({ wallet: GUEST_WALLET });
        default:
          throw new Error(`Unexpected request: ${method}`);
      }
    })
  );
  return requests;
}

function createWallet(
  options: {
    storage?: MemoryStorageManager;
    main?: ClearableSigner;
    guest?: ClearableSigner | null;
  } = {}
) {
  const main = options.main ?? new ClearableSigner(MAIN_CREDENTIAL);
  const guest =
    options.guest === null ? undefined : (options.guest ?? new ClearableSigner(GUEST_CREDENTIAL));
  const wallet = new WalletClientImpl({
    publishableKey: 'publishable-key',
    projectId: 'project-id',
    environment: testEnvironment(),
    storage: options.storage ?? new MemoryStorageManager(),
    credentialSigner: main,
    guestCredentialSigner: guest,
    trustedPcr0s: null
  });
  return { wallet, main, guest };
}

function signedWith(signer: MockSigner): number {
  return signer.preimages.length;
}

describe('guest mode', () => {
  it('signs in with the guest key, creating the wallet once and reusing it after sign-out', async () => {
    const requests = stubWaas();
    const storage = new MemoryStorageManager();
    const { wallet, main, guest } = createWallet({ storage });

    const first = await wallet.signInAsGuest();

    expect(first.wallet.id).toBe('guest-wallet');
    expect(wallet.session?.auth).toEqual({ type: 'guest', email: undefined });
    expect(requests.map((request) => request.method)).toEqual([
      'CommitVerifier',
      'CompleteAuth',
      'CreateWallet'
    ]);
    expect(requests[0]!.body).toEqual({ identityType: 'device', authMode: 'device', metadata: {} });
    expect(requests[1]!.body).toMatchObject({
      identityType: 'device',
      authMode: 'device',
      verifier: 'key-hash',
      answer: ''
    });
    expect(signedWith(main)).toBe(0);
    expect(signedWith(guest!)).toBe(3);
    expect(JSON.parse(storage.get(testStorageKeys.session)!)).toMatchObject({
      signerSlot: 'guest'
    });

    await wallet.signOut();
    expect(guest!.cleared).toBe(0);
    expect(main.cleared).toBe(2);

    requests.length = 0;
    await wallet.signInAsGuest();
    expect(requests.map((request) => request.method)).toEqual([
      'CommitVerifier',
      'CompleteAuth',
      'UseWallet'
    ]);
    expect(requests[2]!.body).toEqual({ walletId: 'guest-wallet' });
  });

  it('restores a stored guest session signing with the guest key', async () => {
    stubWaas();
    const storage = new MemoryStorageManager();
    await createWallet({ storage }).wallet.signInAsGuest();

    const { wallet, main, guest } = createWallet({ storage });
    expect(wallet.session?.auth).toEqual({ type: 'guest', email: undefined });
    await wallet.listWallets().catch(() => {});
    expect(signedWith(main)).toBe(0);
    expect(signedWith(guest!)).toBeGreaterThan(0);
  });

  it('never replaces a guest wallet the key no longer reaches', async () => {
    const storage = new MemoryStorageManager();
    stubWaas();
    await createWallet({ storage }).wallet.signInAsGuest();

    const requests = stubWaas((method) =>
      method === 'UseWallet' ? waasErrorResponse('Unauthorized') : undefined
    );
    const { wallet } = createWallet({ storage });
    await wallet.signOut();
    await expect(wallet.signInAsGuest()).rejects.toMatchObject({
      code: 'OMS_GUEST_WALLET_UNREACHABLE',
      operation: 'wallet.signInAsGuest'
    });
    expect(requests.map((request) => request.method)).not.toContain('CreateWallet');
    expect(wallet.session).toBeUndefined();
  });

  it('needs a guest signer next to a custom credential signer', async () => {
    const { wallet } = createWallet({ guest: null });
    await expect(wallet.signInAsGuest()).rejects.toMatchObject({
      name: 'OMSWalletValidationError',
      operation: 'wallet.signInAsGuest'
    });
  });

  it('signs in again with the guest key when WaaS ends the credential', async () => {
    let listed = 0;
    const requests = stubWaas((method) => {
      if (method !== 'ListAccounts') return undefined;
      listed += 1;
      return listed === 1 ? waasErrorResponse('KeyExpired') : jsonResponse({ accounts: [] });
    });
    const { wallet } = createWallet();
    await wallet.signInAsGuest();
    requests.length = 0;

    await expect(wallet.listAccounts()).rejects.toMatchObject({ status: 400 });

    expect(requests.map((request) => request.method)).toEqual([
      'ListAccounts',
      'CommitVerifier',
      'CompleteAuth',
      'UseWallet'
    ]);
    expect(wallet.session?.auth).toEqual({ type: 'guest', email: undefined });
    await expect(wallet.listAccounts()).resolves.toEqual([]);
  });

  it('adopts a guest sign-in another tab stored instead of signing in again', async () => {
    let listed = 0;
    const requests = stubWaas((method) => {
      if (method !== 'ListAccounts') return undefined;
      listed += 1;
      return listed === 1 ? waasErrorResponse('KeyExpired') : jsonResponse({ accounts: [] });
    });
    const storage = new MemoryStorageManager();
    const { wallet } = createWallet({ storage });
    await wallet.signInAsGuest();
    const stored = JSON.parse(storage.get(testStorageKeys.session)!);
    const renewedAt = new Date(Date.parse(stored.expiresAt) + 60_000).toISOString();
    storage.set(testStorageKeys.session, JSON.stringify({ ...stored, expiresAt: renewedAt }));
    requests.length = 0;

    await expect(wallet.listAccounts()).rejects.toMatchObject({ status: 400 });

    expect(requests.map((request) => request.method)).toEqual(['ListAccounts']);
    expect(wallet.session?.expiresAt).toBe(renewedAt);
  });

  it('upgrades by linking an email: the account takes over the guest wallet and session', async () => {
    let linkAttempts = 0;
    const requests = stubWaas((method) => {
      if (method !== 'LinkAndSwitchAccount') return undefined;
      linkAttempts += 1;
      if (linkAttempts === 1) return waasErrorResponse('StepUpRequired');
      return jsonResponse({
        identity: { type: 'email', sub: 'user@example.com' },
        wallets: [GUEST_WALLET],
        email: 'user@example.com',
        credential: testCredential()
      });
    });
    const storage = new MemoryStorageManager();
    const { wallet, guest } = createWallet({ storage });
    await wallet.signInAsGuest();
    requests.length = 0;

    await wallet.startEmailLink({ email: 'user@example.com' });
    await wallet.completeEmailLink({ code: '123456' });

    expect(requests.map((request) => request.method)).toEqual([
      'CommitVerifier',
      'CompleteAuth',
      'UseWallet',
      'CommitVerifier',
      'LinkAndSwitchAccount',
      'CommitVerifier',
      'CompleteAuth',
      'UseWallet',
      'LinkAndSwitchAccount',
      'UseWallet'
    ]);
    expect(requests[3]!.body).toMatchObject({ identityType: 'email', purpose: 'link' });
    expect(requests[8]!.body).toMatchObject({
      walletIds: ['guest-wallet'],
      identityType: 'email',
      verifier: 'v-1',
      answer: createHash('sha256').update('client-salt123456').digest('base64url')
    });
    expect(wallet.session?.auth).toEqual({ type: 'email', email: 'user@example.com' });
    expect(storage.get(testStorageKeys.guest)).toBeNull();

    // The guest key signs the linked account's session until it ends.
    await wallet.signOut();
    expect(guest!.cleared).toBe(1);
  });

  it('deletes the guest key and wallet IDs, signing the guest out', async () => {
    stubWaas();
    const storage = new MemoryStorageManager();
    const { wallet, guest } = createWallet({ storage });
    await wallet.signInAsGuest();

    await wallet.deleteGuestAccount();

    expect(wallet.session).toBeUndefined();
    expect(guest!.cleared).toBe(1);
    expect(storage.get(testStorageKeys.guest)).toBeNull();
  });

  it('refuses to revoke the guest key binding, which would lose the wallet', async () => {
    const requests = stubWaas((method) =>
      method === 'RevokeAccess' ? jsonResponse({ ok: true }) : undefined
    );
    const { wallet } = createWallet();
    await wallet.signInAsGuest();
    requests.length = 0;

    await expect(
      wallet.revokeAccess({ credentialId: testCredential().credentialId })
    ).rejects.toMatchObject({
      code: 'OMS_VALIDATION_ERROR',
      operation: 'wallet.revokeAccess'
    });
    expect(requests).toEqual([]);

    await wallet.revokeAccess({ credentialId: '0x' + '22'.repeat(32), sessionId: 'session-1' });
    expect(requests.map((request) => request.method)).toEqual(['RevokeAccess']);
  });

  it('refuses reserved messages in a guest session', async () => {
    stubWaas();
    const { wallet } = createWallet();
    await wallet.signInAsGuest();
    await expect(
      wallet.signReservedMessage({
        network: 'polygon',
        message: 'OMS Wallet reserved message: test'
      })
    ).rejects.toMatchObject({
      message: 'A guest session cannot sign OMS Wallet extension messages'
    });
  });
});
