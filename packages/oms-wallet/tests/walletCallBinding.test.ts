import { afterEach, describe, expect, it, vi } from 'vitest';

import type { WalletClientImpl } from '../src/clients/walletClient';
import { Networks, SolanaNetworks, TronNetworks } from '../src/networks';
import { OmsRelayOidcProviders } from '../src/oidc';
import { TransactionMode } from '../src/types/waas';
import { FakeWaas } from './fixtures/fakeWaas.js';
import {
  MockSigner,
  createWalletWithSession,
  holdSignerCheck,
  jsonResponse,
  seedSession,
  testStorageKeys
} from './fixtures/helpers.js';
import { testWalletAccount } from './fixtures/walletAccount.js';
import { MemoryStorageManager } from '../src/storageManager';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const addresses = {
  ethereum: '0x1111111111111111111111111111111111111111',
  solana: '4Nd1mYQbqjVU2aR7cJNPyqW9XjHnBYvWQd7ZxYxvT6uP',
  tron: 'TNPeeaaFB7K9cmo4uQpcU32zGK8G1NYqeL'
} as const;
type Family = keyof typeof addresses;

const contract = '0x2222222222222222222222222222222222222222';
const tronContract = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
const sendOptions = () => ({ waitForStatus: false, statusPolling: { timeoutMs: 1_000 } });

/** Every send and sign method: its params, a change to all of them, and the request they make. */
const calls: Array<{
  operation: string;
  family: Family;
  method: string;
  params: () => any;
  mutate: (params: any) => void;
  request: Record<string, unknown>;
  call: (wallet: WalletClientImpl, params: any) => Promise<unknown>;
}> = [
  {
    operation: 'wallet.callContract',
    family: 'ethereum',
    method: 'PrepareEthereumContractCall',
    params: () => ({
      network: { ...Networks.polygon },
      contractAddress: contract,
      method: 'transfer',
      args: [{ type: 'uint256', value: '1' }],
      mode: TransactionMode.Native,
      ...sendOptions()
    }),
    mutate: (params) => {
      params.network.id = Networks.mainnet.id;
      params.contractAddress = addresses.ethereum;
      params.method = 'approve';
      params.args[0].value = '2';
      params.mode = TransactionMode.Relayer;
    },
    request: {
      network: '137',
      contract,
      method: 'transfer',
      args: [{ type: 'uint256', value: '1' }],
      mode: 'native'
    },
    call: (wallet, params) => wallet.callContract(params)
  },
  {
    operation: 'wallet.sendSolanaTransfer',
    family: 'solana',
    method: 'PrepareSolanaTransfer',
    params: () => ({
      network: SolanaNetworks.devnet,
      asset: 'SOL',
      to: addresses.solana,
      amount: 1n,
      ...sendOptions()
    }),
    mutate: (params) => {
      params.network = SolanaNetworks.mainnet;
      params.asset = 'USDC';
      params.to = 'other';
      params.amount = 2n;
    },
    request: {
      network: 'solana:devnet',
      asset: 'SOL',
      recipient: { address: addresses.solana },
      amount: '1'
    },
    call: (wallet, params) => wallet.sendSolanaTransfer(params)
  },
  {
    operation: 'wallet.sendTronTransaction',
    family: 'tron',
    method: 'PrepareTronTransaction',
    params: () => ({
      network: TronNetworks.nile,
      to: tronContract,
      value: 1n,
      data: '0x12',
      maxBurn: 1_000_000n,
      ...sendOptions()
    }),
    mutate: (params) => {
      params.network = TronNetworks.mainnet;
      params.to = 'other';
      params.value = 2n;
      params.data = '0x34';
      params.maxBurn = 1n;
    },
    request: {
      network: 'tron:nile',
      to: tronContract,
      value: '1',
      data: '0x12',
      maxBurn: '1000000'
    },
    call: (wallet, params) => wallet.sendTronTransaction(params)
  },
  {
    operation: 'wallet.callTronContract',
    family: 'tron',
    method: 'PrepareTronContractCall',
    params: () => ({
      network: TronNetworks.nile,
      contractAddress: tronContract,
      method: 'transfer',
      args: [{ type: 'uint256', value: '1' }],
      maxBurn: 1_000_000n,
      ...sendOptions()
    }),
    mutate: (params) => {
      params.network = TronNetworks.mainnet;
      params.contractAddress = 'other';
      params.method = 'approve';
      params.args[0].value = '2';
      params.maxBurn = 1n;
    },
    request: {
      network: 'tron:nile',
      contract: tronContract,
      method: 'transfer',
      args: [{ type: 'uint256', value: '1' }],
      maxBurn: '1000000'
    },
    call: (wallet, params) => wallet.callTronContract(params)
  },
  {
    operation: 'wallet.signSolanaMessage',
    family: 'solana',
    method: 'SignMessage',
    params: () => ({ message: 'hello' }),
    mutate: (params) => (params.message = 'changed'),
    request: { message: 'hello' },
    call: (wallet, params) => wallet.signSolanaMessage(params)
  },
  {
    operation: 'wallet.signTronMessage',
    family: 'tron',
    method: 'SignMessage',
    params: () => ({ message: 'hello' }),
    mutate: (params) => (params.message = 'changed'),
    request: { message: 'hello' },
    call: (wallet, params) => wallet.signTronMessage(params)
  },
  {
    operation: 'wallet.signTronTypedData',
    family: 'tron',
    method: 'SignTypedData',
    params: () => ({ typedData: { message: { amount: '1' } } }),
    mutate: (params) => (params.typedData.message.amount = '2'),
    request: { typedData: '{"message":{"amount":"1"}}' },
    call: (wallet, params) => wallet.signTronTypedData(params)
  }
];
calls.push(
  {
    operation: 'wallet.authorizeRemoteAccess',
    family: 'ethereum',
    method: 'AuthorizeRemoteAccess',
    params: () => ({
      credentialId: 'credential-1',
      network: { ...Networks.polygon },
      grants: [{ kind: 'nativeTransfer', to: [contract], limit: 1n }],
      expiresAt: '2099-01-01T00:00:00Z',
      sessionId: 'session-1'
    }),
    mutate: (params) => {
      params.credentialId = 'credential-2';
      params.network.id = Networks.mainnet.id;
      params.grants[0].to[0] = addresses.ethereum;
      params.grants[0].limit = 2n;
      params.expiresAt = '2100-01-01T00:00:00Z';
      params.sessionId = 'session-2';
    },
    request: {
      credentialId: 'credential-1',
      chainId: '137',
      grants: {
        entries: [{ kind: 'nativeTransfer', nativeTransfer: { to: [contract], limit: '1' } }]
      },
      expiry: '2099-01-01T00:00:00Z',
      sessionId: 'session-1'
    },
    call: (wallet, params) => wallet.authorizeRemoteAccess(params)
  },
  {
    operation: 'wallet.revokeAccess',
    family: 'ethereum',
    method: 'RevokeAccess',
    params: () => ({ credentialId: 'credential-1', sessionId: 'session-1' }),
    mutate: (params) => {
      params.credentialId = 'credential-2';
      params.sessionId = undefined;
    },
    request: { targetCredentialId: 'credential-1', sessionId: 'session-1' },
    call: (wallet, params) => wallet.revokeAccess(params)
  },
  {
    operation: 'wallet.unlinkAccount',
    family: 'ethereum',
    method: 'UnlinkAccount',
    params: () => ({ identity: { type: 'email', subject: 'user@example.com' } }),
    mutate: (params) => (params.identity.subject = 'other@example.com'),
    request: { identity: { type: 'email', sub: 'user@example.com' } },
    call: (wallet, params) => wallet.unlinkAccount(params)
  },
  {
    operation: 'wallet.getIdToken',
    family: 'ethereum',
    method: 'GetIDToken',
    params: () => ({ ttlSeconds: 300, customClaims: { role: { name: 'viewer' } } }),
    mutate: (params) => {
      params.ttlSeconds = 600;
      params.customClaims.role.name = 'admin';
    },
    request: { ttlSeconds: 300, customClaims: { role: { name: 'viewer' } } },
    call: (wallet, params) => wallet.getIdToken(params)
  }
);
const sends = calls.filter((entry) => entry.method.startsWith('Prepare'));

async function setup(family: Family, feeOptions: unknown[] = [], whilePreparing?: () => unknown) {
  const waas = new FakeWaas();
  waas.install();
  let onStorage!: (event: { key: string }) => void;
  vi.stubGlobal('addEventListener', (type: string, listener: typeof onStorage) => {
    if (type === 'storage') onStorage = listener;
  });
  const storage = new MemoryStorageManager();
  const signer = new MockSigner();
  const wallet = await createWalletWithSession(addresses[family], family, { storage, signer });
  // Another tab switches the wallet: it stores the session with wallet-2 and `storage` fires here.
  const switchWallet = async () => {
    seedSession(storage, {
      wallet: testWalletAccount('wallet-2', addresses[family], family)
    });
    onStorage({ key: testStorageKeys.session });
    await vi.waitFor(() => expect(wallet.activeWallet?.id).toBe('wallet-2'));
  };
  const prepared = async () => {
    await whilePreparing?.();
    return jsonResponse({
      txnId: 'txn-1',
      status: 'quoted',
      feeOptions,
      sponsored: feeOptions.length === 0,
      expiresAt: '2099-01-01T00:00:00Z',
      maxBurn: '500000'
    });
  };
  for (const { method } of sends) waas.on(method, prepared);
  for (const method of ['SignMessage', 'SignTypedData']) {
    waas.on(method, () => jsonResponse({ signature: '0xsig' }));
  }
  waas.on('Execute', () => jsonResponse({ status: 'pending' }));
  waas.on('AuthorizeRemoteAccess', () =>
    jsonResponse({ sessionId: 'session-1', expiry: '2099-01-01T00:00:00Z' })
  );
  for (const method of ['RevokeAccess', 'UnlinkAccount']) {
    waas.on(method, () => jsonResponse({ ok: true }));
  }
  waas.on('GetIDToken', () => jsonResponse({ idToken: 'id-token' }));
  return { waas, wallet, signer, switchWallet };
}

describe('the wallet and arguments of a wallet call', () => {
  it.each(calls)('$operation does not act for a wallet switched to while it waited', async (c) => {
    const { waas, wallet, signer, switchWallet } = await setup(c.family);
    const release = holdSignerCheck(signer);

    const pending = c.call(wallet, c.params());
    await switchWallet();
    release();

    await expect(pending).rejects.toMatchObject({
      operation: c.operation,
      message: 'Active wallet session changed'
    });
    expect(waas.requests).toHaveLength(0);
  });

  it.each<[string, (wallet: WalletClientImpl) => Promise<unknown>]>([
    ['wallet.startEmailLink', (wallet) => wallet.startEmailLink({ email: 'user@example.com' })],
    [
      'wallet.linkOidcIdToken',
      (wallet) =>
        wallet.linkOidcIdToken({ idToken: 'a.b.c', issuer: 'https://issuer', audience: 'app' })
    ],
    [
      'wallet.startOidcRedirectLink',
      (wallet) =>
        wallet.startOidcRedirectLink({
          provider: OmsRelayOidcProviders.google,
          omsRelayReturnUri: 'https://app.example/callback'
        })
    ]
  ])('%s does not link to a wallet switched to while it waited', async (operation, link) => {
    const { waas, wallet, signer, switchWallet } = await setup('ethereum');
    const release = holdSignerCheck(signer);

    const pending = link(wallet);
    await switchWallet();
    release();

    await expect(pending).rejects.toMatchObject({
      operation,
      message: 'Active wallet session changed'
    });
    expect(waas.requests).toHaveLength(0);
  });

  it.each(calls)('$operation uses the arguments it was called with', async (c) => {
    const { waas, wallet } = await setup(c.family);
    const params = c.params();

    const pending = c.call(wallet, params);
    c.mutate(params);
    await pending;

    expect(waas.requestsOf(c.method)[0].body).toMatchObject({
      walletId: 'wallet-id',
      ...c.request
    });
  });

  it.each(sends)('$operation stops before Execute after a later switch', async (c) => {
    const { waas, wallet, switchWallet } = await setup(c.family);

    await expect(
      c.call(wallet, { ...c.params(), selectFeeOption: async () => void (await switchWallet()) })
    ).rejects.toMatchObject({
      operation: c.operation,
      message: 'Active wallet session changed'
    });
    expect(waas.requestsOf('Execute')).toHaveLength(0);
  });

  it.each(sends.filter((entry) => entry.family !== 'ethereum'))(
    '$operation shows fee balances of the call wallet after a switch',
    async (c) => {
      const fee = {
        token: {
          network: c.params().network,
          name: 'Native',
          symbol: 'N',
          type: 'NATIVE'
        },
        value: '1',
        displayValue: '1'
      };
      const { waas, wallet, switchWallet } = await setup(c.family, [fee], () => switchWallet());
      waas.on('GetTokenBalancesDetails', () => jsonResponse({ balances: [], errors: [] }));
      const selectFeeOption = vi.fn((options: any) => options[0].selection);

      await expect(c.call(wallet, { ...c.params(), selectFeeOption })).rejects.toMatchObject({
        operation: c.operation,
        message: 'Active wallet session changed'
      });
      expect(waas.requestsOf('GetTokenBalancesDetails')[0].body).toMatchObject({
        filter: { accountAddresses: [addresses[c.family]] }
      });
    }
  );
});
