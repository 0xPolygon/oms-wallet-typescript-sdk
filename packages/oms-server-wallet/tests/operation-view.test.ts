import { describe, expect, it } from 'vitest';

import type { StoredChainOperation, StoredEvmOperation } from '../src/state.js';

import {
  projectEvmOperation,
  projectSolanaOperation,
  projectTronOperation
} from '../src/engine/projection.js';

/** Everything a record holds for the SDK's own use, which no view may show. */
const bookkeeping = {
  indexPos: 3,
  internal: false,
  submitted: true,
  preSubmitExpired: true,
  preClaimRefused: true,
  credentialId: 'credential-1'
};
const common = {
  id: 'operation-1',
  inputHash: 'input-hash',
  createdAt: '2026-01-01T00:00:00.000Z',
  submissionMode: 'review' as const,
  operatorResolved: true,
  reviewId: 'review-1',
  quote: { txnId: 'txn-1', sponsored: false, expiresAt: '2026-01-01T00:05:00.000Z' },
  signature: '0x01',
  verified: true,
  txnHash: '0x02',
  error: 'UPSTREAM' as const
};
const evm = {
  ...common,
  ...bookkeeping,
  kind: 'transfer' as const,
  chainId: 137,
  transfer: { chainId: 137, to: '0x03', asset: 'native', amount: '1' },
  transaction: { to: '0x03', data: '0x', value: '1' }
};
const chain = {
  ...common,
  ...bookkeeping,
  feeIndex: 0,
  fee: { token: { symbol: 'TRX', tokenID: '' }, value: '1', to: '0x04' },
  maxQuotedFee: '5',
  maxBurn: '6',
  transaction: { to: 'T1', value: '1', data: '0x' },
  call: { to: 'T1', method: 'transfer(address,uint256)', args: [{ type: 'uint256', value: '1' }] }
};

const shared = {
  id: 'operation-1',
  inputHash: 'input-hash',
  createdAt: '2026-01-01T00:00:00.000Z',
  submissionMode: 'review',
  operatorResolved: true,
  reviewId: 'review-1',
  quote: common.quote,
  signature: '0x01',
  txnHash: '0x02',
  error: 'UPSTREAM'
};
const evmView = {
  ...shared,
  family: 'evm',
  kind: 'transfer',
  chainId: 137,
  transfer: evm.transfer,
  transaction: evm.transaction
};
const solanaTransfer = { network: 'solana:devnet', to: 'S1', asset: 'native', amount: '1' };
const tronTransfer = { network: 'tron:nile', to: 'T2', asset: 'native', amount: '1' };
const solanaView = {
  ...shared,
  family: 'solana',
  kind: 'transfer',
  network: 'solana:devnet',
  transfer: solanaTransfer
};
const tronView = {
  ...shared,
  family: 'tron',
  kind: 'transfer',
  network: 'tron:nile',
  transfer: tronTransfer,
  transaction: chain.transaction,
  call: chain.call,
  maxQuotedFee: '5',
  maxBurn: '6',
  fee: chain.fee
};

describe('the public view of a stored operation', () => {
  it.each([
    ['signed', { verified: true, provenUnsent: false }],
    ['failed', { provenUnsent: true }]
  ] as const)('holds exactly the public fields of a %s record', (status, expected) => {
    expect(projectEvmOperation({ ...evm, status } as unknown as StoredEvmOperation)).toStrictEqual({
      ...evmView,
      status,
      ...expected
    });
    expect(
      projectSolanaOperation({
        ...chain,
        status,
        family: 'solana',
        kind: 'transfer',
        network: 'solana:devnet',
        transfer: solanaTransfer
      } as unknown as StoredChainOperation)
    ).toStrictEqual({ ...solanaView, status, ...expected });
    expect(
      projectTronOperation({
        ...chain,
        status,
        family: 'tron',
        kind: 'transfer',
        network: 'tron:nile',
        transfer: tronTransfer
      } as unknown as StoredChainOperation)
    ).toStrictEqual({ ...tronView, status, ...expected });
  });

  it('is a copy of the record', () => {
    const op = {
      ...chain,
      status: 'failed',
      family: 'tron',
      kind: 'call'
    } as unknown as StoredChainOperation;
    const view = projectTronOperation(op);
    expect(view.quote).not.toBe(op.quote);
    expect(view.call?.args).not.toBe(op.call?.args);
    expect(view.transaction).not.toBe(op.transaction);
  });
});
