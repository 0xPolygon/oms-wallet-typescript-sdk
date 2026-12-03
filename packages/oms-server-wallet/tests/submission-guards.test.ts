import { describe, expect, it, vi } from 'vitest';

import { SOLANA_RECIPIENT, TRON_RECIPIENT, sdkHarness } from './helpers.js';

const executes = (h: ReturnType<typeof sdkHarness>) =>
  h.remote.calls.filter((call) => call.method === 'Execute');
const evmTransfer = {
  chainId: 137 as const,
  to: '0x2222222222222222222222222222222222222222',
  asset: 'native' as const,
  amount: '1'
};
const solanaTransfer = {
  network: 'solana:devnet' as const,
  to: SOLANA_RECIPIENT,
  asset: 'native' as const,
  amount: '1'
};
const tronTransfer = {
  network: 'tron:nile' as const,
  to: TRON_RECIPIENT,
  asset: 'native' as const,
  amount: '1'
};

/** A wallet whose `disable()` saved `disabled` but could not revoke the credential. */
async function disabledWithLiveCredential(h: ReturnType<typeof sdkHarness>) {
  h.remote.failRevoke = true;
  await expect(h.client.disable()).rejects.toThrow();
  h.remote.failRevoke = false;
  expect((await h.client.inspect()).disabled).toBe(true);
}

describe('a quoted transaction is only sent when it can be', () => {
  it('refuses execute on a disabled wallet whose credential is still valid, for every family', async () => {
    const h = sdkHarness();
    await h.client.createOrRestore({ families: ['evm', 'solana', 'tron'] });
    const evm = await h.client.evm.prepareTransfer({
      idempotencyKey: 'disabled-evm',
      ...evmTransfer
    });
    const sol = await h.client.solana.prepareTransfer({
      idempotencyKey: 'disabled-sol',
      ...solanaTransfer
    });
    const trx = await h.client.tron.prepareTransfer({
      idempotencyKey: 'disabled-trx',
      ...tronTransfer
    });
    await disabledWithLiveCredential(h);

    await expect(
      h.client.evm.execute({ idempotencyKey: 'disabled-evm', reviewId: evm.reviewId! })
    ).rejects.toMatchObject({ code: 'WALLET_DISABLED' });
    await expect(
      h.client.solana.execute({ idempotencyKey: 'disabled-sol', reviewId: sol.reviewId! })
    ).rejects.toMatchObject({ code: 'WALLET_DISABLED' });
    await expect(
      h.client.tron.execute({ idempotencyKey: 'disabled-trx', reviewId: trx.reviewId! })
    ).rejects.toMatchObject({ code: 'WALLET_DISABLED' });
    expect(executes(h)).toHaveLength(0);
    // Nothing is recorded against the operations: enabling the wallet is the way back.
    expect(await h.client.evm.getOperation('disabled-evm')).toMatchObject({ status: 'quoted' });
    expect(await h.client.solana.getOperation('disabled-sol')).toMatchObject({ status: 'quoted' });
  });

  it('refuses an EVM transfer to the sending wallet or of the wallet as a token', async () => {
    const h = sdkHarness();
    const wallet = (await h.client.createOrRestore()).wallets.evm!.address;
    for (const transfer of [
      { ...evmTransfer, to: wallet },
      { ...evmTransfer, asset: wallet }
    ])
      await expect(
        h.client.evm.prepareTransfer({ idempotencyKey: `self-${crypto.randomUUID()}`, ...transfer })
      ).rejects.toMatchObject({ code: 'INVALID_ADDRESS' });
    expect(h.remote.calls.some((call) => call.method === 'PrepareEthereumTransaction')).toBe(false);
  });
});
