import { afterEach, describe, expect, it, vi } from 'vitest';

import { WalletClientImpl } from '../src/clients/walletClient';
import { WalletOperation } from '../src/index';
import { Networks } from '../src/networks';
import { MemoryStorageManager } from '../src/storageManager';
import { FakeWaas } from './fixtures/fakeWaas.js';
import {
  MockSigner,
  createLocallyExpiredWallet,
  createWalletWithSession,
  jsonResponse,
  testEnvironment
} from './fixtures/helpers.js';
vi.mock('../src/attestedFetch', async (importOriginal) =>
  (await import('./fixtures/signInAttestation')).withoutSignInAttestation(importOriginal)
);

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function createSignedOutWallet(): WalletClientImpl {
  return new WalletClientImpl({
    publishableKey: 'publishable-key',
    projectId: 'project-id',
    environment: testEnvironment(),
    storage: new MemoryStorageManager(),
    credentialSigner: new MockSigner(),
    trustedPcr0s: null
  });
}

async function signedInWallet(waas: FakeWaas): Promise<WalletClientImpl> {
  const wallet = createSignedOutWallet();
  await wallet.startEmailAuth({ email: 'user@example.com' });
  await wallet.completeEmailAuth({ code: waas.sentCodes.get('user@example.com')! });
  return wallet;
}

describe('WalletClient signing', () => {
  it('signs requests with the session credential and the publishable key', async () => {
    const waas = new FakeWaas();
    const fetchMock = waas.install();
    waas.on('GetIDToken', () => jsonResponse({ idToken: 'jwt-token' }));
    const wallet = await signedInWallet(waas);

    await expect(
      wallet.getIdToken({ ttlSeconds: 300, customClaims: { role: 'admin' } })
    ).resolves.toBe('jwt-token');

    expect(waas.requestsOf('GetIDToken')[0]).toMatchObject({
      body: { walletId: wallet.activeWallet!.id, ttlSeconds: 300, customClaims: { role: 'admin' } },
      credentialId: '0x04' + '11'.repeat(64)
    });
    const headers = fetchMock.mock.calls.at(-1)![1].headers as Record<string, string>;
    expect(headers['Api-Key']).toBe('publishable-key');
    expect(headers['OMS-Wallet-Signature']).toContain('alg="ecdsa-p256-sha256"');
    expect(headers.Authorization).toBeUndefined();
  });

  it('serializes typed data bigints as strings', async () => {
    const waas = new FakeWaas();
    waas.install();
    const wallet = await signedInWallet(waas);

    const signature = await wallet.signTypedData({
      network: Networks.polygon,
      typedData: {
        domain: { name: 'Test', chainId: 137n },
        types: {
          Message: [
            { name: 'amount', type: 'uint256' },
            { name: 'ids', type: 'uint256[]' }
          ]
        },
        message: { amount: 12345678901234567890n, ids: [1n, 2n] },
        primaryType: 'Message'
      }
    });

    expect(signature).toMatch(/^0x/);
    const body = waas.requestsOf('SignTypedData')[0].body;
    expect(body).toMatchObject({ network: '137', walletId: wallet.activeWallet!.id });
    expect(JSON.parse(body.typedData as string)).toMatchObject({
      domain: { chainId: '137' },
      message: { amount: '12345678901234567890', ids: ['1', '2'] }
    });
  });

  it('sends typed data as a JSON string in every method, a given string unchanged', async () => {
    const waas = new FakeWaas();
    waas.install();
    for (const method of ['SignTypedData', 'IsValidTypedDataSignature']) {
      waas.on(method, () => jsonResponse({ signature: '0xsig', isValid: true }));
    }
    const ethereum = await createWalletWithSession();
    const tron = await createWalletWithSession('TNPeeaaFB7K9cmo4uQpcU32zGK8G1NYqeL', 'tron');
    // Unquoted integers above 2^53: parsing this text would round them.
    const text = '{"primaryType":"Mail","message":{"amount":9007199254740993}}';
    const object = { primaryType: 'Mail', message: { amount: 9007199254740993n } };
    const encoded = '{"primaryType":"Mail","message":{"amount":"9007199254740993"}}';

    for (const [typedData, sent] of [
      [text, text],
      [object, encoded]
    ]) {
      const before = waas.requests.length;
      await ethereum.signTypedData({ network: Networks.polygon, typedData });
      await ethereum.isValidTypedDataSignature({ typedData, signature: '0xsig' });
      await tron.signTronTypedData({ typedData });
      await tron.isValidTronTypedDataSignature({ typedData, signature: '0xsig' });
      expect(waas.requests.slice(before).map((request) => request.body.typedData)).toEqual([
        sent,
        sent,
        sent,
        sent
      ]);
    }
  });

  it.each([
    ['missing typed data', undefined, 'typedData is required'],
    ['2^53', { message: { amount: 2 ** 53 } }, 'bigint or a decimal string'],
    ['-(2^53)', { message: { amounts: [-(2 ** 53)] } }, 'bigint or a decimal string'],
    ['NaN', { message: { amount: Number.NaN } }, 'bigint or a decimal string'],
    ['Infinity', { domain: { chainId: Infinity } }, 'bigint or a decimal string']
  ])('refuses %s in every method without sending a request', async (_, typedData, message) => {
    const waas = new FakeWaas();
    waas.install();
    const ethereum = await createWalletWithSession();
    const tron = await createWalletWithSession('TNPeeaaFB7K9cmo4uQpcU32zGK8G1NYqeL', 'tron');
    const signature = '0xsig';

    for (const [operation, call] of [
      ['signTypedData', () => ethereum.signTypedData({ network: Networks.polygon, typedData })],
      [
        'isValidTypedDataSignature',
        () => ethereum.isValidTypedDataSignature({ typedData, signature })
      ],
      ['signTronTypedData', () => tron.signTronTypedData({ typedData })],
      [
        'isValidTronTypedDataSignature',
        () => tron.isValidTronTypedDataSignature({ typedData, signature })
      ]
    ] as const) {
      await expect(call()).rejects.toMatchObject({
        code: 'OMS_VALIDATION_ERROR',
        operation: `wallet.${operation}`,
        message: expect.stringContaining(message)
      });
    }
    expect(waas.requests).toHaveLength(0);
  });

  it('sends safe integers, fractions and the digits of a JSON string as they are', async () => {
    const waas = new FakeWaas();
    waas.install();
    waas.on('SignTypedData', () => jsonResponse({ signature: '0xsig' }));
    const wallet = await createWalletWithSession();
    const text = '{"message":{"amount":1e999}}';

    for (const typedData of [{ a: Number.MAX_SAFE_INTEGER, b: 1.5 }, text]) {
      await wallet.signTypedData({ network: Networks.polygon, typedData });
    }

    expect(waas.requestsOf('SignTypedData').map((request) => request.body.typedData)).toEqual([
      '{"a":9007199254740991,"b":1.5}',
      text
    ]);
  });
});

describe('WalletClient signature verification', () => {
  const ethereumAddress = '0x1111111111111111111111111111111111111111';
  const addressFor = {
    ethereum: ethereumAddress,
    solana: '9xQeWvG816bUx9EPjHmaT23yvVMuZwHngkQF5JC9YjCy',
    tron: 'TNPeeaaFB7K9cmo4uQpcU32zGK8G1NYqeL'
  } as const;
  type WalletType = keyof typeof addressFor;

  const verificationCalls: Array<{
    label: keyof typeof WalletOperation;
    walletType: WalletType;
    method: string;
    networkFamily: string;
    verify: (wallet: WalletClientImpl, walletAddress?: string) => Promise<boolean>;
  }> = [
    {
      label: 'isValidMessageSignature',
      walletType: 'ethereum',
      method: 'IsValidMessageSignature',
      networkFamily: 'evm',
      verify: (wallet, walletAddress) =>
        wallet.isValidMessageSignature({
          walletAddress: walletAddress as `0x${string}` | undefined,
          message: 'hello',
          signature: '0xsig'
        })
    },
    {
      label: 'isValidTypedDataSignature',
      walletType: 'ethereum',
      method: 'IsValidTypedDataSignature',
      networkFamily: 'evm',
      verify: (wallet, walletAddress) =>
        wallet.isValidTypedDataSignature({
          walletAddress: walletAddress as `0x${string}` | undefined,
          typedData: { primaryType: 'Mail' },
          signature: '0xsig'
        })
    },
    {
      label: 'isValidSolanaMessageSignature',
      walletType: 'solana',
      method: 'IsValidMessageSignature',
      networkFamily: 'solana',
      verify: (wallet, walletAddress) =>
        wallet.isValidSolanaMessageSignature({
          walletAddress,
          message: 'hello',
          signature: 'base58-signature'
        })
    },
    {
      label: 'isValidTronMessageSignature',
      walletType: 'tron',
      method: 'IsValidMessageSignature',
      networkFamily: 'tron',
      verify: (wallet, walletAddress) =>
        wallet.isValidTronMessageSignature({ walletAddress, message: 'hello', signature: '0xsig' })
    },
    {
      label: 'isValidTronTypedDataSignature',
      walletType: 'tron',
      method: 'IsValidTypedDataSignature',
      networkFamily: 'tron',
      verify: (wallet, walletAddress) =>
        wallet.isValidTronTypedDataSignature({
          walletAddress,
          typedData: { primaryType: 'Mail' },
          signature: '0xsig'
        })
    }
  ];

  function publicWaas() {
    const waas = new FakeWaas();
    const fetchMock = waas.install();
    for (const method of ['IsValidMessageSignature', 'IsValidTypedDataSignature']) {
      waas.on(method, () => jsonResponse({ isValid: true }));
    }
    return { waas, fetchMock };
  }

  it('verifies a given address without a session, sending no credential', async () => {
    const { waas, fetchMock } = publicWaas();
    const wallet = createSignedOutWallet();

    for (const call of verificationCalls) {
      await expect(call.verify(wallet, addressFor[call.walletType])).resolves.toBe(true);
    }

    expect(waas.requests).toHaveLength(verificationCalls.length);
    verificationCalls.forEach((call, index) => {
      expect(waas.requests[index]).toMatchObject({
        method: call.method,
        credentialId: undefined,
        body: {
          networkFamily: call.networkFamily,
          walletAddress: addressFor[call.walletType],
          signature: expect.any(String)
        }
      });
    });
    const headers = fetchMock.mock.calls[0][1].headers as Record<string, string>;
    expect(headers['Api-Key']).toBe('publishable-key');
  });

  it('verifies against the active wallet address when walletAddress is omitted', async () => {
    const { waas } = publicWaas();

    for (const call of verificationCalls) {
      const wallet = await createWalletWithSession(addressFor[call.walletType], call.walletType);
      await expect(call.verify(wallet)).resolves.toBe(true);
    }

    verificationCalls.forEach((call, index) => {
      expect(waas.requests[index].body).toMatchObject({
        networkFamily: call.networkFamily,
        walletAddress: addressFor[call.walletType]
      });
    });
  });

  it.each(verificationCalls)(
    '$label rejects an omitted walletAddress without a session before any request',
    async ({ label, verify }) => {
      const { waas } = publicWaas();

      await expect(verify(createSignedOutWallet())).rejects.toMatchObject({
        name: 'OMSWalletSessionError',
        code: 'OMS_SESSION_MISSING',
        operation: WalletOperation[label]
      });
      expect(waas.requests).toHaveLength(0);
    }
  );

  it('rejects an omitted walletAddress for an expired session before any verification request', async () => {
    const { waas } = publicWaas();
    waas.fail('GetCredential', 'KeyExpired');
    const wallet = await createLocallyExpiredWallet(ethereumAddress, 'ethereum');

    await expect(verificationCalls[0].verify(wallet)).rejects.toMatchObject({
      name: 'OMSWalletSessionError',
      code: 'OMS_SESSION_EXPIRED',
      operation: 'wallet.isValidMessageSignature',
      cause: { name: 'KeyExpired', code: 7203 }
    });
    expect(waas.requestsOf('IsValidMessageSignature')).toHaveLength(0);
    expect(wallet.activeWallet).toBeUndefined();
  });

  it.each(
    verificationCalls.flatMap((call) => ['', '   '].map((address) => ({ ...call, address })))
  )(
    '$label rejects the blank walletAddress "$address" before any request',
    async ({ label, walletType, address, verify }) => {
      const { waas } = publicWaas();
      const wallet = await createWalletWithSession(addressFor[walletType], walletType);

      await expect(verify(wallet, address)).rejects.toMatchObject({
        name: 'OMSWalletValidationError',
        code: 'OMS_VALIDATION_ERROR',
        operation: `wallet.${label}`,
        message: 'walletAddress must not be empty'
      });
      expect(waas.requests).toHaveLength(0);
    }
  );

  it.each(
    verificationCalls.map((call) => ({
      ...call,
      activeType: (['ethereum', 'solana', 'tron'] as const).find(
        (type) => type !== call.walletType
      )!
    }))
  )(
    '$label rejects an omitted walletAddress for an active $activeType wallet before any request',
    async ({ label, activeType, verify }) => {
      const { waas } = publicWaas();
      const wallet = await createWalletWithSession(addressFor[activeType], activeType);

      await expect(verify(wallet)).rejects.toMatchObject({
        name: 'OMSWalletValidationError',
        code: 'OMS_VALIDATION_ERROR',
        operation: `wallet.${label}`
      });
      expect(waas.requests).toHaveLength(0);
    }
  );
});
