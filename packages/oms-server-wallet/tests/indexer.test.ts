import { describe, expect, it } from 'vitest';

import { testIndexer } from './helpers.js';

const OWNER = '0x1111111111111111111111111111111111111111';
const TOKEN = '0x2222222222222222222222222222222222222222';

const tokenRow = (chainId: number, overrides: Record<string, unknown> = {}) => ({
  chainId,
  accountAddress: OWNER,
  contractType: 'ERC20',
  contractAddress: TOKEN,
  balance: '5',
  ...overrides
});

function answering(body: Record<string, unknown>) {
  return testIndexer(async () => Response.json({ nativeBalances: [], balances: [], ...body }));
}

describe('EVM balances', () => {
  it('reports a failed network with null results and keeps the others', async () => {
    const balances = await answering({
      nativeBalances: [
        { chainId: 137, results: [{ chainId: 137, accountAddress: OWNER, balance: '7' }] },
        { chainId: 8453, errorReason: 'node unreachable', results: null }
      ]
    }).getBalances(OWNER, { chainIds: [137, 8453] });

    expect(balances.items).toMatchObject([{ chainId: 137, asset: 'native', balance: '7' }]);
    expect(balances.errors).toEqual([{ chainId: 8453, message: 'node unreachable' }]);
  });

  it('keeps the rows a failed network still answered with', async () => {
    const balances = await answering({
      nativeBalances: [{ chainId: 137, results: [] }],
      balances: [
        {
          chainId: 137,
          errorReason: 'partial answer',
          results: [
            tokenRow(137),
            { chainId: 0, accountAddress: '', errorReason: 'token unreadable' }
          ]
        }
      ]
    }).getBalances(OWNER, { chainIds: [137] });

    expect(balances.items).toMatchObject([{ chainId: 137, asset: TOKEN, balance: '5' }]);
    expect(balances.errors).toEqual([
      { chainId: 137, message: 'partial answer' },
      { chainId: 137, message: 'token unreadable' }
    ]);
  });

  it('refuses a token row with a malformed contract address as a WalletError', async () => {
    await expect(
      answering({
        balances: [{ chainId: 137, results: [tokenRow(137, { contractAddress: '0x12' })] }]
      }).getBalances(OWNER, { chainIds: [137] })
    ).rejects.toMatchObject({ name: 'WalletError', code: 'INVALID_RESPONSE' });
  });

  it.each([137, {}, '137', 0])('refuses chainIds %j before any request', async (chainIds) => {
    const indexer = testIndexer(async () => {
      throw new Error('a request was made');
    });
    await expect(
      indexer.getBalances(OWNER, { chainIds: chainIds as number[] })
    ).rejects.toMatchObject({ name: 'WalletError', code: 'UNSUPPORTED_CHAIN' });
  });
});
