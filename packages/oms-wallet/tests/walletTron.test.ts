import { afterEach, describe, expect, it, vi } from 'vitest';

import { Networks, TronNetworks } from '../src/networks';
import { FeeOptionSelector } from '../src/types/transactionTypes';
import { TransactionStatus, WalletType } from '../src/types/waas';
import { FakeWaas } from './fixtures/fakeWaas.js';
import { createWalletWithSession, jsonResponse, quoteResponse } from './fixtures/helpers.js';

const tronWalletAddress = 'TNPeeaaFB7K9cmo4uQpcU32zGK8G1NYqeL';
const tronWalletHex = '0x8840e6c55b9ada326d211d818c34a994aeced808';
const tronRecipient = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
const tronUsdt = 'TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf';
const transferArgs = [
  { type: 'address', value: tronRecipient },
  { type: 'uint256', value: '1' }
];

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function setup() {
  const waas = new FakeWaas();
  waas.install();
  return { waas, wallet: await createWalletWithSession(tronWalletAddress, 'tron') };
}

function stubPrepare(
  waas: FakeWaas,
  method: string,
  extra: Record<string, unknown> = {},
  feeOptions: unknown[] = []
) {
  waas.on('Execute', () => jsonResponse({ status: 'pending' }));
  waas.on(method, () =>
    quoteResponse({ feeOptions, sponsored: feeOptions.length === 0, ...extra })
  );
}

const trxFee = {
  token: { network: 'tron:nile', name: 'TRX', symbol: 'TRX', type: 'NATIVE' },
  value: '345000',
  displayValue: '0.345'
};
const usdtFee = {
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
};

function tronBalance(network: string, assetType: 'native' | 'fungible-token', balance: string) {
  return {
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
  };
}

const sendTrx = (
  wallet: Awaited<ReturnType<typeof setup>>['wallet'],
  extra: Record<string, unknown> = {}
) =>
  wallet.sendTronTransaction({
    network: TronNetworks.nile,
    to: tronRecipient,
    value: 1_000_000n,
    ...extra
  });

describe('WalletClient Tron', () => {
  it('sends a plain TRX transfer without a data field and returns the polled status', async () => {
    const { waas, wallet } = await setup();
    stubPrepare(waas, 'PrepareTronTransaction');
    waas.on('TransactionStatus', () => jsonResponse({ status: 'executed', txnHash: 'tron-txid' }));

    await expect(sendTrx(wallet)).resolves.toEqual({
      txnId: 'txn-1',
      status: TransactionStatus.Executed,
      txnHash: 'tron-txid',
      statusResolution: 'resolved'
    });
    const body = waas.requestsOf('PrepareTronTransaction')[0].body;
    expect(body).toMatchObject({
      network: 'tron:nile',
      walletId: 'wallet-id',
      to: tronRecipient,
      value: '1000000',
      mode: 'native'
    });
    expect(body).not.toHaveProperty('data');
    expect(waas.requestsOf('Execute')[0].body).toEqual({ txnId: 'txn-1' });
  });

  it('sends empty data as a plain TRX transfer, also to the wallet itself', async () => {
    const { waas, wallet } = await setup();
    stubPrepare(waas, 'PrepareTronTransaction');

    await sendTrx(wallet, { to: tronWalletAddress, data: '' as '0x', waitForStatus: false });

    expect(waas.requestsOf('PrepareTronTransaction')[0].body).not.toHaveProperty('data');
  });

  it("forwards data: '0x' as a contract call to the payable fallback", async () => {
    const { waas, wallet } = await setup();
    stubPrepare(waas, 'PrepareTronTransaction');

    await sendTrx(wallet, { to: tronUsdt, value: undefined, data: '0x', waitForStatus: false });

    expect(waas.requestsOf('PrepareTronTransaction')[0].body).toMatchObject({
      to: tronUsdt,
      value: '0',
      data: '0x'
    });
  });

  it.each([
    ['sends when the quoted worst case fits the cap', '900', true],
    ['sends when the quoted worst case equals the cap', '1000', true],
    ['refuses a quote above the cap', '1001', false],
    ['refuses a quote that does not confirm the cap', undefined, false]
  ] as const)('maxBurn: %s', async (_name, quotedMaxBurn, sent) => {
    const { waas, wallet } = await setup();
    stubPrepare(waas, 'PrepareTronContractCall', quotedMaxBurn ? { maxBurn: quotedMaxBurn } : {});

    const result = wallet.callTronContract({
      network: TronNetworks.nile,
      contractAddress: tronUsdt,
      method: 'transfer',
      args: transferArgs,
      maxBurn: 1000n,
      waitForStatus: false
    });

    if (sent) {
      await expect(result).resolves.toMatchObject({ txnId: 'txn-1' });
    } else {
      await expect(result).rejects.toMatchObject({
        code: 'OMS_INVALID_RESPONSE',
        operation: 'wallet.callTronContract'
      });
    }
    expect(waas.requestsOf('PrepareTronContractCall')[0].body).toMatchObject({
      network: 'tron:nile',
      contract: tronUsdt,
      method: 'transfer',
      args: transferArgs,
      maxBurn: '1000'
    });
    expect(waas.requestsOf('Execute')).toHaveLength(sent ? 1 : 0);
  });

  it('refuses invalid input without sending a request', async () => {
    const { waas, wallet } = await setup();
    const evm = await createWalletWithSession('0x9999999999999999999999999999999999999999');

    await expect(
      wallet.callTronContract({
        network: TronNetworks.nile,
        contractAddress: tronUsdt,
        method: 'transfer(address,uint256)',
        args: [{ type: 'uint256', value: '1' }]
      })
    ).rejects.toMatchObject({ code: 'OMS_VALIDATION_ERROR', operation: 'wallet.callTronContract' });
    await expect(
      evm.callContract({
        network: Networks.polygon,
        contractAddress: '0x1111111111111111111111111111111111111111',
        method: 'transfer(address,uint256)'
      })
    ).rejects.toMatchObject({ code: 'OMS_VALIDATION_ERROR', operation: 'wallet.callContract' });
    await expect(sendTrx(wallet, { value: 1n, maxBurn: 0n })).rejects.toMatchObject({
      code: 'OMS_VALIDATION_ERROR'
    });
    expect(waas.requests).toHaveLength(0);
  });

  it('acknowledges a sponsored transaction with an empty fee option list', async () => {
    const { waas, wallet } = await setup();
    stubPrepare(waas, 'PrepareTronTransaction');
    const selectFeeOption = vi.fn(() => undefined);

    await sendTrx(wallet, { selectFeeOption, waitForStatus: false });

    expect(selectFeeOption).toHaveBeenCalledWith([]);
  });

  it('firstAvailable pays an unsponsored fee using the TRX balance', async () => {
    const { waas, wallet } = await setup();
    stubPrepare(waas, 'PrepareTronTransaction', {}, [trxFee]);
    waas.on('GetTokenBalancesDetails', () =>
      jsonResponse({ balances: [tronBalance('tron:nile', 'native', '2000000')], errors: [] })
    );

    await sendTrx(wallet, {
      selectFeeOption: FeeOptionSelector.firstAvailable,
      waitForStatus: false
    });

    expect(waas.requestsOf('Execute')[0].body).toEqual({
      txnId: 'txn-1',
      feeOption: { token: 'TRX', index: 0 }
    });
  });

  it('reads fee balances for the transaction network by token contract address', async () => {
    const { waas, wallet } = await setup();
    stubPrepare(waas, 'PrepareTronTransaction', {}, [trxFee, usdtFee]);
    waas.on('GetTokenBalancesDetails', () =>
      jsonResponse({
        balances: [
          tronBalance('tron:mainnet', 'native', '9000000'),
          tronBalance('tron:nile', 'native', '2000000'),
          tronBalance('tron:nile', 'fungible-token', '5000000'),
          tronBalance('tron:mainnet', 'fungible-token', '7000000')
        ],
        errors: []
      })
    );
    const seen: unknown[] = [];

    await sendTrx(wallet, {
      value: 1n,
      waitForStatus: false,
      selectFeeOption: (options: Parameters<FeeOptionSelector>[0]) => {
        seen.push(
          ...options.map(({ selection, available, availableRaw }) => ({
            selection,
            available,
            availableRaw
          }))
        );
        return options[1].selection;
      }
    });

    expect(seen).toEqual([
      { selection: { token: 'TRX', index: 0 }, available: '2', availableRaw: '2000000' },
      { selection: { token: 'USDT', index: 1 }, available: '5', availableRaw: '5000000' }
    ]);
    expect(waas.requestsOf('GetTokenBalancesDetails')[0].body).toMatchObject({
      networks: ['tron:nile'],
      filter: { accountAddresses: [tronWalletAddress], contractWhitelist: [tronUsdt] }
    });
    expect(waas.requestsOf('Execute')[0].body).toEqual({
      txnId: 'txn-1',
      feeOption: { token: 'USDT', index: 1 }
    });
  });

  it('signs messages and typed data without an EVM network', async () => {
    const { waas, wallet } = await setup();
    waas.on('SignMessage', () => jsonResponse({ signature: '0xtron-signature' }));
    waas.on('SignTypedData', () => jsonResponse({ signature: '0xtron-signature' }));
    const typedData = {
      domain: { name: 'Example', chainId: 3448148188n, verifyingContract: tronUsdt },
      types: { Mail: [{ name: 'to', type: 'address' }] },
      primaryType: 'Mail',
      message: { to: tronRecipient }
    };

    await expect(wallet.signTronMessage({ message: 'hello' })).resolves.toBe('0xtron-signature');
    await expect(wallet.signTronTypedData({ typedData })).resolves.toBe('0xtron-signature');
    expect(waas.requestsOf('SignMessage')[0].body).toMatchObject({
      network: '',
      walletId: 'wallet-id'
    });
    const body = waas.requestsOf('SignTypedData')[0].body;
    expect(body).toMatchObject({ network: '' });
    expect(JSON.parse(body.typedData as string)).toMatchObject({
      domain: { chainId: '3448148188' }
    });
  });

  it('refuses Tron operations for an Ethereum or Solana wallet, and the reverse, without a request', async () => {
    const { waas, wallet: tron } = await setup();

    for (const address of [
      '0x9999999999999999999999999999999999999999',
      '4Nd1mYQbqjVU2aR7cJNPyqW9XjHnBYvWQd7ZxYxvT6uP'
    ]) {
      const wallet = await createWalletWithSession(address);
      await expect(sendTrx(wallet, { value: 1n })).rejects.toMatchObject({
        code: 'OMS_VALIDATION_ERROR',
        operation: 'wallet.sendTronTransaction'
      });
      await expect(wallet.signTronMessage({ message: 'hello' })).rejects.toMatchObject({
        code: 'OMS_VALIDATION_ERROR',
        operation: 'wallet.signTronMessage'
      });
    }
    await expect(
      tron.sendTransaction({ network: Networks.polygon, to: tronWalletHex, value: 1n })
    ).rejects.toMatchObject({ code: 'OMS_VALIDATION_ERROR', operation: 'wallet.sendTransaction' });
    await expect(
      tron.signMessage({ network: Networks.polygon, message: 'hello' })
    ).rejects.toMatchObject({ code: 'OMS_VALIDATION_ERROR', operation: 'wallet.signMessage' });
    await expect(tron.signSolanaMessage({ message: 'hello' })).rejects.toMatchObject({
      code: 'OMS_VALIDATION_ERROR',
      operation: 'wallet.signSolanaMessage'
    });
    expect(waas.requests).toHaveLength(0);
  });

  it('creates and activates a Tron wallet through the tron network family', async () => {
    const { waas } = await setup();
    waas.on('CreateWallet', () =>
      jsonResponse({
        wallet: {
          id: 'wallet-tron',
          address: tronWalletAddress,
          networkFamily: 'tron',
          keyOrigin: 'enclave'
        }
      })
    );
    const wallet = await createWalletWithSession('0x9999999999999999999999999999999999999999');

    const { wallet: created } = await wallet.createWallet({ walletType: WalletType.Tron });

    expect(created).toMatchObject({ id: 'wallet-tron', type: 'tron', address: tronWalletAddress });
    expect(wallet.activeWallet).toEqual(created);
    expect(waas.requestsOf('CreateWallet')[0].body).toMatchObject({ networkFamily: 'tron' });
  });
});

describe('WalletClient Tron Execute refused before broadcast', () => {
  async function sendRejectedWith(error: { name: string; code: number }) {
    const { waas, wallet } = await setup();
    waas.on('Execute', () => jsonResponse({ ...error, message: error.name, status: 400 }, 400));
    stubPrepare(waas, 'PrepareTronTransaction');
    return sendTrx(wallet).catch((caught: unknown) => caught);
  }

  it.each([
    { name: 'InvalidRequest', code: 7200 },
    { name: 'InvalidFeeOption', code: 7310 }
  ])('reports an Execute refused with $name ($code) as a request failure', async (error) => {
    const caught = await sendRejectedWith(error);

    expect(caught).toMatchObject({
      name: 'OMSWalletRequestError',
      code: 'OMS_REQUEST_FAILED',
      operation: 'wallet.execute',
      status: 400,
      upstreamError: { service: 'waas', name: error.name, code: String(error.code) }
    });
    expect((caught as { txnId?: string }).txnId).toBeUndefined();
  });

  it('keeps an Execute answered with TransactionExpired unconfirmed', async () => {
    const caught = await sendRejectedWith({ name: 'TransactionExpired', code: 7309 });

    expect(caught).toMatchObject({
      code: 'OMS_TRANSACTION_EXECUTION_UNCONFIRMED',
      txnId: 'txn-1',
      upstreamError: { service: 'waas', name: 'TransactionExpired', code: '7309' }
    });
  });
});
