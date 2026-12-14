import { afterEach, describe, expect, it, vi } from 'vitest';

import { WalletClientImpl } from '../src/clients/walletClient';
import { Networks, TronNetworks } from '../src/networks';
import { FeeOptionSelector } from '../src/types/transactionTypes';
import { TransactionStatus, WalletType } from '../src/types/waas';
import { createWalletWithSession, jsonResponse, requestCount } from './fixtures/helpers.js';

const tronWalletAddress = 'TNPeeaaFB7K9cmo4uQpcU32zGK8G1NYqeL';
const tronWalletHex = '0x8840e6c55b9ada326d211d818c34a994aeced808';
const tronRecipient = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
const tronUsdt = 'TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('WalletClient Tron', () => {
  it('sends a plain TRX transfer without a data field in native mode', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input.toString();
      const body = JSON.parse(init?.body as string);

      if (url.endsWith('/PrepareTronTransaction')) {
        expect(body).toEqual({
          network: 'tron:nile',
          walletId: 'wallet-id',
          to: tronRecipient,
          value: '1000000',
          mode: 'native'
        });
        expect(body).not.toHaveProperty('data');
        return jsonResponse(sponsoredPrepareResponse('txn-trx'));
      }
      if (url.endsWith('/Execute')) {
        expect(body).toEqual({ txnId: 'txn-trx' });
        return jsonResponse({ status: 'pending' });
      }
      if (url.endsWith('/TransactionStatus')) {
        return jsonResponse({ status: 'executed', txnHash: 'tron-txid' });
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const wallet = createTronWalletWithSession();

    await expect(
      wallet.sendTronTransaction({
        network: TronNetworks.nile,
        to: tronRecipient,
        value: 1_000_000n
      })
    ).resolves.toEqual({
      txnId: 'txn-trx',
      status: TransactionStatus.Executed,
      txnHash: 'tron-txid',
      statusResolution: 'resolved'
    });
  });

  it("forwards data: '0x' as a contract call to the payable fallback", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input.toString();
      const body = JSON.parse(init?.body as string);

      if (url.endsWith('/PrepareTronTransaction')) {
        expect(body).toEqual({
          network: 'tron:nile',
          walletId: 'wallet-id',
          to: tronUsdt,
          value: '0',
          data: '0x',
          mode: 'native'
        });
        return jsonResponse(sponsoredPrepareResponse('txn-fallback'));
      }
      if (url.endsWith('/Execute')) {
        return jsonResponse({ status: 'pending' });
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const wallet = createTronWalletWithSession();

    await expect(
      wallet.sendTronTransaction({
        network: TronNetworks.nile,
        to: tronUsdt,
        data: '0x',
        waitForStatus: false
      })
    ).resolves.toMatchObject({ txnId: 'txn-fallback', status: TransactionStatus.Pending });
  });

  it('prepares a TRC-20 contract call through the wallet service ABI encoder', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input.toString();
      const body = JSON.parse(init?.body as string);

      if (url.endsWith('/PrepareTronContractCall')) {
        expect(body).toEqual({
          network: 'tron:mainnet',
          walletId: 'wallet-id',
          contract: tronUsdt,
          method: 'transfer',
          args: [
            { type: 'address', value: tronRecipient },
            { type: 'uint256', value: '1000000' }
          ],
          mode: 'native'
        });
        return jsonResponse(sponsoredPrepareResponse('txn-trc20'));
      }
      if (url.endsWith('/Execute')) {
        return jsonResponse({ status: 'pending' });
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const wallet = createTronWalletWithSession();

    await expect(
      wallet.callTronContract({
        network: TronNetworks.mainnet,
        contractAddress: tronUsdt,
        method: 'transfer',
        args: [
          { type: 'address', value: tronRecipient },
          { type: 'uint256', value: '1000000' }
        ],
        waitForStatus: false
      })
    ).resolves.toMatchObject({ txnId: 'txn-trc20' });
  });

  it('rejects a full function signature as the contract method before any request', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      createTronWalletWithSession().callTronContract({
        network: TronNetworks.nile,
        contractAddress: tronUsdt,
        method: 'transfer(address,uint256)',
        args: [{ type: 'uint256', value: '1' }]
      })
    ).rejects.toMatchObject({ code: 'OMS_VALIDATION_ERROR', operation: 'wallet.callTronContract' });
    await expect(
      createWalletWithSession('0x9999999999999999999999999999999999999999').callContract({
        network: Networks.polygon,
        contractAddress: '0x1111111111111111111111111111111111111111',
        method: 'transfer(address,uint256)'
      })
    ).rejects.toMatchObject({ code: 'OMS_VALIDATION_ERROR', operation: 'wallet.callContract' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ['sends when the quoted worst case fits the cap', '900', true],
    ['sends when the quoted worst case equals the cap', '1000', true],
    ['refuses a quote above the cap', '1001', false],
    ['refuses a quote that does not confirm the cap', undefined, false]
  ] as const)('maxBurn: %s', async (_name, quotedMaxBurn, sent) => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input.toString();
      const body = JSON.parse(init?.body as string);
      if (url.endsWith('/PrepareTronContractCall')) {
        expect(body.maxBurn).toBe('1000');
        return jsonResponse({
          ...sponsoredPrepareResponse('txn-cap'),
          ...(quotedMaxBurn === undefined ? {} : { maxBurn: quotedMaxBurn })
        });
      }
      if (url.endsWith('/Execute')) return jsonResponse({ status: 'pending' });
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const result = createTronWalletWithSession().callTronContract({
      network: TronNetworks.nile,
      contractAddress: tronUsdt,
      method: 'transfer',
      args: [
        { type: 'address', value: tronRecipient },
        { type: 'uint256', value: '1' }
      ],
      maxBurn: 1000n,
      waitForStatus: false
    });
    if (sent) {
      await expect(result).resolves.toMatchObject({ txnId: 'txn-cap' });
    } else {
      await expect(result).rejects.toMatchObject({
        code: 'OMS_INVALID_RESPONSE',
        operation: 'wallet.callTronContract'
      });
    }
    expect(requestCount(fetchMock, '/Execute')).toBe(sent ? 1 : 0);
  });

  it('rejects a maxBurn that is not a positive bigint before any request', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await expect(
      createTronWalletWithSession().sendTronTransaction({
        network: TronNetworks.nile,
        to: tronRecipient,
        value: 1n,
        maxBurn: 0n
      })
    ).rejects.toMatchObject({ code: 'OMS_VALIDATION_ERROR' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('acknowledges a sponsored Tron transaction with an empty fee option list', async () => {
    const selectFeeOption = vi.fn(() => undefined);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = input.toString();
        if (url.endsWith('/PrepareTronTransaction')) {
          return jsonResponse(sponsoredPrepareResponse('txn-sponsored'));
        }
        if (url.endsWith('/Execute')) {
          expect(JSON.parse(init?.body as string)).toEqual({ txnId: 'txn-sponsored' });
          return jsonResponse({ status: 'pending' });
        }
        throw new Error(`Unexpected request: ${url}`);
      })
    );

    const wallet = createTronWalletWithSession();
    await wallet.sendTronTransaction({
      network: TronNetworks.nile,
      to: tronRecipient,
      value: 1n,
      selectFeeOption,
      waitForStatus: false
    });

    expect(selectFeeOption).toHaveBeenCalledWith([]);
  });

  it('firstAvailable pays an unsponsored Tron fee using the TRX balance', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input.toString();
      const body = JSON.parse(init?.body as string);

      if (url.endsWith('/PrepareTronTransaction')) {
        return jsonResponse({
          txnId: 'txn-burn',
          status: 'quoted',
          feeOptions: [
            {
              token: { network: 'tron:nile', name: 'TRX', symbol: 'TRX', type: 'NATIVE' },
              value: '345000',
              displayValue: '0.345'
            }
          ],
          sponsored: false,
          expiresAt: '2099-01-01T00:00:00Z'
        });
      }
      if (url === 'https://tron-indexer.example/GetTokenBalancesDetails') {
        expect(body).toEqual({
          networks: ['tron:nile'],
          filter: { accountAddresses: [tronWalletAddress], omitNativeBalances: false },
          omitMetadata: true
        });
        return jsonResponse({
          balances: [
            {
              network: 'tron:nile',
              accountAddress: tronWalletAddress,
              assetType: 'native',
              name: 'Tron',
              symbol: 'TRX',
              decimals: 6,
              balance: '2000000',
              formattedBalance: '2',
              verificationStatus: 'unknown',
              verificationSource: 'none'
            }
          ],
          errors: []
        });
      }
      if (url.endsWith('/Execute')) {
        expect(body).toEqual({ txnId: 'txn-burn', feeOption: { token: 'TRX', index: 0 } });
        return jsonResponse({ status: 'pending' });
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const wallet = createTronWalletWithSession();
    const selectFeeOption = vi.fn((options: Parameters<FeeOptionSelector>[0]) => {
      expect(options[0]).toMatchObject({ availableRaw: '2000000', available: '2', decimals: 6 });
      return FeeOptionSelector.firstAvailable(options);
    });

    await expect(
      wallet.sendTronTransaction({
        network: TronNetworks.nile,
        to: tronRecipient,
        value: 1_000_000n,
        selectFeeOption,
        waitForStatus: false
      })
    ).resolves.toMatchObject({ txnId: 'txn-burn' });
    expect(selectFeeOption).toHaveBeenCalledOnce();
  });

  it('reads Tron fee balances for the transaction network by token contract address', async () => {
    const tronBalance = (network: string, assetType: string, balance: string) => ({
      network,
      accountAddress: tronWalletAddress,
      assetType,
      ...(assetType === 'fungible-token'
        ? { contractAddress: tronUsdt, tokenStandard: 'trc20', name: 'Tether USD', symbol: 'USDT' }
        : { name: 'Tron', symbol: 'TRX' }),
      decimals: 6,
      balance,
      formattedBalance: balance,
      verificationStatus: 'unknown',
      verificationSource: 'none'
    });
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input.toString();
      const body = JSON.parse(init?.body as string);

      if (url.endsWith('/PrepareTronTransaction')) {
        return jsonResponse({
          txnId: 'txn-fee',
          status: 'quoted',
          feeOptions: [
            {
              token: { network: 'tron:nile', name: 'TRX', symbol: 'TRX', type: 'NATIVE' },
              value: '345000',
              displayValue: '0.345'
            },
            {
              token: {
                network: 'tron:nile',
                name: 'Tether USD',
                symbol: 'USDT',
                type: 'TRC20',
                decimals: 6,
                contractAddress: tronUsdt
              },
              value: '100000',
              displayValue: '0.1'
            }
          ],
          sponsored: false,
          expiresAt: '2099-01-01T00:00:00Z'
        });
      }
      if (url === 'https://tron-indexer.example/GetTokenBalancesDetails') {
        expect(body).toEqual({
          networks: ['tron:nile'],
          filter: {
            accountAddresses: [tronWalletAddress],
            omitNativeBalances: false,
            contractWhitelist: [tronUsdt]
          },
          omitMetadata: true
        });
        return jsonResponse({
          balances: [
            tronBalance('tron:mainnet', 'native', '9000000'),
            tronBalance('tron:nile', 'native', '2000000'),
            tronBalance('tron:nile', 'fungible-token', '5000000'),
            tronBalance('tron:mainnet', 'fungible-token', '7000000')
          ],
          errors: []
        });
      }
      if (url.endsWith('/Execute')) {
        expect(body).toEqual({ txnId: 'txn-fee', feeOption: { token: 'USDT', index: 1 } });
        return jsonResponse({ status: 'pending' });
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    const seenOptions: unknown[] = [];
    const selectFeeOption = vi.fn((options: Parameters<FeeOptionSelector>[0]) => {
      seenOptions.push(
        ...options.map(({ selection, available, availableRaw, decimals }) => ({
          selection,
          available,
          availableRaw,
          decimals
        }))
      );
      return options[1].selection;
    });

    await createTronWalletWithSession().sendTronTransaction({
      network: TronNetworks.nile,
      to: tronRecipient,
      value: 1n,
      selectFeeOption,
      waitForStatus: false
    });

    expect(selectFeeOption).toHaveBeenCalledOnce();
    expect(requestCount(fetchMock, '/Execute')).toBe(1);
    expect(seenOptions).toEqual([
      {
        selection: { token: 'TRX', index: 0 },
        available: '2',
        availableRaw: '2000000',
        decimals: 6
      },
      {
        selection: { token: 'USDT', index: 1 },
        available: '5',
        availableRaw: '5000000',
        decimals: 6
      }
    ]);
  });

  it('signs Tron messages and typed data without an EVM network', async () => {
    const bodies: Record<string, unknown> = {};
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = input.toString();
        bodies[url.slice(url.lastIndexOf('/') + 1)] = JSON.parse(init?.body as string);
        return jsonResponse({ signature: '0xtron-signature' });
      })
    );

    const wallet = createTronWalletWithSession();
    const typedData = {
      domain: { name: 'Example', chainId: 3448148188n, verifyingContract: tronUsdt },
      types: { Mail: [{ name: 'to', type: 'address' }] },
      primaryType: 'Mail',
      message: { to: tronRecipient }
    };

    await expect(wallet.signTronMessage({ message: 'hello' })).resolves.toBe('0xtron-signature');
    await expect(wallet.signTronTypedData({ typedData })).resolves.toBe('0xtron-signature');
    expect(bodies.SignMessage).toEqual({ network: '', walletId: 'wallet-id', message: 'hello' });
    expect(bodies.SignTypedData).toEqual({
      network: '',
      walletId: 'wallet-id',
      typedData: { ...typedData, domain: { ...typedData.domain, chainId: '3448148188' } }
    });
  });

  it('rejects Tron operations for an active Ethereum or Solana wallet before any request', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    for (const address of [
      '0x9999999999999999999999999999999999999999',
      '4Nd1mYQbqjVU2aR7cJNPyqW9XjHnBYvWQd7ZxYxvT6uP'
    ]) {
      const wallet = createWalletWithSession(address);
      await expect(
        wallet.sendTronTransaction({ network: TronNetworks.nile, to: tronRecipient, value: 1n })
      ).rejects.toMatchObject({
        code: 'OMS_VALIDATION_ERROR',
        operation: 'wallet.sendTronTransaction'
      });
      await expect(wallet.signTronMessage({ message: 'hello' })).rejects.toMatchObject({
        code: 'OMS_VALIDATION_ERROR',
        operation: 'wallet.signTronMessage'
      });
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects EVM and Solana operations for an active Tron wallet before any request', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const wallet = createTronWalletWithSession();

    await expect(
      wallet.sendTransaction({ network: Networks.polygon, to: tronWalletHex, value: 1n })
    ).rejects.toMatchObject({ code: 'OMS_VALIDATION_ERROR', operation: 'wallet.sendTransaction' });
    await expect(
      wallet.signMessage({ network: Networks.polygon, message: 'hello' })
    ).rejects.toMatchObject({ code: 'OMS_VALIDATION_ERROR', operation: 'wallet.signMessage' });
    await expect(wallet.signSolanaMessage({ message: 'hello' })).rejects.toMatchObject({
      code: 'OMS_VALIDATION_ERROR',
      operation: 'wallet.signSolanaMessage'
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('creates and activates a Tron wallet through the tron network family', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = input.toString();
        expect(url.endsWith('/CreateWallet')).toBe(true);
        expect(JSON.parse(init?.body as string)).toMatchObject({ networkFamily: 'tron' });
        return jsonResponse({
          wallet: {
            id: 'wallet-tron',
            address: tronWalletAddress,
            networkFamily: 'tron',
            keyOrigin: 'enclave'
          }
        });
      })
    );
    const wallet = createWalletWithSession('0x9999999999999999999999999999999999999999');

    const result = await wallet.createWallet({ walletType: WalletType.Tron });

    const expected = {
      id: 'wallet-tron',
      type: 'tron',
      address: tronWalletAddress,
      reference: undefined,
      keyOrigin: 'enclave'
    };
    expect(result).toEqual({ wallet: expected });
    expect(wallet.activeWallet).toEqual(expected);
  });
});

describe('WalletClient Tron Execute refused before broadcast', () => {
  /** A Tron transfer whose Execute WaaS answers with `error`. */
  async function sendTronTransferRejectedWith(error: { name: string; code: number }) {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = input.toString();
      if (url.endsWith('/PrepareTronTransaction')) {
        return jsonResponse(sponsoredPrepareResponse('txn-trx'));
      }
      if (url.endsWith('/Execute')) {
        return jsonResponse({ ...error, message: error.name, status: 400 }, 400);
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    const wallet = createTronWalletWithSession();
    return wallet
      .sendTronTransaction({ network: TronNetworks.nile, to: tronRecipient, value: 1_000_000n })
      .catch((caught: unknown) => caught);
  }

  it.each([
    { name: 'InvalidRequest', code: 7200 },
    { name: 'InvalidFeeOption', code: 7310 }
  ])('reports a Tron Execute refused with $name ($code) as a request failure', async (error) => {
    // WaaS raises these while it prices the transaction again, before it claims and broadcasts it.
    const caught = await sendTronTransferRejectedWith(error);

    expect(caught).toMatchObject({
      name: 'OMSWalletRequestError',
      code: 'OMS_REQUEST_FAILED',
      operation: 'wallet.execute',
      status: 400,
      upstreamError: { service: 'waas', name: error.name, code: String(error.code) }
    });
    expect((caught as { txnId?: string }).txnId).toBeUndefined();
  });

  it('keeps a Tron Execute answered with TransactionExpired unconfirmed', async () => {
    // WaaS also returns TransactionExpired for a transaction an earlier Execute already claimed.
    const caught = await sendTronTransferRejectedWith({ name: 'TransactionExpired', code: 7309 });

    expect(caught).toMatchObject({
      code: 'OMS_TRANSACTION_EXECUTION_UNCONFIRMED',
      txnId: 'txn-trx',
      upstreamError: { service: 'waas', name: 'TransactionExpired', code: '7309' }
    });
  });
});

function sponsoredPrepareResponse(txnId: string) {
  return {
    txnId,
    status: 'quoted',
    feeOptions: [],
    sponsored: true,
    expiresAt: '2099-01-01T00:00:00Z'
  };
}

function createTronWalletWithSession(): WalletClientImpl {
  return createWalletWithSession(tronWalletAddress, 'tron');
}
