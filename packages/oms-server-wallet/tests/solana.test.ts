import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  UpstreamError,
  type SolanaTransfer,
  type SolanaTransferInput
} from '@polygonlabs/oms-server-wallet-sdk';

import {
  SOLANA_ADDRESS,
  SOLANA_RECIPIENT,
  SOLANA_SIGNATURE,
  TRON_ADDRESS,
  sdkHarness,
  testIndexer
} from './helpers.js';

const usdcDevnet = '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU';
const transfer: SolanaTransfer = {
  network: 'solana:devnet',
  to: SOLANA_RECIPIENT,
  asset: 'native',
  amount: '1000000'
};
const calls = (h: ReturnType<typeof sdkHarness>, method: string) =>
  h.remote.calls.filter((call) => call.method === method);
afterEach(() => vi.useRealTimers());

describe('Solana transfers', () => {
  it('quotes a sponsored SOL transfer through the fee payer and sends it once', async () => {
    const h = sdkHarness();
    const op = await h.client.solana.sendTransfer({ idempotencyKey: 'sol-send-1', ...transfer });
    expect(calls(h, 'CreateWallet').map((call) => call.body.networkFamily)).toEqual(['solana']);
    expect(calls(h, 'PrepareSolanaTransfer')[0].body).toEqual({
      network: 'solana:devnet',
      walletId: 'wallet-sol',
      asset: 'SOL',
      recipient: { address: SOLANA_RECIPIENT },
      amount: '1000000',
      mode: 'relayer'
    });
    expect(calls(h, 'Execute')[0].body).toEqual({ txnId: 'sol-txn-1' });
    expect(op).toMatchObject({
      family: 'solana',
      kind: 'transfer',
      network: 'solana:devnet',
      status: 'pending',
      transfer
    });
    h.remote.chainOutcome = 'executed';
    expect(await h.client.solana.refreshOperation('sol-send-1')).toMatchObject({
      status: 'executed',
      txnHash: SOLANA_SIGNATURE
    });
    expect(
      await h.client.solana.sendTransfer({ idempotencyKey: 'sol-send-1', ...transfer })
    ).toMatchObject({
      status: 'executed'
    });
    expect(calls(h, 'Execute')).toHaveLength(1);
  });

  it.each([
    ['an EVM recipient', { to: '0x2222222222222222222222222222222222222222' }, 'INVALID_ADDRESS'],
    ['an amount above u64', { amount: (2n ** 64n).toString() }, 'INVALID_AMOUNT']
  ])('rejects %s before contacting WaaS', async (_, change, code) => {
    const h = sdkHarness();
    await expect(
      h.client.solana.prepareTransfer({
        idempotencyKey: 'sol-bad-1',
        ...transfer,
        ...change
      } as SolanaTransferInput)
    ).rejects.toMatchObject({ code });
    expect(h.remote.calls).toHaveLength(0);
  });

  it('keeps IDs unique across families and inputs', async () => {
    const h = sdkHarness();
    const prepared = await h.client.solana.prepareTransfer({
      idempotencyKey: 'shared-id-1',
      ...transfer
    });
    await expect(
      h.client.solana.prepareTransfer({ idempotencyKey: 'shared-id-1', ...transfer, amount: '2' })
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
    await expect(
      h.client.evm.signMessage({
        idempotencyKey: 'shared-id-1',
        chainId: 137 as const,
        message: 'hello'
      })
    ).rejects.toMatchObject({
      code: 'IDEMPOTENCY_CONFLICT'
    });
    expect((await h.client.evm.listOperations()).items).toEqual([]);
    expect(await h.client.evm.getOperation('shared-id-1')).toBeNull();
    await expect(
      h.client.evm.execute({ idempotencyKey: 'shared-id-1', reviewId: prepared.reviewId! })
    ).rejects.toMatchObject({
      code: 'NOT_FOUND'
    });
    expect((await h.client.solana.listOperations()).items.map((op) => op.id)).toEqual([
      'shared-id-1'
    ]);
  });
});

describe('Solana quote expiry', () => {
  it('follows the claimed transaction when an Execute refusal comes after the claim', async () => {
    const h = sdkHarness();
    const prepared = await h.client.solana.prepareTransfer({
      idempotencyKey: 'sol-claimed-1',
      ...transfer
    });
    const txn = () => h.remote.chainTxns.get('sol-txn-1')!;
    const request = h.remote.request.bind(h.remote);
    h.remote.request = async (method, body, credential) => {
      if (method === 'Execute') {
        txn().status = 'pending';
        h.remote.calls.push({ method, body });
        throw new UpstreamError(7311, method);
      }
      return request(method, body, credential);
    };
    expect(
      await h.client.solana.execute({
        idempotencyKey: 'sol-claimed-1',
        reviewId: prepared.reviewId!
      })
    ).toMatchObject({
      status: 'pending',
      txnHash: SOLANA_SIGNATURE
    });
  });
});

describe('Solana message signing', () => {
  it('signs an off-chain message and verifies it against the Solana wallet', async () => {
    const h = sdkHarness();
    const op = await h.client.solana.signMessage({
      idempotencyKey: 'sol-sign-1',
      message: 'hello solana'
    });
    expect(op).toMatchObject({ status: 'signed', verified: true, signature: SOLANA_SIGNATURE });
    expect(calls(h, 'SignMessage')[0].body).toEqual({
      network: '',
      walletId: 'wallet-sol',
      message: 'hello solana'
    });
    expect(calls(h, 'IsValidMessageSignature')[0].body).toEqual({
      networkFamily: 'solana',
      walletAddress: SOLANA_ADDRESS,
      message: 'hello solana',
      signature: SOLANA_SIGNATURE
    });
    expect(
      await h.client.solana.signMessage({ idempotencyKey: 'sol-sign-1', message: 'hello solana' })
    ).toEqual(op);
    expect(calls(h, 'SignMessage')).toHaveLength(1);
  });

  it('records a signature that does not verify as failed', async () => {
    const h = sdkHarness();
    h.remote.signaturesValid = false;
    await expect(
      h.client.solana.signMessage({ idempotencyKey: 'sol-sign-2', message: 'hello' })
    ).rejects.toMatchObject({
      code: 'SIGNATURE_INVALID'
    });
    expect((await h.client.solana.listOperations()).items[0]).toMatchObject({
      status: 'failed',
      error: 'SIGNATURE_INVALID'
    });
  });
});
