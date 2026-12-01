import { describe, expect, it } from 'vitest';

import type { TypedDataInput } from '@polygonlabs/oms-server-wallet-sdk';

import { createServerWalletInternal } from '../src/wallet.js';
import { FakeWaas, TEST_API_KEYS, sdkHarness } from './helpers.js';

const usdt = 'TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf';
const tronTypedData: TypedDataInput = {
  domain: { name: 'Permit', version: '1', chainId: 3448148188 as const, verifyingContract: usdt },
  types: { Note: [{ name: 'text', type: 'string' }] },
  primaryType: 'Note',
  message: { text: 'ephemeral' }
};
const evmTypedData = (verifyingContract: string): TypedDataInput => ({
  domain: { name: 'Acceptance', version: '1', chainId: 137 as const, verifyingContract },
  types: { Check: [{ name: 'note', type: 'string' }] },
  primaryType: 'Check',
  message: { note: 'ephemeral' }
});

const ephemeral = (remote: FakeWaas, oidc: { sessionLifetimeSeconds?: number } = {}) =>
  createServerWalletInternal(
    {
      ...TEST_API_KEYS,
      oidc: {
        subject: 'customer-1',
        issuer: 'https://issuer.example',
        audience: 'oms-server-wallet',
        getIdToken: async () => ({
          token: `fixture-${crypto.randomUUID()}`,
          expiresAt: Math.floor(Date.now() / 1000) + 300
        }),
        ...oidc
      },
      storage: 'memory',
      signing: { authorizeTypedData: () => true }
    },
    { transport: remote }
  );

/** A FakeWaas whose identity already holds EVM, Solana and Tron wallets, created durably. */
async function provisioned() {
  const h = sdkHarness();
  await h.client.createOrRestore({ families: ['evm', 'solana', 'tron'] });
  return h.remote;
}
const calls = (remote: FakeWaas, method: string) =>
  remote.calls.filter((call) => call.method === method);

describe('createServerWallet({ storage: "memory" })', () => {
  it('restores existing wallets and signs on every family with WaaS verification', async () => {
    const remote = await provisioned();
    const before = calls(remote, 'CreateWallet').length;
    const listsBefore = calls(remote, 'ListWallets').length;
    const wallet = ephemeral(remote);
    const snapshot = await wallet.restore();
    expect(Object.keys(snapshot.wallets).sort()).toEqual(['evm', 'solana', 'tron']);
    expect(calls(remote, 'ListWallets')).toHaveLength(listsBefore);
    expect(calls(remote, 'CompleteAuth').at(-1)?.body.lifetime).toBe(3600);

    await expect(
      wallet.evm.signMessage({
        idempotencyKey: `eph-${crypto.randomUUID()}`,
        chainId: 80002 as const,
        message: 'hi'
      })
    ).resolves.toMatchObject({
      status: 'signed',
      signature: '0x1234',
      verified: true
    });
    await expect(
      wallet.evm.signTypedData({
        idempotencyKey: `eph-${crypto.randomUUID()}`,
        chainId: 137 as const,
        typedData: evmTypedData('0x000000000000000000000000000000000000dEaD')
      })
    ).resolves.toMatchObject({ verified: true });
    await expect(
      wallet.solana.signMessage({ idempotencyKey: `eph-${crypto.randomUUID()}`, message: 'hi' })
    ).resolves.toMatchObject({
      verified: true
    });
    await expect(
      wallet.tron.signMessage({ idempotencyKey: `eph-${crypto.randomUUID()}`, message: 'hi' })
    ).resolves.toMatchObject({
      verified: true
    });
    await expect(
      wallet.tron.signTypedData({
        idempotencyKey: `eph-${crypto.randomUUID()}`,
        network: 'tron:nile',
        typedData: tronTypedData
      })
    ).resolves.toMatchObject({ verified: true });
    expect(calls(remote, 'CreateWallet')).toHaveLength(before);
  });

  it('close revokes the credential, blocks every later or queued call, and can be retried', async () => {
    const remote = await provisioned();
    const wallet = ephemeral(remote);
    const { credentialId } = await wallet.restore();

    remote.failRevoke = true;
    const queued = wallet.inspect();
    await expect(wallet.close()).rejects.toThrow('Unavailable');
    await expect(queued).rejects.toMatchObject({ code: 'WALLET_CLOSED' });
    expect(remote.revoked.has(credentialId!)).toBe(false);

    remote.failRevoke = false;
    await wallet.close();
    expect(remote.revoked.has(credentialId!)).toBe(true);
    const revokes = calls(remote, 'RevokeCredential').length;
    await wallet.close();
    expect(calls(remote, 'RevokeCredential')).toHaveLength(revokes);

    for (const call of [
      () => wallet.inspect(),
      () => wallet.restore(),
      () => wallet.rotateCredential(),
      () =>
        wallet.evm.signMessage({
          idempotencyKey: `eph-${crypto.randomUUID()}`,
          chainId: 137 as const,
          message: 'hi'
        }),
      () => wallet.indexer.getEvmBalances()
    ])
      await expect(call()).rejects.toMatchObject({ code: 'WALLET_CLOSED' });
  });

  it('revokes a credential whose sign-in failed part way', async () => {
    const remote = await provisioned();
    const request = remote.request.bind(remote);
    let failUseWallet = true;
    remote.request = async (method, body, credential) => {
      if (method === 'UseWallet' && failUseWallet) throw new Error('UseWallet unavailable');
      return request(method, body, credential);
    };
    const wallet = ephemeral(remote);
    // With families, wallets are bound inside sign-in, before the credential gets its expiresAt.
    await expect(wallet.restore({ families: ['evm'] })).rejects.toThrow('UseWallet unavailable');
    const { credentialId, expiresAt } = await wallet.inspect();
    expect(credentialId).toBeDefined();
    expect(expiresAt).toBeUndefined();
    failUseWallet = false;
    await wallet.close();
    expect(remote.revoked.has(credentialId!)).toBe(true);
  });

  it('rotates to a new credential for the restored wallets', async () => {
    const remote = await provisioned();
    const wallet = ephemeral(remote);
    const first = await wallet.restore({ families: ['evm', 'tron'] });
    const rotated = await wallet.rotateCredential();
    expect(rotated.credentialId).not.toBe(first.credentialId);
    expect(remote.revoked.has(first.credentialId!)).toBe(true);
    expect(rotated.wallets.tron?.address).toBe(first.wallets.tron?.address);
  });
});

describe('transactions on in-memory handles', () => {
  const immediate = (remote: FakeWaas) =>
    createServerWalletInternal(
      {
        ...TEST_API_KEYS,
        oidc: {
          subject: 'customer-1',
          issuer: 'https://issuer.example',
          audience: 'oms-server-wallet',
          getIdToken: async () => ({
            token: `fixture-${crypto.randomUUID()}`,
            expiresAt: Math.floor(Date.now() / 1000) + 300
          })
        },
        storage: 'memory',
        approval: 'allow-immediate'
      },
      { transport: remote }
    );
  const transfer = {
    chainId: 137 as const,
    to: '0x2222222222222222222222222222222222222222',
    asset: 'native',
    amount: '1000'
  };

  it('prepares, executes and waits like a durable wallet', async () => {
    const remote = await provisioned();
    const wallet = immediate(remote);
    await wallet.restore({ families: ['evm'] });
    const prepared = await wallet.evm.prepareTransfer({ idempotencyKey: 'eph-pay-1', ...transfer });
    expect(prepared.status).toBe('quoted');
    if (prepared.status !== 'quoted') throw new Error('not quoted');
    // A retry on the same handle returns the same operation instead of preparing again.
    expect(
      (await wallet.evm.prepareTransfer({ idempotencyKey: 'eph-pay-1', ...transfer })).reviewId
    ).toBe(prepared.reviewId);
    await wallet.evm.execute({ idempotencyKey: 'eph-pay-1', reviewId: prepared.reviewId });
    remote.txnStatus = 'executed';
    expect(
      (await wallet.evm.waitForOperation('eph-pay-1', { timeoutMs: 2000, pollIntervalMs: 10 }))
        .outcome
    ).toBe('executed');
    expect(calls(remote, 'CreateWallet')).toHaveLength(3); // only the durable provisioning
  });
});
