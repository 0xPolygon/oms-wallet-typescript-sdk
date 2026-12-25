import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseAbi } from 'viem';

import { WalletClientImpl } from '../src/clients/walletClient';
import { TransactionMode, TransactionStatus, type WalletType } from '../src/types/waas';
import { Networks, SolanaNetworks, TronNetworks } from '../src/networks';
import { MemoryStorageManager } from '../src/storageManager';
import { FeeOptionSelector, type SendSolanaTransferParams } from '../src/types/transactionTypes';
import { FakeWaas } from './fixtures/fakeWaas.js';
import {
  MockSigner,
  RotatingSigner,
  createWalletWithSession,
  jsonResponse,
  testCredential,
  testEnvironment,
  waasErrorResponse,
  quoteResponse
} from './fixtures/helpers.js';
import {
  BAD_CHECKSUM_ADDRESS,
  CHECKSUMMED_ADDRESSES,
  checksumError
} from './fixtures/addresses.js';
import { requireAddressChecksum } from '../src/utils/evmAddress';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const ETH_ADDRESS = '0x9999999999999999999999999999999999999999';
const TO = '0x1111111111111111111111111111111111111111';
const USDC = '0x2222222222222222222222222222222222222222';
const DAI = '0x3333333333333333333333333333333333333333';
const SOL_ADDRESS = '4Nd1mYQbqjVU2aR7cJNPyqW9XjHnBYvWQd7ZxYxvT6uP';
const SOL_TO = '3gFktQX6vki5M2DzN8Y1ESPUJ4fJ8o6hVQWf8vYvPypD';
const SOL_USDC = '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU';
const SOL_MINT = 'So11111111111111111111111111111111111111112';

type Quote = { txnId?: string; feeOptions?: unknown[]; sponsored?: boolean };

function stubTransaction(
  waas: FakeWaas,
  prepareMethod: string,
  { txnId = 'txn-1', feeOptions = [], sponsored = feeOptions.length === 0 }: Quote = {},
  status?: Record<string, unknown>
) {
  waas.on(prepareMethod, () => quoteResponse({ txnId, feeOptions, sponsored }));
  waas.on('Execute', () => jsonResponse({ status: 'pending' }));
  if (status) waas.on('TransactionStatus', () => jsonResponse(status));
}

function evmFee(symbol: string, value: string, decimals: number, contractAddress?: string) {
  return {
    token: {
      network: '137',
      name: symbol,
      symbol,
      type: contractAddress ? 'erc20' : 'native',
      decimals,
      logoURL: '',
      tokenID: symbol.toLowerCase(),
      ...(contractAddress ? { contractAddress } : {})
    },
    value,
    displayValue: value
  };
}

function evmBalances(balances: Record<string, string>, native?: string) {
  return jsonResponse({
    page: { page: 0, pageSize: 40, more: false },
    nativeBalances: native
      ? [
          {
            chainId: 137,
            results: [
              {
                accountAddress: ETH_ADDRESS,
                name: 'POL',
                symbol: 'POL',
                balance: native,
                chainId: 137
              }
            ]
          }
        ]
      : [],
    balances: [
      {
        chainId: 137,
        results: Object.entries(balances).map(([contractAddress, balance]) => ({
          contractType: 'ERC20',
          contractAddress,
          accountAddress: ETH_ADDRESS,
          tokenID: '0',
          balance,
          blockHash: '0xblock',
          blockNumber: 1,
          chainId: 137
        }))
      }
    ]
  });
}

function solFee(symbol: string, value: string, mint?: string) {
  return {
    token: {
      network: 'solana:devnet',
      name: symbol,
      symbol,
      type: mint ? 'SPL' : 'NATIVE',
      ...(mint ? { contractAddress: mint } : {})
    },
    value,
    displayValue: value
  };
}

function solBalance(symbol: string, balance: string, mint?: string) {
  return {
    network: 'solana:devnet',
    accountAddress: SOL_ADDRESS,
    assetType: mint ? 'fungible-token' : 'native',
    ...(mint ? { tokenProgram: 'spl-token', mintAddress: mint } : {}),
    name: symbol,
    symbol,
    decimals: mint ? 6 : 9,
    balance,
    formattedBalance: balance,
    verificationStatus: 'unknown',
    verificationSource: 'none'
  };
}

async function setup(address = ETH_ADDRESS) {
  const waas = new FakeWaas();
  waas.install();
  return { waas, wallet: await createWalletWithSession(address) };
}

const send = (wallet: WalletClientImpl, extra: Record<string, unknown> = {}) =>
  wallet.sendTransaction({ network: Networks.polygon, to: TO, value: 0n, ...extra });

const sendSol = (wallet: WalletClientImpl, extra: Record<string, unknown> = {}) =>
  wallet.sendSolanaTransfer({
    network: SolanaNetworks.devnet,
    asset: 'SOL',
    to: SOL_TO,
    amount: 1_000_000n,
    ...extra
  });

describe('WalletClient Ethereum transactions', () => {
  it('sends the value as a decimal string, executes the selected fee option and returns the polled status', async () => {
    const { waas, wallet } = await setup();
    stubTransaction(
      waas,
      'PrepareEthereumTransaction',
      { feeOptions: [evmFee('POL', '100000000000000000', 18), evmFee('USDC', '1000000', 6, USDC)] },
      { status: 'executed', txnHash: '0xtx' }
    );
    waas.on('GetTokenBalancesDetails', (request) => {
      expect(request.body).toMatchObject({
        chainIds: [137],
        filter: { accountAddresses: [ETH_ADDRESS], contractWhitelist: [USDC] }
      });
      return evmBalances({ [USDC]: '2500000' }, '1000000000000000000');
    });
    const seen: string[] = [];

    const response = await send(wallet, {
      value: 2n ** 64n,
      selectFeeOption: (options: Parameters<FeeOptionSelector>[0]) => {
        seen.push(...options.map((option) => String(option.available)));
        return options[1].selection;
      }
    });

    expect(response).toEqual({
      txnId: 'txn-1',
      status: TransactionStatus.Executed,
      txnHash: '0xtx',
      statusResolution: 'resolved'
    });
    expect(seen).toEqual(['1', '2.5']);
    expect(waas.requestsOf('PrepareEthereumTransaction')[0].body).toMatchObject({
      network: '137',
      value: '18446744073709551616',
      mode: 'relayer'
    });
    expect(waas.requestsOf('Execute')[0].body).toEqual({
      txnId: 'txn-1',
      feeOption: { token: 'usdc', index: 1 }
    });
  });

  it('polls callContract and resolves once a transaction hash appears', async () => {
    const { waas, wallet } = await setup();
    const args = [
      { type: 'address', value: USDC },
      { type: 'uint256', value: '1' }
    ];
    stubTransaction(
      waas,
      'PrepareEthereumContractCall',
      { txnId: 'txn-contract' },
      {
        status: 'pending',
        txnHash: '0xcontract'
      }
    );

    await expect(
      wallet.callContract({
        network: Networks.polygon,
        contractAddress: TO,
        method: 'mint',
        args
      })
    ).resolves.toEqual({
      txnId: 'txn-contract',
      status: TransactionStatus.Pending,
      txnHash: '0xcontract',
      statusResolution: 'resolved'
    });
    expect(waas.requestsOf('PrepareEthereumContractCall')[0].body).toMatchObject({
      network: '137',
      contract: TO,
      method: 'mint',
      args
    });
  });

  it('selects the default fee option without a balance lookup', async () => {
    const { waas, wallet } = await setup();
    stubTransaction(waas, 'PrepareEthereumTransaction', {
      feeOptions: [evmFee('POL', '100000000000000000', 18)]
    });

    await expect(send(wallet, { waitForStatus: false })).resolves.toEqual({
      txnId: 'txn-1',
      status: TransactionStatus.Pending,
      statusResolution: 'not-requested'
    });
    expect(waas.requestsOf('GetTokenBalancesDetails')).toHaveLength(0);
    expect(waas.requestsOf('Execute')[0].body).toEqual({
      txnId: 'txn-1',
      feeOption: { token: 'pol', index: 0 }
    });
  });

  it.each([
    ['of a token whose decimals are unknown', undefined, '5000000'],
    ['that is no whole number', 6, '5.5']
  ])('leaves out the formatted balance %s', async (_, decimals, balance) => {
    const { waas, wallet } = await setup();
    const fee = evmFee('USDC', '1', 6, USDC);
    fee.token.decimals = decimals as number;
    stubTransaction(waas, 'PrepareEthereumTransaction', { feeOptions: [fee] });
    waas.on('GetTokenBalancesDetails', () => evmBalances({ [USDC]: balance }));
    const selectFeeOption = vi.fn<FeeOptionSelector>((options) => options[0]!.selection);

    await send(wallet, { selectFeeOption, waitForStatus: false });

    const [option] = selectFeeOption.mock.calls[0]![0];
    expect(option).toMatchObject({ availableRaw: balance });
    expect(option!.available).toBeUndefined();
  });

  it('lets a custom selector acknowledge a sponsored transaction and executes without a fee option', async () => {
    const { waas, wallet } = await setup();
    stubTransaction(waas, 'PrepareEthereumTransaction', {
      feeOptions: [evmFee('POL', '1', 18)],
      sponsored: true
    });
    const selectFeeOption = vi.fn((options: unknown[]) => {
      expect(options).toEqual([]);
      return undefined;
    });

    await send(wallet, { selectFeeOption, waitForStatus: false });

    expect(selectFeeOption).toHaveBeenCalledOnce();
    expect(waas.requestsOf('Execute')[0].body).toEqual({ txnId: 'txn-1' });
  });

  it('does not execute when the selector throws', async () => {
    const { waas, wallet } = await setup();
    stubTransaction(waas, 'PrepareEthereumTransaction');

    await expect(
      send(wallet, {
        selectFeeOption: async () => {
          throw new Error('Transaction cancelled');
        }
      })
    ).rejects.toMatchObject({
      code: 'OMS_VALIDATION_ERROR',
      operation: 'wallet.sendTransaction',
      message: 'Transaction cancelled'
    });
    expect(waas.requestsOf('Execute')).toHaveLength(0);
  });

  it('firstAvailable selects the first affordable fee option', async () => {
    const { waas, wallet } = await setup();
    stubTransaction(waas, 'PrepareEthereumTransaction', {
      feeOptions: [evmFee('DAI', '1000', 18, DAI), evmFee('USDC', '2000', 6, USDC)]
    });
    waas.on('GetTokenBalancesDetails', (request) => {
      expect(request.body.filter.contractWhitelist).toEqual([DAI, USDC]);
      return evmBalances({ [DAI]: '100', [USDC]: '2000' });
    });

    await send(wallet, { selectFeeOption: FeeOptionSelector.firstAvailable, waitForStatus: false });

    expect(waas.requestsOf('Execute')[0].body).toEqual({
      txnId: 'txn-1',
      feeOption: { token: 'usdc', index: 1 }
    });
  });

  it.each([
    [
      'firstAvailable finds no covering balance',
      FeeOptionSelector.firstAvailable,
      'No offered fee option is covered by the balance found for this wallet. Nothing was sent. If the wallet has funds, try again.'
    ],
    [
      'an app selector returns none',
      () => undefined,
      'No fee option was selected. Nothing was sent.'
    ]
  ])('does not execute when %s', async (_title, selectFeeOption, message) => {
    const { waas, wallet } = await setup();
    stubTransaction(waas, 'PrepareEthereumTransaction', {
      feeOptions: [evmFee('USDC', '1000', 6, USDC)]
    });
    waas.on('GetTokenBalancesDetails', () => evmBalances({ [USDC]: '100' }));

    const error = await send(wallet, { selectFeeOption, waitForStatus: false }).catch(
      (thrown: unknown) => thrown
    );

    expect(error).toMatchObject({
      code: 'OMS_FEE_OPTION_NOT_SELECTED',
      operation: 'wallet.sendTransaction',
      retryable: false,
      txnId: undefined,
      message
    });
    expect(waas.requestsOf('Execute')).toHaveLength(0);
  });

  it.each([
    {
      name: 'failed is terminal after one poll',
      status: 'failed',
      polling: undefined,
      expected: TransactionStatus.Failed,
      resolution: 'resolved'
    },
    {
      name: 'pending is returned at the polling deadline',
      status: 'pending',
      polling: { timeoutMs: 0 },
      expected: TransactionStatus.Pending,
      resolution: 'timed-out'
    },
    {
      name: 'an unknown status stays unresolved until the deadline',
      status: 'future-status',
      polling: { timeoutMs: 0 },
      expected: TransactionStatus.Unknown,
      resolution: 'timed-out'
    }
  ])('status polling: $name', async ({ status, polling, expected, resolution }) => {
    const { waas, wallet } = await setup();
    stubTransaction(waas, 'PrepareEthereumTransaction', {}, { status });

    await expect(send(wallet, { statusPolling: polling })).resolves.toEqual({
      txnId: 'txn-1',
      status: expected,
      statusResolution: resolution
    });
    if (!polling) expect(waas.requestsOf('TransactionStatus')).toHaveLength(1);
  });

  it('stops waiting for a status on time when the device clock is set back', async () => {
    const { waas, wallet } = await setup();
    stubTransaction(waas, 'PrepareEthereumTransaction', {}, { status: 'pending' });
    const start = Date.now();
    let elapsed = 0;
    vi.spyOn(Date, 'now').mockImplementation(() => start - (elapsed += 1_000));

    await expect(
      send(wallet, { statusPolling: { timeoutMs: 30, intervalMs: 5, fastIntervalMs: 5 } })
    ).resolves.toMatchObject({ statusResolution: 'timed-out' });
  });

  it.each([
    { timeoutMs: Number.NaN },
    { timeoutMs: -1 },
    { intervalMs: 0 },
    { fastIntervalMs: Number.POSITIVE_INFINITY },
    { fastPollCount: 1.5 }
  ])('rejects invalid polling options %o before execute', async (statusPolling) => {
    const { waas, wallet } = await setup();
    stubTransaction(waas, 'PrepareEthereumTransaction');

    await expect(send(wallet, { statusPolling })).rejects.toMatchObject({
      code: 'OMS_VALIDATION_ERROR'
    });
    expect(waas.requestsOf('Execute')).toHaveLength(0);
  });

  type Extra = Partial<
    Pick<SendSolanaTransferParams, 'statusPolling' | 'onPrepared' | 'waitForStatus'>
  >;
  /** Every send and contract call, with the address and type of a wallet that can make it. */
  const everySend: Array<
    [string, string, string, (wallet: WalletClientImpl, extra: Extra) => Promise<unknown>]
  > = [
    ['sendTransaction', ETH_ADDRESS, 'ethereum', (wallet, extra) => send(wallet, extra)],
    [
      'callContract',
      ETH_ADDRESS,
      'ethereum',
      (wallet, extra) =>
        wallet.callContract({
          network: Networks.polygon,
          contractAddress: USDC,
          method: 'totalSupply',
          args: [],
          ...extra
        })
    ],
    ['sendSolanaTransfer', SOL_ADDRESS, 'solana', (wallet, extra) => sendSol(wallet, extra)],
    [
      'sendTronTransaction',
      'TNPeeaaFB7K9cmo4uQpcU32zGK8G1NYqeL',
      'tron',
      (wallet, extra) =>
        wallet.sendTronTransaction({
          network: TronNetworks.nile,
          to: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t',
          value: 1n,
          ...extra
        })
    ],
    [
      'callTronContract',
      'TNPeeaaFB7K9cmo4uQpcU32zGK8G1NYqeL',
      'tron',
      (wallet, extra) =>
        wallet.callTronContract({
          network: TronNetworks.nile,
          contractAddress: 'TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf',
          method: 'totalSupply',
          args: [],
          ...extra
        })
    ]
  ];

  async function walletFor(address: string, type: string) {
    const waas = new FakeWaas();
    waas.install();
    const wallet = await createWalletWithSession(address, type as WalletType);
    for (const method of [
      'PrepareEthereumTransaction',
      'PrepareEthereumContractCall',
      'PrepareSolanaTransfer',
      'PrepareTronTransaction',
      'PrepareTronContractCall'
    ]) {
      stubTransaction(waas, method);
    }
    return { waas, wallet };
  }

  it.each(everySend)(
    'rejects invalid polling options before %s prepares',
    async (_, address, type, call) => {
      const { waas, wallet } = await walletFor(address, type);

      await expect(call(wallet, { statusPolling: { intervalMs: 0 } })).rejects.toMatchObject({
        code: 'OMS_VALIDATION_ERROR'
      });
      expect(waas.requests.filter((request) => request.method.startsWith('Prepare'))).toEqual([]);
    }
  );

  it.each(everySend)(
    'awaits onPrepared before %s executes, and sends nothing if it fails',
    async (_, address, type, call) => {
      const { waas, wallet } = await walletFor(address, type);
      const failure = new Error('cannot persist');
      const onPrepared = vi.fn(async (_txnId: string): Promise<void> => {
        expect(waas.requestsOf('Execute')).toHaveLength(0);
        throw failure;
      });

      await expect(call(wallet, { onPrepared, waitForStatus: false })).rejects.toThrow(
        'cannot persist'
      );

      expect(onPrepared).toHaveBeenCalledExactlyOnceWith('txn-1');
      expect(waas.requestsOf('Execute')).toHaveLength(0);
      onPrepared.mockImplementation(async () => {});
      await call(wallet, { onPrepared, waitForStatus: false });
      expect(waas.requestsOf('Execute')).toHaveLength(1);
    }
  );

  it('stops polling once another sign-in replaces the session, keeping the txnId', async () => {
    const waas = new FakeWaas();
    waas.install();
    const signer = new RotatingSigner();
    const wallet = await createWalletWithSession(ETH_ADDRESS, undefined, { signer });
    stubTransaction(waas, 'PrepareEthereumTransaction');
    let answerFirstPoll!: () => void;
    const firstPoll = new Promise<void>((resolve) => (answerFirstPoll = resolve));
    waas.on('TransactionStatus', async () => {
      if (waas.requestsOf('TransactionStatus').length > 1) {
        return jsonResponse({ status: 'executed', txnHash: '0xtx' });
      }
      await firstPoll;
      return jsonResponse({ status: 'pending' });
    });
    const sent = send(wallet, { statusPolling: { fastIntervalMs: 1 } });
    await vi.waitFor(() => expect(waas.requestsOf('TransactionStatus')).toHaveLength(1));

    await wallet.signOut();
    await wallet.startEmailAuth({ email: 'next@example.com' });
    await wallet.completeEmailAuth({ code: waas.sentCodes.get('next@example.com')! });
    answerFirstPoll();

    await expect(sent).rejects.toMatchObject({
      message: 'Transaction was submitted, but status polling failed',
      txnId: 'txn-1',
      cause: { code: 'OMS_SESSION_MISSING' }
    });
    expect(waas.requestsOf('TransactionStatus')).toHaveLength(1);
  });

  it('does not execute once another sign-in replaces the session while a fee option is chosen', async () => {
    const waas = new FakeWaas();
    waas.install();
    const signer = new RotatingSigner();
    const wallet = await createWalletWithSession(ETH_ADDRESS, undefined, { signer });
    stubTransaction(waas, 'PrepareEthereumTransaction');
    // The next sign-in activates the same wallet.
    waas.addWallet(waas.emailIdentity('next@example.com'), {
      id: 'wallet-id',
      address: ETH_ADDRESS
    });
    const signInAgain = async () => {
      await wallet.signOut();
      await wallet.startEmailAuth({ email: 'next@example.com' });
      await wallet.completeEmailAuth({ code: waas.sentCodes.get('next@example.com')! });
      return undefined;
    };

    await expect(send(wallet, { selectFeeOption: signInAgain })).rejects.toMatchObject({
      code: 'OMS_SESSION_MISSING',
      message: 'Active wallet session changed'
    });
    expect(wallet.activeWallet?.id).toBe('wallet-id');
    expect(waas.requestsOf('Execute')).toHaveLength(0);
  });

  it('looks up a transaction status by id without a session', async () => {
    const waas = new FakeWaas();
    waas.install();
    waas.on('TransactionStatus', () => jsonResponse({ status: 'executed', txnHash: '0xtx' }));
    const wallet = new WalletClientImpl({
      publishableKey: 'publishable-key',
      projectId: 'project-id',
      environment: testEnvironment(),
      storage: new MemoryStorageManager(),
      credentialSigner: new MockSigner(),
      trustedPcr0s: null
    });

    await expect(wallet.getTransactionStatus({ txnId: 'txn-1' })).resolves.toEqual({
      status: TransactionStatus.Executed,
      txnHash: '0xtx'
    });
    expect(waas.requestsOf('TransactionStatus')[0].body).toEqual({ txnId: 'txn-1' });
  });
});

describe('WalletClient Solana transfers', () => {
  const solanaBalances = (...balances: unknown[]) => jsonResponse({ balances, errors: [] });

  it('sends a native SOL transfer, shows indexer balances to the selector and polls the status', async () => {
    const { waas, wallet } = await setup(SOL_ADDRESS);
    stubTransaction(
      waas,
      'PrepareSolanaTransfer',
      { txnId: 'txn-sol', feeOptions: [solFee('SOL', '5000')] },
      { status: 'executed', txnHash: 'solana-signature' }
    );
    waas.on('GetTokenBalancesDetails', () => solanaBalances(solBalance('SOL', '2000000')));
    const seen: unknown[] = [];

    await expect(
      sendSol(wallet, {
        mode: TransactionMode.Native,
        selectFeeOption: (options: Parameters<FeeOptionSelector>[0]) => {
          seen.push(
            ...options.map(({ selection, available, availableRaw, decimals }) => ({
              selection,
              available,
              availableRaw,
              decimals
            }))
          );
          return options[0].selection;
        }
      })
    ).resolves.toEqual({
      txnId: 'txn-sol',
      status: TransactionStatus.Executed,
      txnHash: 'solana-signature',
      statusResolution: 'resolved'
    });
    expect(seen).toEqual([
      {
        selection: { token: 'SOL', index: 0 },
        available: '0.002',
        availableRaw: '2000000',
        decimals: 9
      }
    ]);
    expect(waas.requestsOf('PrepareSolanaTransfer')[0].body).toMatchObject({
      network: 'solana:devnet',
      asset: 'SOL',
      amount: '1000000',
      mode: 'native'
    });
    expect(waas.requestsOf('Execute')[0].body).toEqual({
      txnId: 'txn-sol',
      feeOption: { token: 'SOL', index: 0 }
    });
  });

  it('pays a relayed SPL-token transfer with a selected SPL fee option and its balance', async () => {
    const { waas, wallet } = await setup(SOL_ADDRESS);
    stubTransaction(waas, 'PrepareSolanaTransfer', {
      feeOptions: [solFee('SOL', '5000'), solFee('USDC', '10000', SOL_USDC)]
    });
    waas.on('GetTokenBalancesDetails', (request) => {
      expect(request.body.filter.contractWhitelist).toEqual([SOL_USDC]);
      return solanaBalances(solBalance('SOL', '2000000'), solBalance('USDC', '20000', SOL_USDC));
    });
    const available: string[] = [];

    await sendSol(wallet, {
      asset: SOL_MINT,
      amount: 25n,
      waitForStatus: false,
      selectFeeOption: (options: Parameters<FeeOptionSelector>[0]) => {
        available.push(...options.map((option) => String(option.available)));
        return options[1].selection;
      }
    });

    expect(available).toEqual(['0.002', '0.02']);
    expect(waas.requestsOf('PrepareSolanaTransfer')[0].body).toMatchObject({
      asset: SOL_MINT,
      amount: '25',
      mode: 'relayer'
    });
    expect(waas.requestsOf('Execute')[0].body).toEqual({
      txnId: 'txn-1',
      feeOption: { token: 'USDC', index: 1 }
    });
  });

  it('firstAvailable selects an affordable fee option from indexer balances', async () => {
    const { waas, wallet } = await setup(SOL_ADDRESS);
    stubTransaction(waas, 'PrepareSolanaTransfer', {
      feeOptions: [solFee('SOL', '5000'), solFee('USDC', '10000', SOL_USDC)]
    });
    waas.on('GetTokenBalancesDetails', () =>
      solanaBalances(solBalance('SOL', '1000'), solBalance('USDC', '20000', SOL_USDC))
    );

    await sendSol(wallet, {
      selectFeeOption: FeeOptionSelector.firstAvailable,
      waitForStatus: false
    });

    expect(waas.requestsOf('Execute')[0].body).toEqual({
      txnId: 'txn-1',
      feeOption: { token: 'USDC', index: 1 }
    });
  });

  it('executes a sponsored transfer without a fee option or a balance lookup', async () => {
    const { waas, wallet } = await setup(SOL_ADDRESS);
    stubTransaction(waas, 'PrepareSolanaTransfer');

    await expect(
      sendSol(wallet, { selectFeeOption: FeeOptionSelector.firstAvailable, waitForStatus: false })
    ).resolves.toMatchObject({ status: TransactionStatus.Pending });
    expect(waas.requestsOf('Execute')[0].body).toEqual({ txnId: 'txn-1' });
    expect(waas.requestsOf('GetTokenBalancesDetails')).toHaveLength(0);
  });

  it('refuses a Solana transfer for an Ethereum wallet without sending a request', async () => {
    const { waas, wallet } = await setup();

    await expect(sendSol(wallet, { amount: 1n })).rejects.toMatchObject({
      code: 'OMS_VALIDATION_ERROR',
      operation: 'wallet.sendSolanaTransfer'
    });
    expect(waas.requests).toHaveLength(0);
  });

  it('preserves unsupported asset details from WaaS', async () => {
    const { waas, wallet } = await setup(SOL_ADDRESS);
    waas.on('PrepareSolanaTransfer', () =>
      jsonResponse(
        { code: 7312, name: 'UnsupportedAsset', message: 'Unsupported asset', status: 400 },
        400
      )
    );

    await expect(sendSol(wallet, { asset: 'not-a-mint', amount: 1n })).rejects.toMatchObject({
      code: 'OMS_REQUEST_FAILED',
      operation: 'wallet.sendSolanaTransfer',
      status: 400,
      upstreamError: { code: '7312', name: 'UnsupportedAsset', message: 'Unsupported asset' }
    });
  });
});

describe('WalletClient Execute refused before submission', () => {
  it.each([
    { name: 'InvalidSignature', code: '7201', status: 400 },
    { name: 'UsageLimitExceeded', code: '7205', status: 429 },
    { name: 'Unauthorized', code: '7207', status: 401 },
    { name: 'InvalidRequest', code: '7200', status: 400 },
    { name: 'TransactionNotFound', code: '7308', status: 404 },
    { name: 'InvalidFeeOption', code: '7310', status: 400 },
    { name: 'PreconditionFailed', code: '7206', status: 412 },
    { name: 'GuardRejected', code: '7315', status: 403, sdkCode: 'OMS_GUARD_REJECTED' },
    // 503, but the guard refuses before WaaS claims the transaction, so nothing was sent.
    { name: 'GuardUnavailable', code: '7316', status: 503, sdkCode: 'OMS_GUARD_UNAVAILABLE' }
  ] as {
    name: Parameters<typeof waasErrorResponse>[0];
    code: string;
    status: number;
    sdkCode?: string;
  }[])(
    'reports an Execute refused with $name ($code) as a request failure',
    async ({ name, code, status, sdkCode }) => {
      const { waas, wallet } = await setup(TO);
      waas.on('Execute', () => waasErrorResponse(name));
      stubTransaction(waas, 'PrepareEthereumTransaction');
      waas.on('GetCredential', () => jsonResponse({ credential: testCredential() }));

      const error = await send(wallet, { to: TO }).catch((caught: unknown) => caught);

      expect(error).toMatchObject({
        name: 'OMSWalletRequestError',
        code: sdkCode ?? 'OMS_REQUEST_FAILED',
        operation: 'wallet.execute',
        status,
        // A nonce conflict or an unavailable guard can clear on a later attempt.
        retryable: code === '7206' || code === '7316',
        upstreamError: { service: 'waas', name, code }
      });
      expect((error as { txnId?: string }).txnId).toBeUndefined();
      // 7206 is first resent by the signed fetch with a fresh nonce.
      expect(waas.requestsOf('Execute')).toHaveLength(code === '7206' ? 3 : 1);
    }
  );
});

describe('calls on the active wallet itself', () => {
  const SELF = CHECKSUMMED_ADDRESSES[0];
  const TRON_SELF = 'TNPeeaaFB7K9cmo4uQpcU32zGK8G1NYqeL';
  const lowerSelf = SELF.toLowerCase() as `0x${string}`;

  it.each<[string, string, string, (wallet: WalletClientImpl) => Promise<unknown>]>([
    [
      'sendTransaction with data',
      SELF,
      'ethereum',
      (wallet) =>
        wallet.sendTransaction({ network: Networks.polygon, to: lowerSelf, data: '0x1234' })
    ],
    [
      'callContract',
      SELF,
      'ethereum',
      (wallet) =>
        wallet.callContract({
          network: Networks.polygon,
          contractAddress: lowerSelf,
          method: 'totalSupply'
        })
    ],
    [
      'callContract without 0x',
      SELF,
      'ethereum',
      (wallet) =>
        wallet.callContract({
          network: Networks.polygon,
          contractAddress: lowerSelf.slice(2) as `0x${string}`,
          method: 'totalSupply'
        })
    ],
    [
      'sendSolanaTransfer',
      SOL_ADDRESS,
      'solana',
      (wallet) => sendSol(wallet, { asset: SOL_ADDRESS })
    ],
    [
      'sendTronTransaction with data',
      TRON_SELF,
      'tron',
      (wallet) =>
        wallet.sendTronTransaction({ network: TronNetworks.nile, to: TRON_SELF, data: '0x' })
    ],
    [
      'callTronContract',
      TRON_SELF,
      'tron',
      (wallet) =>
        wallet.callTronContract({
          network: TronNetworks.nile,
          contractAddress: TRON_SELF,
          method: 'totalSupply'
        })
    ]
  ])('refuses %s before any request', async (_, address, type, call) => {
    const waas = new FakeWaas();
    waas.install();
    const wallet = await createWalletWithSession(address, type as WalletType);

    await expect(call(wallet)).rejects.toMatchObject({
      code: 'OMS_VALIDATION_ERROR',
      message: "A contract call to the wallet's own address is not allowed"
    });
    expect(waas.requests).toEqual([]);
  });

  it('sends a plain native transfer to the wallet itself', async () => {
    const { waas, wallet } = await setup(SELF);
    stubTransaction(waas, 'PrepareEthereumTransaction');

    // An empty string, from a caller without types, is no data either.
    for (const data of [undefined, '0x', '' as '0x']) {
      await send(wallet, { to: SELF, value: 1n, data, waitForStatus: false });
    }

    expect(waas.requestsOf('Execute')).toHaveLength(3);
    expect(waas.requestsOf('PrepareEthereumTransaction').map(({ body }) => body.data)).toEqual([
      undefined,
      '0x',
      undefined
    ]);
  });
});

describe('EVM address checksums', () => {
  it.each([
    ...CHECKSUMMED_ADDRESSES,
    CHECKSUMMED_ADDRESSES[0].toLowerCase(),
    `0x${CHECKSUMMED_ADDRESSES[0].slice(2).toUpperCase()}`,
    `0X${CHECKSUMMED_ADDRESSES[0].slice(2)}`,
    CHECKSUMMED_ADDRESSES[0].slice(2)
  ])('accepts %s', (address) => {
    expect(() => requireAddressChecksum(address, 'to')).not.toThrow();
  });

  it.each([
    BAD_CHECKSUM_ADDRESS,
    BAD_CHECKSUM_ADDRESS.slice(2),
    `0X${BAD_CHECKSUM_ADDRESS.slice(2)}`
  ])('refuses %s', (address) => {
    expect(() => requireAddressChecksum(address, 'to')).toThrow('the checksum of');
  });

  it('refuses a wrong checksum on every send and call before any request', async () => {
    const waas = new FakeWaas();
    waas.install();
    const wallet = await createWalletWithSession();
    const network = Networks.polygon;
    const bad = BAD_CHECKSUM_ADDRESS;
    const call = (args: Array<{ type: string; value: unknown }>, contractAddress = TO) =>
      wallet.callContract({
        network,
        contractAddress: contractAddress as `0x${string}`,
        method: 'mint',
        args
      });

    const refusals: Array<[Promise<unknown>, string]> = [
      [wallet.sendTransaction({ network, to: bad, value: 1n }), 'to'],
      [call([], bad), 'contractAddress'],
      [call([{ type: 'address', value: bad }]), 'args[0]'],
      [call([{ type: 'address[1][]', value: [[bad]] }]), 'args[0][0][0]'],
      [call([{ type: 'address[]', value: JSON.stringify([TO, bad]) }]), 'args[0][1]'],
      [call([{ type: 'tuple', value: [{ type: 'address', value: bad }] }]), 'args[0][0]'],
      [call([{ type: 'tuple[]', value: [[{ type: 'address', value: bad }]] }]), 'args[0][0][0]']
    ];
    for (const [refusal, field] of refusals) {
      await expect(refusal).rejects.toMatchObject(checksumError(field));
    }
    // viem refuses the args it encodes itself.
    await expect(
      wallet.sendTransaction({
        network,
        to: TO,
        abi: parseAbi(['function mint(address to)']),
        functionName: 'mint',
        args: [bad]
      })
    ).rejects.toMatchObject({
      code: 'OMS_VALIDATION_ERROR',
      message: expect.stringContaining('checksum')
    });
    expect(waas.requests).toHaveLength(0);
  });
});
