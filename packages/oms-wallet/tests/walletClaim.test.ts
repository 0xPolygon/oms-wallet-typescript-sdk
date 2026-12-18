import { afterEach, describe, expect, it, vi } from 'vitest';

import { WalletClientImpl } from '../src/clients/walletClient';
import { OMSWalletRequestError } from '../src/errors';
import { MemoryStorageManager } from '../src/storageManager';
import { WalletType } from '../src/types/waas';
import { base64UrlEncodeString } from '../src/utils/oidcRedirect';
import { FakeWaas } from './fixtures/fakeWaas.js';
import {
  MockSigner,
  createWalletWithSession,
  jsonResponse,
  testCredential,
  testEnvironment,
  testStorageKeys
} from './fixtures/helpers.js';

type WaasWallet = ReturnType<typeof waasWallet>;

/** A WaaS wallet body as the generated client decodes it. */
function waasWallet(id: string, type: WalletType, address: string) {
  const networkFamily = { ethereum: 'evm', solana: 'solana', tron: 'tron' }[type];
  return { id, type, networkFamily, implementation: 'eoa', keyOrigin: 'enclave', address };
}

const ownedEthereum = waasWallet('wallet-owned-eth', WalletType.Ethereum, '0x' + '11'.repeat(20));
const ownedSolana = waasWallet(
  'wallet-owned-sol',
  WalletType.Solana,
  '3gFktQX6vki5M2DzN8Y1ESPUJ4fJ8o6hVQWf8vYvPypD'
);
const claimableEthereum = waasWallet(
  'wallet-claimable-eth',
  WalletType.Ethereum,
  '0x' + 'aa'.repeat(20)
);
const claimableSolana = waasWallet(
  'wallet-claimable-sol',
  WalletType.Solana,
  '4Nd1mYQbqjVU2aR7cJNPyqW9XjHnBYvWQd7ZxYxvT6uP'
);
const claimableTron = waasWallet(
  'wallet-claimable-trx',
  WalletType.Tron,
  'TJRabPrwbZy45sbavfcjinPJC18kjpRTv8'
);
const createdEthereum = waasWallet(
  'wallet-created-eth',
  WalletType.Ethereum,
  '0x' + 'cc'.repeat(20)
);

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function account(wallet: WaasWallet) {
  return {
    id: wallet.id,
    type: wallet.type,
    address: wallet.address,
    reference: undefined,
    keyOrigin: 'enclave'
  };
}

function setup(
  options: {
    wallets?: WaasWallet[];
    claimable?: WaasWallet[];
    identity?: Record<string, string>;
    claim?: () => Response | Promise<Response> | undefined;
  } = {}
) {
  const waas = new FakeWaas();
  waas.install();
  if (options.wallets || options.claimable) {
    waas.on('CompleteAuth', () =>
      jsonResponse({
        identity: options.identity ?? { type: 'email', sub: 'user@example.com' },
        email: 'user@example.com',
        wallets: options.wallets ?? [],
        ...(options.claimable ? { claimable: options.claimable } : {}),
        credential: testCredential()
      })
    );
  }
  waas.on('CommitVerifier', () =>
    jsonResponse({ verifier: 'verifier-1', challenge: 'challenge-1' })
  );
  waas.on('ClaimWallet', (request) => {
    const rejected = options.claim?.();
    if (rejected) return rejected;
    return jsonResponse({
      wallet: [claimableEthereum, claimableSolana, claimableTron].find(
        (wallet) => wallet.id === request.body.walletId
      )
    });
  });
  waas.on('UseWallet', (request) =>
    jsonResponse({
      wallet: [ownedEthereum, ownedSolana].find((wallet) => wallet.id === request.body.walletId)
    })
  );
  waas.on('CreateWallet', () => jsonResponse({ wallet: createdEthereum }));
  return { waas, storage: new MemoryStorageManager() };
}

function createWalletClient(storage: MemoryStorageManager): WalletClientImpl {
  const wallet = new WalletClientImpl({
    publishableKey: 'publishable-key',
    projectId: 'project-id',
    environment: testEnvironment(),
    storage,
    credentialSigner: new MockSigner(),
    trustedPcr0s: null
  });
  (wallet as any).activeEmailAuthAttempt = {
    email: 'user@example.com',
    verifier: 'verifier-1',
    challenge: 'challenge-1',
    sessionLifetimeSeconds: 604_800
  };
  return wallet;
}

const accountNotFound = () =>
  jsonResponse(
    { error: 'AccountNotFound', code: 7301, msg: 'Account not found', status: 404 },
    404
  );

function expectAccountNotFound(error: unknown, operation: string): void {
  expect(error).toBeInstanceOf(OMSWalletRequestError);
  expect(error).toMatchObject({
    code: 'OMS_REQUEST_FAILED',
    operation,
    status: 404,
    retryable: false,
    upstreamError: { service: 'waas', name: 'AccountNotFound', code: '7301' }
  });
}

function storedSession(storage: MemoryStorageManager): Record<string, any> | null {
  return JSON.parse(storage.get(testStorageKeys.session) ?? 'null');
}

function fakeJwt(payload: Record<string, unknown>): string {
  return [
    base64UrlEncodeString(JSON.stringify({ alg: 'none', typ: 'JWT' })),
    base64UrlEncodeString(JSON.stringify(payload)),
    'signature'
  ].join('.');
}

describe('WalletClient automatic sign-in with claimable wallets', () => {
  it('email sign-in claims a claimable wallet of the requested type instead of creating one', async () => {
    const { waas, storage } = setup({
      wallets: [ownedSolana],
      claimable: [claimableEthereum, claimableTron]
    });
    const wallet = createWalletClient(storage);

    const result = await wallet.completeEmailAuth({
      code: '123456',
      walletType: WalletType.Ethereum
    });

    expect(result).toEqual({
      wallet: account(claimableEthereum),
      wallets: [account(ownedSolana), account(claimableEthereum)],
      claimableWallets: [account(claimableTron)],
      credential: testCredential()
    });
    expect(waas.requestsOf('ClaimWallet').map((request) => request.body)).toEqual([
      { walletId: 'wallet-claimable-eth' }
    ]);
    expect(waas.requestsOf('CreateWallet')).toHaveLength(0);
    expect(wallet.activeWallet).toEqual(account(claimableEthereum));
    expect(storedSession(storage)?.wallet).toEqual(account(claimableEthereum));
  });

  it('OIDC ID-token sign-in claims a claimable wallet of the requested type', async () => {
    const { waas, storage } = setup({
      identity: { type: 'oidc', iss: 'https://accounts.google.com', sub: 'google-sub-1' },
      wallets: [],
      claimable: [claimableSolana]
    });
    waas.on('CommitVerifier', () => jsonResponse({ verifier: 'oidc-verifier-1', challenge: 'c' }));
    const wallet = createWalletClient(storage);

    const result = await wallet.signInWithOidcIdToken({
      idToken: fakeJwt({ exp: 1_910_000_100 }),
      issuer: 'https://accounts.google.com',
      audience: 'google-client-id',
      walletType: WalletType.Solana
    });

    expect(result.wallet).toEqual(account(claimableSolana));
    expect(result.claimableWallets).toEqual([]);
    expect(waas.requestsOf('ClaimWallet')).toHaveLength(1);
    expect(waas.requestsOf('CreateWallet')).toHaveLength(0);
    expect(storedSession(storage)?.wallet).toEqual(account(claimableSolana));
  });

  it.each([
    {
      name: 'uses an owned wallet before a claimable one',
      wallets: [ownedEthereum],
      claimable: [claimableEthereum],
      active: ownedEthereum,
      remaining: [claimableEthereum],
      claims: 0,
      creates: 0
    },
    {
      name: 'creates a wallet when only other wallet types are claimable',
      wallets: [],
      claimable: [claimableSolana, claimableTron],
      active: createdEthereum,
      remaining: [claimableSolana, claimableTron],
      claims: 0,
      creates: 1
    }
  ])('$name', async ({ wallets, claimable, active, remaining, claims, creates }) => {
    const { waas, storage } = setup({ wallets, claimable });

    const result = await createWalletClient(storage).completeEmailAuth({ code: '123456' });

    expect(result.wallet).toEqual(account(active));
    expect(result.claimableWallets).toEqual(remaining.map(account));
    expect(waas.requestsOf('ClaimWallet')).toHaveLength(claims);
    expect(waas.requestsOf('CreateWallet')).toHaveLength(creates);
  });

  it('fails when the claim is rejected, without creating a wallet', async () => {
    const { waas, storage } = setup({
      wallets: [],
      claimable: [claimableEthereum],
      claim: accountNotFound
    });
    const wallet = createWalletClient(storage);

    const error = await wallet.completeEmailAuth({ code: '123456' }).catch((e: unknown) => e);

    expectAccountNotFound(error, 'wallet.completeEmailAuth');
    expect(waas.requestsOf('CreateWallet')).toHaveLength(0);
    expect(wallet.activeWallet).toBeUndefined();
    expect(storage.get(testStorageKeys.session)).toBeNull();
  });
});

describe('WalletClient pending selection with claimable wallets', () => {
  it('exposes claimable wallets of the requested type and claims one', async () => {
    const { waas, storage } = setup({
      wallets: [ownedEthereum, ownedSolana],
      claimable: [claimableEthereum, claimableSolana]
    });
    const wallet = createWalletClient(storage);

    const selection = await wallet.completeEmailAuth({ code: '123456', walletSelection: 'manual' });

    expect(selection.wallets).toEqual([account(ownedEthereum)]);
    expect(selection.claimableWallets).toEqual([account(claimableEthereum)]);
    for (const walletId of ['wallet-claimable-sol', 'wallet-owned-eth']) {
      await expect(selection.claimAndSelectWallet({ walletId })).rejects.toMatchObject({
        code: 'OMS_WALLET_SELECTION_UNAVAILABLE'
      });
    }
    expect(waas.requestsOf('ClaimWallet')).toHaveLength(0);

    await expect(
      selection.claimAndSelectWallet({ walletId: 'wallet-claimable-eth' })
    ).resolves.toEqual({ wallet: account(claimableEthereum) });
    expect(wallet.activeWallet).toEqual(account(claimableEthereum));
    expect(storedSession(storage)?.wallet).toEqual(account(claimableEthereum));
    await expect(selection.selectWallet({ walletId: 'wallet-owned-eth' })).rejects.toMatchObject({
      code: 'OMS_WALLET_SELECTION_STALE'
    });
  });

  it('stays usable after a rejected claim', async () => {
    const { storage } = setup({
      wallets: [ownedEthereum],
      claimable: [claimableEthereum],
      claim: accountNotFound
    });
    const wallet = createWalletClient(storage);
    const selection = await wallet.completeEmailAuth({ code: '123456', walletSelection: 'manual' });

    const error = await selection
      .claimAndSelectWallet({ walletId: 'wallet-claimable-eth' })
      .catch((e: unknown) => e);

    expectAccountNotFound(error, 'wallet.pendingWalletSelection.claimAndSelectWallet');
    expect(wallet.activeWallet).toBeUndefined();
    expect(storage.get(testStorageKeys.session)).toBeNull();
    await expect(selection.selectWallet({ walletId: 'wallet-owned-eth' })).resolves.toEqual({
      wallet: account(ownedEthereum)
    });
  });

  it('claimWallet requires an active session', async () => {
    const { waas, storage } = setup({ wallets: [], claimable: [claimableEthereum] });
    const wallet = createWalletClient(storage);
    await wallet.completeEmailAuth({ code: '123456', walletSelection: 'manual' });

    await expect(wallet.claimWallet({ walletId: 'wallet-claimable-eth' })).rejects.toMatchObject({
      code: 'OMS_SESSION_MISSING',
      operation: 'wallet.claimWallet'
    });
    expect(waas.requestsOf('ClaimWallet')).toHaveLength(0);
  });
});

describe('WalletClient claimWallet', () => {
  it('switches the active wallet of an active session', async () => {
    const { waas, storage } = setup();
    const wallet = createWalletWithSession(undefined, undefined, { storage });

    await expect(wallet.claimWallet({ walletId: 'wallet-claimable-eth' })).resolves.toEqual({
      wallet: account(claimableEthereum)
    });

    expect(wallet.activeWallet).toEqual(account(claimableEthereum));
    expect(storedSession(storage)?.wallet).toEqual(account(claimableEthereum));
    expect(storedSession(storage)).toMatchObject({
      auth: { type: 'email', email: 'user@example.com' },
      expiresAt: '2099-01-01T00:00:00Z'
    });
    expect(waas.requestsOf('ClaimWallet')[0].body).toEqual({ walletId: 'wallet-claimable-eth' });
  });

  it('surfaces a rejected claim as a request error and keeps the active wallet', async () => {
    const { storage } = setup({ claim: accountNotFound });
    const wallet = createWalletWithSession(undefined, undefined, { storage });
    const before = storage.get(testStorageKeys.session);

    const error = await wallet
      .claimWallet({ walletId: 'wallet-claimable-eth' })
      .catch((e: unknown) => e);

    expectAccountNotFound(error, 'wallet.claimWallet');
    expect(wallet.activeWallet?.id).toBe('wallet-id');
    expect(storage.get(testStorageKeys.session)).toBe(before);
  });

  it('does not persist a claim that resolves after sign-out', async () => {
    let resolveClaim!: (response: Response) => void;
    const { waas, storage } = setup({
      claim: () =>
        new Promise<Response>((resolve) => {
          resolveClaim = resolve;
        })
    });
    const wallet = createWalletWithSession(undefined, undefined, { storage });

    const claim = wallet.claimWallet({ walletId: 'wallet-claimable-eth' });
    await vi.waitFor(() => expect(waas.requestsOf('ClaimWallet')).toHaveLength(1));
    await wallet.signOut();
    resolveClaim(jsonResponse({ wallet: claimableEthereum }));

    await expect(claim).rejects.toMatchObject({
      code: 'OMS_SESSION_MISSING',
      operation: 'wallet.claimWallet'
    });
    expect(wallet.activeWallet).toBeUndefined();
    expect(storage.get(testStorageKeys.session)).toBeNull();
  });
});
