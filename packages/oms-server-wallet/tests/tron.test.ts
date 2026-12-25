import { hashTypedData } from 'viem';
import { describe, expect, it } from 'vitest';

import {
  type TronCallInput,
  type TronTransferInput,
  type TypedDataInput
} from '@polygonlabs/oms-server-wallet-sdk';

import { tronToHex } from '../src/internal/protocol/addresses.js';
import { validateTronTypedData } from '../src/typed-data.js';
import { TRON_ADDRESS, TRON_RECIPIENT, TRON_TXID, sdkHarness } from './helpers.js';

const usdt = 'TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf';
const transfer = {
  network: 'tron:nile' as const,
  to: TRON_RECIPIENT,
  asset: 'native',
  amount: '1500000'
};
const tokenTransfer = { ...transfer, asset: usdt, amount: '2500000' };
const call = {
  network: 'tron:nile' as const,
  to: usdt,
  method: 'approve',
  args: [
    { type: 'address', value: TRON_RECIPIENT },
    { type: 'uint256', value: '2500000' }
  ]
};

describe('Tron transfers, calls and fees', () => {
  it('sends a sponsored TRX transfer in native mode without a fee option', async () => {
    const h = sdkHarness();
    const op = await h.client.tron.sendTransfer({ idempotencyKey: 'trx-send-1', ...transfer });
    expect(h.remote.callsTo('CreateWallet').map((entry) => entry.body.networkFamily)).toEqual([
      'tron'
    ]);
    expect(h.remote.callsTo('PrepareTronTransaction')[0].body).toEqual({
      network: 'tron:nile',
      walletId: 'wallet-trx',
      to: TRON_RECIPIENT,
      value: '1500000',
      mode: 'native'
    });
    expect(h.remote.callsTo('Execute')[0].body).toEqual({ txnId: 'trx-txn-1' });
    expect(op).toMatchObject({
      family: 'tron',
      kind: 'transfer',
      status: 'pending',
      transfer: { network: 'tron:nile', to: TRON_RECIPIENT, asset: 'native', amount: '1500000' }
    });
    expect(op.fee).toBeUndefined();
    h.remote.chainOutcome = 'executed';
    expect(await h.client.tron.refreshOperation('trx-send-1')).toMatchObject({
      status: 'executed',
      txnHash: TRON_TXID
    });
  });

  it('builds a TRC-20 transfer as transfer(address,uint256) on the token contract', async () => {
    const h = sdkHarness();
    const prepared = await h.client.tron.prepareTransfer({
      idempotencyKey: 'trx-token-1',
      ...tokenTransfer,
      amount: (2n ** 255n).toString()
    });
    expect(h.remote.callsTo('PrepareTronContractCall')[0].body).toEqual({
      network: 'tron:nile',
      walletId: 'wallet-trx',
      contract: usdt,
      method: 'transfer',
      args: [
        { type: 'address', value: TRON_RECIPIENT },
        { type: 'uint256', value: (2n ** 255n).toString() }
      ],
      mode: 'native'
    });
    expect(prepared).toMatchObject({
      kind: 'transfer',
      status: 'quoted',
      transfer: { asset: usdt, to: TRON_RECIPIENT, amount: (2n ** 255n).toString() }
    });
    expect(prepared.call).toBeUndefined();
    expect(h.remote.callsTo('PrepareTronTransaction')).toHaveLength(0);
  });

  it('refuses to pay TRX unless the caller sets maxQuotedFee', async () => {
    const h = sdkHarness();
    h.remote.chainSponsored = false;
    await expect(
      h.client.tron.sendTransfer({ idempotencyKey: 'trx-fee-1', ...transfer })
    ).rejects.toMatchObject({
      code: 'SPONSORSHIP_REQUIRED'
    });
    expect(await h.client.tron.getOperation('trx-fee-1')).toMatchObject({
      status: 'failed',
      error: 'SPONSORSHIP_REQUIRED',
      provenUnsent: true
    });
    expect(h.remote.callsTo('Execute')).toHaveLength(0);
  });

  it('pays the quoted TRX fee within maxQuotedFee and selects it on Execute', async () => {
    const h = sdkHarness();
    h.remote.chainSponsored = false;
    const op = await h.client.tron.sendTransfer({
      idempotencyKey: 'trx-fee-2',
      ...transfer,
      maxQuotedFee: '345000'
    });
    expect(op).toMatchObject({ status: 'pending', maxQuotedFee: '345000' });
    expect(op.fee).toMatchObject({ token: { symbol: 'TRX' }, value: '345000' });
    expect(h.remote.callsTo('Execute')[0].body).toEqual({
      txnId: 'trx-txn-1',
      feeOption: { token: 'TRX', index: 0 }
    });
  });

  it('refuses a quoted fee above maxQuotedFee before executing', async () => {
    const h = sdkHarness();
    h.remote.chainSponsored = false;
    h.remote.tronFee = '345001';
    await expect(
      h.client.tron.sendTransfer({
        idempotencyKey: 'trx-fee-3',
        ...transfer,
        maxQuotedFee: '345000'
      })
    ).rejects.toMatchObject({ code: 'FEE_LIMIT_EXCEEDED' });
    expect(h.remote.callsTo('Execute')).toHaveLength(0);
  });

  it('sends maxBurn and executes a quote that fits it', async () => {
    const h = sdkHarness();
    const op = await h.client.tron.sendTransfer({
      idempotencyKey: 'trx-burn-1',
      ...transfer,
      maxBurn: '500000'
    });
    expect(h.remote.callsTo('PrepareTronTransaction')[0].body).toMatchObject({ maxBurn: '500000' });
    expect(op).toMatchObject({ status: 'pending', maxBurn: '500000' });
    await h.client.tron.sendCall({ idempotencyKey: 'trx-burn-2', ...call, maxBurn: '700000' });
    expect(h.remote.callsTo('PrepareTronContractCall')[0].body).toMatchObject({
      maxBurn: '700000'
    });
  });

  it.each([
    // A malformed answer is retryable, so the operation stays resumable.
    ['WaaS omits the applied cap', null, 'INVALID_RESPONSE', { status: 'preparing' }],
    [
      'WaaS reports a cap above it',
      '500001',
      'FEE_LIMIT_EXCEEDED',
      { status: 'failed', error: 'FEE_LIMIT_EXCEEDED' }
    ]
  ])('refuses a maxBurn quote when %s, with nothing sent', async (_, quoted, code, stored) => {
    const h = sdkHarness();
    h.remote.tronQuotedMaxBurn = quoted;
    await expect(
      h.client.tron.sendTransfer({ idempotencyKey: 'trx-burn-3', ...transfer, maxBurn: '500000' })
    ).rejects.toMatchObject({ code });
    expect(await h.client.tron.getOperation('trx-burn-3')).toMatchObject(stored);
    expect(h.remote.callsTo('Execute')).toHaveLength(0);
  });

  it.each(['0', '-1', '1.5', 'abc', 5])(
    'rejects maxBurn %s before any request',
    async (maxBurn) => {
      const h = sdkHarness();
      await expect(
        h.client.tron.sendTransfer({
          idempotencyKey: 'trx-burn-4',
          ...transfer,
          maxBurn: maxBurn as string
        })
      ).rejects.toMatchObject({ code: 'INVALID_FEE' });
      expect(h.remote.calls).toHaveLength(0);
    }
  );

  it('records a fee re-priced above the quote at Execute as failed, with nothing sent', async () => {
    const h = sdkHarness();
    h.remote.chainSponsored = false;
    const prepared = await h.client.tron.prepareTransfer({
      idempotencyKey: 'trx-fee-4',
      ...transfer,
      maxQuotedFee: '400000'
    });
    h.remote.executeRefusal = 7310;
    expect(
      await h.client.tron.execute({ idempotencyKey: 'trx-fee-4', reviewId: prepared.reviewId! })
    ).toMatchObject({
      status: 'failed',
      error: 'FEE_ABOVE_QUOTE',
      provenUnsent: true
    });
    expect(h.remote.chainTxns.get('trx-txn-1')!.status).toBe('quoted');
  });

  it('makes maxQuotedFee part of the request: changing it under the same ID conflicts', async () => {
    const h = sdkHarness();
    await h.client.tron.prepareTransfer({ idempotencyKey: 'trx-fee-6', ...transfer });
    await expect(
      h.client.tron.prepareTransfer({
        idempotencyKey: 'trx-fee-6',
        ...transfer,
        maxQuotedFee: '1'
      })
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
  });

  it.each([
    ['an EVM recipient', { to: '0x2222222222222222222222222222222222222222' }, 'INVALID_ADDRESS'],
    ['the token contract as recipient', { asset: TRON_RECIPIENT }, 'INVALID_ADDRESS'],
    ['a TRX amount from 2^63', { amount: (2n ** 63n).toString() }, 'INVALID_AMOUNT'],
    ['a zero amount', { amount: '0' }, 'INVALID_AMOUNT'],
    [
      'a TRC-20 amount from 2^256',
      { asset: 'TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf', amount: (2n ** 256n).toString() },
      'INVALID_AMOUNT'
    ],
    ['a maxBurn from 2^63', { maxBurn: (2n ** 63n).toString() }, 'INVALID_FEE']
  ])('rejects a transfer with %s before contacting WaaS', async (_, change, code) => {
    const h = sdkHarness();
    await expect(
      h.client.tron.prepareTransfer({
        idempotencyKey: 'trx-bad-1',
        ...transfer,
        ...change
      } as TronTransferInput)
    ).rejects.toMatchObject({ code });
    expect(h.remote.calls).toHaveLength(0);
  });

  it.each([['an unsafe number', { args: [{ type: 'uint256', value: 2 ** 60 }] }, 'INVALID_JSON']])(
    'rejects a call with %s before contacting WaaS',
    async (_, change, code) => {
      const h = sdkHarness();
      await expect(
        h.client.tron.prepareCall({
          idempotencyKey: 'trx-bad-2',
          ...call,
          ...change
        } as TronCallInput)
      ).rejects.toMatchObject({ code });
      expect(h.remote.calls).toHaveLength(0);
    }
  );

  it('refuses transfers to, tokens at and calls on the wallet itself', async () => {
    const h = sdkHarness();
    await expect(
      h.client.tron.prepareTransfer({ idempotencyKey: 'trx-self-1', ...transfer, to: TRON_ADDRESS })
    ).rejects.toMatchObject({ code: 'INVALID_ADDRESS' });
    await expect(
      h.client.tron.prepareTransfer({
        idempotencyKey: 'trx-self-2',
        ...tokenTransfer,
        to: TRON_ADDRESS
      })
    ).rejects.toMatchObject({ code: 'INVALID_ADDRESS' });
    await expect(
      h.client.tron.prepareTransfer({
        idempotencyKey: 'trx-self-3',
        ...tokenTransfer,
        asset: TRON_ADDRESS
      })
    ).rejects.toMatchObject({ code: 'INVALID_ADDRESS' });
    await expect(
      h.client.tron.prepareCall({ idempotencyKey: 'trx-self-4', ...call, to: TRON_ADDRESS })
    ).rejects.toMatchObject({ code: 'INVALID_CALL' });
    await expect(
      h.client.tron.prepareCall({
        idempotencyKey: 'trx-self-5',
        network: 'tron:nile',
        to: TRON_ADDRESS,
        data: '0x'
      })
    ).rejects.toMatchObject({ code: 'INVALID_CALL' });
    expect(h.remote.callsTo('PrepareTronTransaction')).toHaveLength(0);
    expect(h.remote.callsTo('PrepareTronContractCall')).toHaveLength(0);
  });
});

describe('Tron message and typed-data signing', () => {
  const typedData: TypedDataInput = {
    domain: { name: 'Permit', version: '1', chainId: 3448148188 as const, verifyingContract: usdt },
    types: {
      Transfer: [
        { name: 'to', type: 'address' },
        { name: 'cc', type: 'address[]' },
        { name: 'amount', type: 'uint256' },
        { name: 'memo', type: 'Memo' }
      ],
      Memo: [
        { name: 'from', type: 'address' },
        { name: 'text', type: 'string' }
      ]
    },
    primaryType: 'Transfer',
    message: {
      to: TRON_RECIPIENT,
      cc: [TRON_ADDRESS],
      amount: '123456789012345678901234567890',
      memo: { from: TRON_ADDRESS, text: 'hi' }
    }
  };

  it('hashes TIP-712 data as EIP-712 over the hex form of its Tron addresses', () => {
    const { digest, typedData: normalized } = validateTronTypedData(typedData, 3448148188);
    const hex = (address: string) => tronToHex(address);
    expect(digest).toBe(
      hashTypedData({
        domain: { ...typedData.domain, chainId: 3448148188 as const, verifyingContract: hex(usdt) },
        types: typedData.types,
        primaryType: 'Transfer',
        message: {
          to: hex(TRON_RECIPIENT),
          cc: [hex(TRON_ADDRESS)],
          amount: 123456789012345678901234567890n,
          memo: { from: hex(TRON_ADDRESS), text: 'hi' }
        }
      })
    );
    expect(normalized.domain.verifyingContract).toBe(hex(usdt));
    const hexInput = {
      ...typedData,
      domain: { ...typedData.domain, verifyingContract: hex(usdt) }
    };
    expect(validateTronTypedData(hexInput, 3448148188).digest).toBe(digest);
  });

  it.each([['the wrong network', 'tron:mainnet', typedData]])(
    'rejects typed data for %s',
    async (_, network, data) => {
      const h = sdkHarness();
      await expect(
        h.client.tron.signTypedData({
          idempotencyKey: 'trx-712-2',
          network: network as 'tron:nile',
          typedData: data as TypedDataInput
        })
      ).rejects.toMatchObject({ code: 'INVALID_TYPED_DATA' });
      expect(h.remote.calls).toHaveLength(0);
    }
  );
});
