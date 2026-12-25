import { describe, expect, it } from 'vitest';

import { UpstreamError, WalletError } from '@polygonlabs/oms-server-wallet-sdk';

import { swapView } from '../src/trails/view.js';
import {
  destinationToken,
  owner,
  recoveryCall,
  recoveryFixture,
  token
} from './fixtures/trails.js';
import { swapHarness } from './swap-harness.js';

const RECIPIENT = '0x2222222222222222222222222222222222222222';

const executes = (h: Awaited<ReturnType<typeof swapHarness>>) => h.waas.remote.callsTo('Execute');

async function funded(h: Awaited<ReturnType<typeof swapHarness>>) {
  await h.confirm();
  await h.tick(4);
  h.waas.remote.txnStatus = 'executed';
  await h.tick();
  expect((await h.record()).fundingConfirmed).toBe(true);
}

describe('durable swap execution', () => {
  it.each([false, true])(
    'activates before exactly one sponsored deposit (native=%s), then verifies settlement',
    async (native) => {
      const h = await swapHarness(native);
      await h.confirm();
      await h.tick();
      expect(executes(h)).toHaveLength(0);
      await h.tick();
      expect(h.calls.filter((c) => c === 'activate')).toHaveLength(1);
      expect(executes(h)).toHaveLength(0);
      await h.tick(2);
      expect(executes(h)).toHaveLength(1);
      h.restart();
      await h.tick();
      expect(executes(h)).toHaveLength(1);
      h.waas.remote.txnStatus = 'executed';
      await h.tick();
      expect((await h.record()).phase).toBe('settling');
      h.receipt.status = 'SUCCEEDED';
      h.receipt.summary.destinationToAddress = owner;
      h.receipt.summary.destinationTokenAddress = destinationToken;
      h.receipt.summary.destinationTokenAmount = '9900000';
      await h.tick();
      expect((await h.record()).phase).toBe('succeeded');
      expect((await h.swaps.get('swap-test-0001')).outcomeEvidence).toBe('provider-reported');
      expect(executes(h)).toHaveLength(1);
      expect(h.calls).not.toContain('commit');
    }
  );

  it('keeps retry IDs stable and rejects changed confirmation/input', async () => {
    const h = await swapHarness();
    const quote = await h.quote();
    expect(await h.quote()).toEqual(quote);
    expect(h.calls.filter((c) => c === 'quote')).toHaveLength(1);
    await expect(
      h.swaps.quote({ idempotencyKey: quote.id, ...h.fixture.input, amount: '99' })
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
    await expect(h.swaps.confirm({ swapId: quote.id, reviewId: 'stale' })).rejects.toMatchObject({
      code: 'STALE_QUOTE'
    });
    await Promise.all([
      h.swaps.confirm({ swapId: quote.id, reviewId: quote.quote.reviewId }),
      h.swaps.confirm({ swapId: quote.id, reviewId: quote.quote.reviewId })
    ]);
    await h.tick(4);
    expect(executes(h)).toHaveLength(1);
  });

  it('refuses a tick limit that is not an integer from 1 to 10', async () => {
    const h = await swapHarness();
    for (const limit of [Number.NaN, 2.5, -1, 0, 11]) {
      await expect(h.swaps.tick({ limit })).rejects.toMatchObject({ code: 'INVALID_PAGE' });
    }
  });

  it('reconciles a lost activation response before funding', async () => {
    const h = await swapHarness();
    h.flags.loseActivation = true;
    await h.confirm();
    await h.tick(2);
    h.restart();
    h.advance(20_000);
    await h.tick(2);
    expect(h.calls.filter((c) => c === 'activate')).toHaveLength(1);
    expect(executes(h)).toHaveLength(1);
  });

  it('never expires a stale parent snapshot after a submission crash', async () => {
    const h = await swapHarness();
    await h.confirm();
    await h.tick(3);
    h.store.fail = (r) => r.funding?.status === 'pending' || r.funding?.status === 'unknown';
    await expect(h.tick()).rejects.toThrow();
    expect(executes(h)).toHaveLength(1);
    h.store.fail = undefined;
    h.advance(1_000_000);
    h.restart();
    await h.tick();
    expect((await h.record()).action).toBe('fund');
    expect(executes(h)).toHaveLength(1);
    h.waas.remote.txnStatus = 'executed';
    await h.tick();
    expect((await h.record()).fundingConfirmed).toBe(true);
  });

  it('checks fresh funds, sponsorship and approvals before any funding', async () => {
    const h = await swapHarness();
    const q = await h.quote();
    h.flags.balance = '0';
    await expect(
      h.swaps.confirm({ swapId: q.id, reviewId: q.quote.reviewId })
    ).rejects.toMatchObject({
      code: 'INSUFFICIENT_BALANCE'
    });
    h.flags.balance = '10000000';
    await h.confirm();
    h.waas.remote.sponsored = false;
    await h.tick();
    expect((await h.record()).phase).toBe('failed');
    expect(executes(h)).toHaveLength(0);
    expect(h.calls).not.toContain('activate');
  });

  it('does not fund an expired quote or a mismatched/not-yet-visible deposit leg', async () => {
    const h = await swapHarness();
    await h.confirm();
    await h.tick(2);
    h.flags.missingReceipt = true;
    await h.tick();
    expect(executes(h)).toHaveLength(0);
    h.flags.missingReceipt = false;
    h.receipt.depositTransaction!.toAddress = owner;
    await h.tick();
    expect(executes(h)).toHaveLength(0);
    h.advance(1_000_000);
    await h.tick();
    expect((await h.record()).phase).toBe('expired');
  });

  it('requires a successful chain receipt and the managed destination/minimum output', async () => {
    const h = await swapHarness();
    await funded(h);
    h.receipt.status = 'SUCCEEDED';
    h.receipt.summary.destinationToAddress = owner;
    h.receipt.summary.destinationTokenAddress = destinationToken;
    h.receipt.summary.destinationTokenAmount = '1';
    await h.tick();
    expect((await h.record()).phase).toBe('attention');
  });

  it('repairs only a confirmed delayed deposit and does not send another transfer', async () => {
    const h = await swapHarness();
    await funded(h);
    h.intent.status = 'INVALID';
    h.receipt.status = 'INVALID';
    h.receipt.depositTransaction!.status = 'FAILED';
    await h.tick();
    expect(h.calls.filter((c) => c === 'repair')).toHaveLength(1);
    expect(executes(h)).toHaveLength(1);
    await h.tick(8);
    expect(h.calls.filter((c) => c === 'repair')).toHaveLength(1);
  });

  it('keeps polling automatic refunds and binds work to the original environment', async () => {
    const h = await swapHarness();
    await funded(h);
    h.restart(true, 'changed-project');
    await h.tick();
    expect((await h.record()).error).toBe('SWAP_ENVIRONMENT_CHANGED');
    h.restart();
    h.advance(20_000);
    h.receipt.status = 'REFUNDED';
    h.receipt.refundTransaction = {
      ...h.receipt.depositTransaction!,
      type: 'REFUND',
      status: 'SUCCEEDED',
      toAddress: owner
    };
    await h.tick();
    expect((await h.record()).phase).toBe('refunded');
    expect((await h.swaps.get('swap-test-0001')).outcomeEvidence).toBe('provider-reported');
  });

  it('backs off across provider outages without treating a hash as success', async () => {
    const h = await swapHarness();
    await h.confirm();
    await h.tick(4);
    h.waas.remote.txnStatus = 'executed';
    h.flags.chainFailure = true;
    await h.tick();
    expect((await h.record()).fundingConfirmed).toBe(false);
    expect((await h.record()).attempts).toBe(1);
    h.restart();
    h.advance(20_000);
    h.flags.chainFailure = false;
    await h.tick();
    expect((await h.record()).phase).toBe('settling');
  });
});

describe('reviewed recovery', () => {
  async function ready() {
    const h = await swapHarness();
    await funded(h);
    h.intent.status = 'FAILED';
    h.receipt.status = 'FAILED';
    h.flags.intentBalance = '1000';
    return h;
  }

  it('requires a separate review, signs only validated payloads and verifies returned balances', async () => {
    const h = await ready();
    const view = await h.swaps.prepareRecovery({
      swapId: 'swap-test-0001',
      idempotencyKey: 'recovery-0001',
      source: 'origin'
    });
    expect(view.recoveries[0].assets).toEqual([
      { asset: token, amount: '1000', symbol: token, decimals: 6 }
    ]);
    expect(h.calls).not.toContain('buildRecovery');
    await h.swaps.confirmRecovery({
      swapId: view.id,
      recoveryId: 'recovery-0001',
      reviewId: view.recoveries[0].reviewId
    });
    await h.tick(3);
    expect(executes(h)).toHaveLength(2);
    h.restart();
    h.waas.remote.txnStatus = 'executed';
    h.flags.intentBalance = '0';
    h.flags.recovered = true;
    await h.tick();
    expect((await h.record()).recoveries[0].status).toBe('recovered');
    expect((await h.record()).phase).toBe('refunded');
    expect(swapView(await h.record()).outcomeEvidence).toBe('chain-verified');
    const publicView = JSON.stringify(swapView(await h.record()));
    expect(publicView).not.toContain('signature');
    expect(publicView).not.toContain('typedData');
    expect(publicView).not.toContain('payloadHash');
  });

  it('discloses owner deployment, waits for code and prevents duplicate deployment after restart', async () => {
    const h = await ready();
    h.flags.deployed = false;
    const v = await h.swaps.prepareRecovery({
      swapId: 'swap-test-0001',
      idempotencyKey: 'recovery-0001',
      source: 'origin'
    });
    expect(v.recoveries[0].requiresOwnerDeployment).toBe(true);
    await h.swaps.confirmRecovery({
      swapId: v.id,
      recoveryId: 'recovery-0001',
      reviewId: v.recoveries[0].reviewId
    });
    await h.tick();
    expect(executes(h)).toHaveLength(2);
    h.restart();
    await h.tick();
    expect(executes(h)).toHaveLength(2);
    expect(h.waas.remote.callsTo('SignTypedData')).toHaveLength(0);
    h.flags.deployed = true;
    h.waas.remote.txnStatus = 'executed';
    await h.tick(2);
    expect(h.waas.remote.callsTo('SignTypedData')).toHaveLength(1);
  });

  it('retires a refused owner deployment once, even when the retry fails before preparing', async () => {
    const h = await ready();
    h.flags.deployed = false;
    const v = await h.swaps.prepareRecovery({
      swapId: 'swap-test-0001',
      idempotencyKey: 'recovery-0001',
      source: 'origin'
    });
    await h.swaps.confirmRecovery({
      swapId: v.id,
      recoveryId: 'recovery-0001',
      reviewId: v.recoveries[0].reviewId
    });
    await h.tick();
    const { deploymentId } = (await h.record()).recoveries[0];
    const op = JSON.parse((await h.waas.store.read(`operation:${deploymentId}`))!);
    await h.waas.store.write(
      `operation:${deploymentId}`,
      JSON.stringify({
        ...op,
        status: 'failed',
        error: 'CREDENTIAL_CHANGED',
        preClaimRefused: true
      })
    );
    h.flags.chainFailure = true;
    for (let i = 0; i < 4; i++) {
      h.advance(10_000);
      await h.tick().catch(() => undefined);
    }
    const record = await h.record();
    expect(record.recoveries[0].deploymentId).toBe(`${deploymentId}_r1`);
    expect(record.retired).toHaveLength(1);
  });

  it('rejects a changed recipient, side, balance, expiry or transaction target', async () => {
    const h = await ready();
    h.recovery = recoveryFixture([recoveryCall({ to: owner })]) as typeof h.recovery;
    await expect(
      h.swaps.prepareRecovery({
        swapId: 'swap-test-0001',
        idempotencyKey: 'recovery-bad1',
        source: 'origin'
      })
    ).rejects.toMatchObject({ code: 'INVALID_RECOVERY' });
    h.recovery = recoveryFixture() as typeof h.recovery;
    const v = await h.swaps.prepareRecovery({
      swapId: 'swap-test-0001',
      idempotencyKey: 'recovery-0001',
      source: 'origin'
    });
    h.flags.intentBalance = '999';
    await expect(
      h.swaps.confirmRecovery({
        swapId: v.id,
        recoveryId: 'recovery-0001',
        reviewId: v.recoveries[0].reviewId
      })
    ).rejects.toMatchObject({ code: 'RECOVERY_CHANGED' });
    h.flags.intentBalance = '1000';
    await h.swaps.confirmRecovery({
      swapId: v.id,
      recoveryId: 'recovery-0001',
      reviewId: v.recoveries[0].reviewId
    });
    h.flags.badBuild = true;
    await h.tick(2);
    expect((await h.record()).recoveries[0].status).toBe('failed');
    expect(executes(h)).toHaveLength(1);
  });

  it.each([false, true])(
    'releases a reverted recovery debit for a fresh review without resubmission (deployment=%s)',
    async (deployment) => {
      const h = await ready();
      h.flags.deployed = !deployment;
      const view = await h.swaps.prepareRecovery({
        swapId: 'swap-test-0001',
        idempotencyKey: 'recovery-revert',
        source: 'origin'
      });
      await h.swaps.confirmRecovery({
        swapId: view.id,
        recoveryId: 'recovery-revert',
        reviewId: view.recoveries[0].reviewId
      });
      await h.tick(deployment ? 1 : 3);
      expect(executes(h)).toHaveLength(2);
      h.flags.chainReverted = true;
      h.waas.remote.txnStatus = 'executed';
      h.restart();
      await h.tick();
      const record = await h.record();
      expect(record.recoveries[0].status).toBe('failed');
      expect(record.activeRecoveryId).toBeUndefined();
      expect(record.phase).toBe('attention');
      expect(executes(h)).toHaveLength(2);
      expect(
        (
          await h.swaps.prepareRecovery({
            swapId: view.id,
            idempotencyKey: 'recovery-fresh',
            source: 'origin'
          })
        ).recoveries
      ).toHaveLength(2);
    }
  );

  it('blocks recovery during normal progress, uncertain funding or another active recovery', async () => {
    const h = await swapHarness();
    await funded(h);
    await expect(
      h.swaps.prepareRecovery({
        swapId: 'swap-test-0001',
        idempotencyKey: 'recovery-0001',
        source: 'origin'
      })
    ).rejects.toMatchObject({ code: 'RECOVERY_NOT_READY' });
    h.intent.status = 'FAILED';
    h.flags.intentBalance = '1000';
    const v = await h.swaps.prepareRecovery({
      swapId: 'swap-test-0001',
      idempotencyKey: 'recovery-0001',
      source: 'origin'
    });
    await h.swaps.confirmRecovery({
      swapId: v.id,
      recoveryId: 'recovery-0001',
      reviewId: v.recoveries[0].reviewId
    });
    await expect(
      h.swaps.prepareRecovery({
        swapId: v.id,
        idempotencyKey: 'recovery-0002',
        source: 'origin'
      })
    ).rejects.toMatchObject({
      code: 'RECOVERY_PENDING'
    });
  });

  it('allows recovery when new swaps are paused, but never signs for disabled wallets', async () => {
    const h = await ready();
    h.restart(false);
    const v = await h.swaps.prepareRecovery({
      swapId: 'swap-test-0001',
      idempotencyKey: 'recovery-0001',
      source: 'origin'
    });
    await h.swaps.confirmRecovery({
      swapId: v.id,
      recoveryId: 'recovery-0001',
      reviewId: v.recoveries[0].reviewId
    });
    await h.wallet.disable();
    await h.tick();
    expect(h.waas.remote.callsTo('SignTypedData')).toHaveLength(0);
  });
});

it('keeps actual partial recovery amounts and permits a fresh review for residual funds', async () => {
  const h = await swapHarness();
  await funded(h);
  h.intent.status = 'FAILED';
  h.receipt.status = 'FAILED';
  h.flags.intentBalance = '1000';
  const view = await h.swaps.prepareRecovery({
    swapId: 'swap-test-0001',
    idempotencyKey: 'recovery-partial',
    source: 'origin'
  });
  await h.swaps.confirmRecovery({
    swapId: view.id,
    recoveryId: 'recovery-partial',
    reviewId: view.recoveries[0].reviewId
  });
  await h.tick(3);
  h.waas.remote.txnStatus = 'executed';
  h.flags.recovered = true;
  h.flags.recoveredAmount = '900';
  h.flags.intentBalance = '0';
  await h.tick();
  const result = await h.swaps.get(view.id);
  expect(result.recoveries[0]).toMatchObject({
    status: 'partial',
    received: [{ asset: token, amount: '900' }]
  });
  expect(result.phase).toBe('attention');
  expect(result.canRecover).toBe(true);
});

it.each([
  [
    'an RPC with the state of its block',
    // 1000 before the recovery's block, 0 in it, and refilled with 1000 afterwards.
    async (block?: string) => (block === '99' ? '1000' : block === '100' ? '0' : '1000')
  ],
  [
    'an RPC without that state',
    async (block?: string) => {
      if (block) throw new WalletError('CHAIN_READ_FAILED', 'State is pruned.', 502);
      return '0';
    }
  ]
])('verifies a native recovery with %s', async (_, intentBalance) => {
  const h = await swapHarness(true);
  await funded(h);
  h.intent.status = 'FAILED';
  h.receipt.status = 'FAILED';
  h.flags.intentBalance = '1000';
  h.recovery = {
    ...recoveryFixture([recoveryCall({ to: owner, value: '1000', data: '0x' })]),
    recoveryTokens: [
      {
        contractAddress: `0x${'00'.repeat(20)}`,
        balance: '1000',
        chainId: 137 as const,
        decimals: 18,
        symbol: 'POL'
      }
    ]
  } as typeof h.recovery;
  const view = await h.swaps.prepareRecovery({
    swapId: 'swap-test-0001',
    idempotencyKey: 'recovery-native',
    source: 'origin'
  });
  await h.swaps.confirmRecovery({
    swapId: view.id,
    recoveryId: 'recovery-native',
    reviewId: view.recoveries[0].reviewId
  });
  await h.tick(3);
  h.waas.remote.txnStatus = 'executed';
  h.flags.recovered = true;
  h.chains.balance = (_chain, address, _asset, block) =>
    address.toLowerCase() === owner ? Promise.resolve('0') : intentBalance(block);
  await h.tick();
  expect((await h.record()).recoveries[0]).toMatchObject({
    status: 'recovered',
    received: [{ asset: 'native', amount: '1000' }]
  });
});

it('recovers a destination-side intermediate token without assuming the quoted output token', async () => {
  const h = await swapHarness();
  await funded(h);
  h.intent.status = 'FAILED';
  h.receipt.status = 'FAILED';
  h.flags.intentBalance = '1000';
  h.recovery = {
    ...recoveryFixture([recoveryCall()], 'destination'),
    recoveryTokens: [
      {
        contractAddress: token,
        balance: '1000',
        chainId: 8453 as const,
        decimals: 6,
        symbol: 'INTERMEDIATE'
      }
    ]
  } as typeof h.recovery;
  const view = await h.swaps.prepareRecovery({
    swapId: 'swap-test-0001',
    idempotencyKey: 'recovery-dest-1',
    source: 'destination'
  });
  expect(view.recoveries[0]).toMatchObject({
    chainId: 8453 as const,
    assets: [{ asset: token, symbol: 'INTERMEDIATE' }]
  });
  await h.swaps.confirmRecovery({
    swapId: view.id,
    recoveryId: 'recovery-dest-1',
    reviewId: view.recoveries[0].reviewId
  });
  await h.tick(3);
  h.waas.remote.txnStatus = 'executed';
  h.flags.recovered = true;
  h.flags.intentBalance = '0';
  await h.tick();
  expect((await h.record()).recoveries[0].status).toBe('recovered');
});

it('retains an uncertain recovery through expiry and a crash before the parent commit', async () => {
  const h = await swapHarness();
  await funded(h);
  h.intent.status = 'FAILED';
  h.receipt.status = 'FAILED';
  h.flags.intentBalance = '1000';
  const view = await h.swaps.prepareRecovery({
    swapId: 'swap-test-0001',
    idempotencyKey: 'recovery-crash',
    source: 'origin'
  });
  await h.swaps.confirmRecovery({
    swapId: view.id,
    recoveryId: 'recovery-crash',
    reviewId: view.recoveries[0].reviewId
  });
  await h.tick(2);
  h.store.fail = (r) => r.recoveries[0].transaction?.status === 'pending';
  await expect(h.tick()).rejects.toThrow();
  expect(executes(h)).toHaveLength(2);
  h.store.fail = undefined;
  h.advance(400_000);
  h.restart();
  await h.wallet.disable();
  await h.tick();
  expect((await h.record()).activeRecoveryId).toBe('recovery-crash');
  await h.wallet.enable();
  h.waas.remote.txnStatus = 'executed';
  h.flags.recovered = true;
  h.flags.intentBalance = '0';
  await h.tick();
  expect(executes(h)).toHaveLength(2);
  expect((await h.record()).recoveries[0].status).toBe('recovered');
});

it('never funds the same upstream intent under a second local swap ID', async () => {
  const h = await swapHarness();
  await h.quote();
  await expect(
    h.swaps.quote({ idempotencyKey: 'second-local-id', ...h.fixture.input })
  ).rejects.toMatchObject({
    code: 'INTENT_ALREADY_TRACKED'
  });
});

it('uses fresh recovery state and expires reviews before deploying or signing', async () => {
  const h = await swapHarness();
  await funded(h);
  h.intent.status = 'FAILED';
  h.receipt.status = 'FAILED';
  h.flags.intentBalance = '1000';
  h.flags.deployed = false;
  const view = await h.swaps.prepareRecovery({
    swapId: 'swap-test-0001',
    idempotencyKey: 'recovery-expiry',
    source: 'origin'
  });
  await h.swaps.confirmRecovery({
    swapId: view.id,
    recoveryId: 'recovery-expiry',
    reviewId: view.recoveries[0].reviewId
  });
  h.advance(310_000);
  await h.tick();
  expect((await h.record()).recoveries[0].status).toBe('failed');
  expect(executes(h)).toHaveLength(1);
  expect(h.waas.remote.callsTo('SignTypedData')).toHaveLength(0);
});

it('coordinates EVM calls with swap debits in both directions on the same wallet', async () => {
  const h = await swapHarness();
  const call = { chainId: 137 as const, to: token, data: '0xd0e30db0' as const };
  const prepared = await h.wallet.evm.prepareCall({ idempotencyKey: 'prepared-call-1', ...call });
  await h.confirm();
  await expect(
    h.wallet.evm.execute({ idempotencyKey: 'prepared-call-1', reviewId: prepared.reviewId! })
  ).rejects.toMatchObject({
    code: 'DEBIT_PENDING'
  });
  await expect(
    h.wallet.evm.sendCall({ idempotencyKey: 'prepared-call-2', ...call })
  ).rejects.toMatchObject({
    code: 'DEBIT_PENDING'
  });
  expect(executes(h)).toHaveLength(0);

  // Retrying an existing review prepare returns it without submitting; immediate send refuses review mode.
  expect(
    (await h.wallet.evm.prepareCall({ idempotencyKey: 'prepared-call-1', ...call })).status
  ).toBe('quoted');
  await expect(
    h.wallet.evm.sendCall({ idempotencyKey: 'prepared-call-1', ...call })
  ).rejects.toMatchObject({
    code: 'APPROVAL_REQUIRED'
  });
  expect(executes(h)).toHaveLength(0);

  const other = await swapHarness();
  await other.wallet.evm.sendCall({ idempotencyKey: 'pending-call-1', ...call });
  const quote = await other.quote();
  await expect(
    other.swaps.confirm({ swapId: quote.id, reviewId: quote.quote.reviewId })
  ).rejects.toMatchObject({
    code: 'DEBIT_PENDING'
  });
});

it('keeps an uncertain EVM debit blocking while its status read is stale inside the grace window', async () => {
  const h = await swapHarness();
  const call = { chainId: 137 as const, to: token, data: '0xd0e30db0' as const };
  h.waas.remote.failExecute = true;
  await h.wallet.evm.sendCall({ idempotencyKey: 'stale-call-1', ...call });
  h.waas.remote.failExecute = false;
  h.waas.remote.evmStatusError = 7309;
  const stored = JSON.parse((await h.waas.store.read('operation:stale-call-1'))!);
  stored.quote.expiresAt = new Date(Date.now() - 10_000).toISOString();
  await h.waas.store.write('operation:stale-call-1', JSON.stringify(stored));
  await expect(
    h.wallet.evm.sendCall({ idempotencyKey: 'stale-call-2', ...call })
  ).rejects.toMatchObject({ code: 'DEBIT_PENDING' });
  const quote = await h.quote();
  await expect(
    h.swaps.confirm({ swapId: quote.id, reviewId: quote.quote.reviewId })
  ).rejects.toMatchObject({ code: 'DEBIT_PENDING' });
});

it('coordinates on the chain fixed when the EVM call is requested', async () => {
  const h = await swapHarness();
  await h.confirm();
  const input = {
    idempotencyKey: 'moved-call-1',
    chainId: 8453 as 8453 | 137,
    to: token,
    data: '0xd0e30db0' as const
  };
  const pending = h.wallet.evm.prepareCall(input);
  input.chainId = 137;
  const op = await pending;
  expect(op.chainId).toBe(8453);
  const body = h.waas.remote.calls
    .filter((c) => c.method === 'PrepareEthereumTransaction')
    .at(-1)!.body;
  expect(body).toMatchObject({ network: '8453' });
});

describe('settled funding and recovery operations', () => {
  async function editOperation(
    h: Awaited<ReturnType<typeof swapHarness>>,
    id: string,
    edit: (op: Record<string, any>) => void
  ) {
    const op = JSON.parse((await h.waas.store.read(`operation:${id}`))!);
    edit(op);
    await h.waas.store.write(`operation:${id}`, JSON.stringify(op));
  }

  it('releases the origin chain once its own funding is refused before sending', async () => {
    const h = await swapHarness();
    await h.confirm();
    h.waas.remote.evmExecuteRefusal = 7305;
    await h.tick(4);
    const record = await h.record();
    expect(record.funding).toMatchObject({ status: 'failed', error: 'EXECUTE_REFUSED' });
    expect(record).toMatchObject({ phase: 'attention', error: 'FUNDING_FAILED' });
    await expect(
      h.wallet.evm.prepareTransfer({
        idempotencyKey: 'after-refused-funding',
        chainId: 137 as const,
        to: RECIPIENT,
        asset: 'native',
        amount: '1'
      })
    ).resolves.toMatchObject({ status: 'quoted' });
    // Nothing was deposited, so there is nothing left to observe.
    h.advance(30_000);
    await h.tick();
    expect(await h.record()).toMatchObject({
      action: null,
      nextAt: null,
      phase: 'attention',
      error: 'FUNDING_FAILED'
    });
  });

  it('keeps an ambiguous funding submission open (RECONCILIATION_REQUIRED) and retains origin debit reservation past grace', async () => {
    const h = await swapHarness();
    await h.confirm();
    h.waas.remote.failExecute = true;
    await h.tick(4);
    const { fundingId, funding } = await h.record();
    expect(funding?.status).toBe('unknown');
    h.waas.remote.evmStatusError = 7309;
    await editOperation(h, fundingId, (op) => {
      op.quote.expiresAt = new Date(Date.now() - 121_000).toISOString();
    });
    await h.tick();
    // Must stay open in attention/fund with RECONCILIATION_REQUIRED — NEVER silently terminal expired!
    expect(await h.record()).toMatchObject({
      phase: 'attention',
      action: 'fund',
      error: 'RECONCILIATION_REQUIRED',
      funding: { status: 'unknown', error: 'RECONCILIATION_REQUIRED' }
    });
    // Competing debit on chain 137 MUST stay blocked!
    await expect(
      h.wallet.evm.prepareTransfer({
        idempotencyKey: 'blocked-during-reconcile',
        chainId: 137 as const,
        to: RECIPIENT,
        asset: 'native',
        amount: '1'
      })
    ).rejects.toMatchObject({ code: 'DEBIT_PENDING' });
    // Later positive WaaS read still settles the swap cleanly!
    h.waas.remote.evmStatusError = undefined;
    h.waas.remote.txnStatus = 'executed';
    h.advance(35_000);
    await h.tick();
    expect((await h.record()).fundingConfirmed).toBe(true);
    expect(executes(h)).toHaveLength(1);
  });

  it('keeps an ambiguous recovery transaction open past grace instead of silently starting a second recovery', async () => {
    const h = await swapHarness();
    await funded(h);
    h.intent.status = 'FAILED';
    h.receipt.status = 'FAILED';
    h.flags.intentBalance = '1000';
    const view = await h.swaps.prepareRecovery({
      swapId: 'swap-test-0001',
      idempotencyKey: 'recovery-ambig',
      source: 'origin'
    });
    await h.swaps.confirmRecovery({
      swapId: view.id,
      recoveryId: 'recovery-ambig',
      reviewId: view.recoveries[0].reviewId
    });
    h.waas.remote.failExecute = true;
    await h.tick(3);
    const recovery = (await h.record()).recoveries[0];
    expect(recovery.transaction?.status).toBe('unknown');
    h.waas.remote.evmStatusError = 7309;
    await editOperation(h, recovery.transactionId, (op) => {
      op.quote.expiresAt = new Date(Date.now() - 121_000).toISOString();
    });
    await h.tick();
    const record = await h.record();
    expect(record.activeRecoveryId).toBe('recovery-ambig');
    expect(record.recoveries[0].transaction).toMatchObject({
      status: 'unknown',
      error: 'RECONCILIATION_REQUIRED'
    });
    // Public SwapView / RecoveryView also surfaces the diagnostic and original WaaS txnId!
    const publicView = await h.swaps.get('swap-test-0001');
    expect(publicView.phase).toBe('attention');
    expect(publicView.error).toBe('RECONCILIATION_REQUIRED');
    expect(publicView.recoveries[0]).toMatchObject({
      error: 'RECONCILIATION_REQUIRED',
      transaction: {
        status: 'unknown',
        txnId: recovery.transaction?.quote?.txnId,
        error: 'RECONCILIATION_REQUIRED'
      }
    });
  });

  it('escalates and resolves an ambiguous recovery owner deployment past grace, releasing the chain', async () => {
    const h = await swapHarness();
    await funded(h);
    h.intent.status = 'FAILED';
    h.receipt.status = 'FAILED';
    h.flags.intentBalance = '1000';
    h.flags.deployed = false;
    const view = await h.swaps.prepareRecovery({
      swapId: 'swap-test-0001',
      idempotencyKey: 'recovery-deploy-ambig',
      source: 'origin'
    });
    await h.swaps.confirmRecovery({
      swapId: view.id,
      recoveryId: 'recovery-deploy-ambig',
      reviewId: view.recoveries[0].reviewId
    });
    h.waas.remote.failExecute = true;
    await h.tick();
    const recovery = (await h.record()).recoveries[0];
    expect(recovery.deployment?.status).toBe('unknown');

    // Age past grace and return TransactionExpired -> escalates to RECONCILIATION_REQUIRED
    h.waas.remote.evmStatusError = 7309;
    await editOperation(h, recovery.deploymentId, (op) => {
      op.quote.expiresAt = new Date(Date.now() - 121_000).toISOString();
    });
    await h.tick();
    const stuckView = await h.swaps.get('swap-test-0001');
    expect(stuckView.phase).toBe('attention');
    expect(stuckView.error).toBe('RECONCILIATION_REQUIRED');
    expect(stuckView.recoveries[0]).toMatchObject({
      error: 'RECONCILIATION_REQUIRED',
      deployment: {
        status: 'unknown',
        txnId: recovery.deployment?.quote?.txnId,
        error: 'RECONCILIATION_REQUIRED'
      }
    });
    // Chain 137 is blocked until resolved.
    await expect(
      h.wallet.evm.prepareTransfer({
        idempotencyKey: 'blocked-by-deploy-recon',
        chainId: 137 as const,
        to: '0x2222222222222222222222222222222222222222',
        asset: 'native',
        amount: '1'
      })
    ).rejects.toMatchObject({ code: 'DEBIT_PENDING' });

    // Operator resolves deployment as not-broadcast -> clears activeRecoveryId & frees chain 137.
    const resolved = await h.swaps.resolveReconciliation({
      swapId: 'swap-test-0001',
      txnId: recovery.deployment!.quote!.txnId,
      resolution: 'not-broadcast'
    });
    expect(resolved.phase).toBe('attention');
    expect(resolved.error).toBe('RECOVERY_EXPIRED');
    expect(resolved.canRecover).toBe(true);
    expect(resolved.recoveries[0]).toMatchObject({
      status: 'expired',
      error: 'RECOVERY_EXPIRED'
    });
    await expect(
      h.wallet.evm.prepareTransfer({
        idempotencyKey: 'unblocked-after-deploy-recon',
        chainId: 137 as const,
        to: '0x2222222222222222222222222222222222222222',
        asset: 'native',
        amount: '1'
      })
    ).resolves.toMatchObject({ status: 'quoted' });
  });
});

describe('a send that fails before Execute', () => {
  type Harness = Awaited<ReturnType<typeof swapHarness>>;
  const outage = () => new WalletError('UPSTREAM_UNAVAILABLE', 'Simulated outage.', 502);

  /** Make the next swap transaction fail after it is quoted and before it reaches Execute. */
  const faults = {
    'the API token exchange': (h: Harness) => {
      const write = h.waas.store.write.bind(h.waas.store);
      let armed = true;
      h.waas.store.write = async (key, value) => {
        await write(key, value);
        if (armed && key.startsWith('operation:swp_') && value.includes('"status":"quoted"')) {
          armed = false;
          h.waas.remote.failAuthorize = outage();
        }
      };
    },
    'the wallet store write': (h: Harness) => {
      const write = h.waas.store.write.bind(h.waas.store);
      let armed = true;
      h.waas.store.write = async (key, value) => {
        if (armed && key.startsWith('operation:swp_') && value.includes('"status":"submitting"')) {
          armed = false;
          throw outage();
        }
        await write(key, value);
      };
    }
  };

  /** Bring a swap to the tick that sends `step`'s transaction, with `fault` armed for it. */
  async function failingSend(
    step: 'funding' | 'deployment' | 'recovery',
    fault: (h: Harness) => void
  ) {
    const h = await swapHarness();
    if (step === 'funding') {
      await h.confirm();
      fault(h);
      await h.tick(4);
      return h;
    }
    await funded(h);
    h.intent.status = 'FAILED';
    h.receipt.status = 'FAILED';
    h.flags.intentBalance = '1000';
    h.flags.deployed = step === 'recovery';
    const view = await h.swaps.prepareRecovery({
      swapId: 'swap-test-0001',
      idempotencyKey: 'recovery-0001',
      source: 'origin'
    });
    await h.swaps.confirmRecovery({
      swapId: view.id,
      recoveryId: 'recovery-0001',
      reviewId: view.recoveries[0].reviewId
    });
    fault(h);
    await h.tick(step === 'recovery' ? 3 : 1);
    return h;
  }

  const sent = (record: Awaited<ReturnType<Harness['record']>>) => ({
    funding: record.funding,
    deployment: record.recoveries[0]?.deployment,
    recovery: record.recoveries[0]?.transaction
  });

  it.each(
    (['funding', 'deployment', 'recovery'] as const).flatMap((step) =>
      (Object.keys(faults) as (keyof typeof faults)[]).map((fault) => [step, fault] as const)
    )
  )('sends the %s transaction once, after %s fails', async (step, fault) => {
    const h = await failingSend(step, faults[fault]);
    const before = step === 'funding' ? 0 : 1;
    expect(executes(h)).toHaveLength(before);
    expect(sent(await h.record())[step]).toMatchObject({ status: 'quoted' });
    h.waas.remote.failAuthorize = undefined;
    await h.tick(3);
    expect(executes(h)).toHaveLength(before + 1);
    expect(sent(await h.record())[step]).toMatchObject({ status: 'pending' });
  });

  it('sends nothing when the swap store refuses the claim', async () => {
    const h = await swapHarness();
    await h.confirm();
    const save = h.store.save.bind(h.store);
    h.store.save = async (entry, options) =>
      (await h.store.codec!.decode(entry)).funding?.status === 'submitting'
        ? 'conflict'
        : save(entry, options);
    await h.tick(5);
    expect(executes(h)).toHaveLength(0);
    expect((await h.record()).funding).toMatchObject({ status: 'quoted' });
    expect(await h.waas.store.read(`operation:${(await h.record()).fundingId}`)).toContain(
      '"status":"quoted"'
    );
  });
});

describe('a request WaaS refuses before anything is sent', () => {
  type Harness = Awaited<ReturnType<typeof swapHarness>>;
  const refuse = (h: Harness, method: string) => {
    const request = h.waas.remote.request.bind(h.waas.remote);
    h.waas.remote.request = async (called, body, credential) => {
      if (called === method) throw new UpstreamError(7200, called);
      return request(called, body, credential);
    };
  };

  it('ends the swap with the refusal when the funding cannot be prepared', async () => {
    const h = await swapHarness();
    await h.confirm();
    refuse(h, 'PrepareEthereumTransaction');
    await h.tick(3);
    expect(await h.record()).toMatchObject({
      phase: 'failed',
      action: null,
      error: 'UPSTREAM_ERROR'
    });
    expect(executes(h)).toHaveLength(0);
  });

  it('ends the recovery with the refusal when it cannot be signed', async () => {
    const h = await swapHarness();
    await funded(h);
    h.intent.status = 'FAILED';
    h.receipt.status = 'FAILED';
    h.flags.intentBalance = '1000';
    const view = await h.swaps.prepareRecovery({
      swapId: 'swap-test-0001',
      idempotencyKey: 'recovery-0001',
      source: 'origin'
    });
    await h.swaps.confirmRecovery({
      swapId: view.id,
      recoveryId: 'recovery-0001',
      reviewId: view.recoveries[0].reviewId
    });
    refuse(h, 'SignTypedData');
    await h.tick(3);
    const record = await h.record();
    expect(record).toMatchObject({ phase: 'attention', action: 'observe' });
    expect(record.activeRecoveryId).toBeUndefined();
    expect(record.recoveries[0]).toMatchObject({ status: 'failed', error: 'UPSTREAM_ERROR' });
    expect(executes(h)).toHaveLength(1);
  });
});

describe('a recovery transaction that needed reconciliation and then executed', () => {
  it.each(['deployment', 'recovery'] as const)('clears the attention state (%s)', async (step) => {
    const h = await swapHarness();
    await funded(h);
    h.intent.status = 'FAILED';
    h.receipt.status = 'FAILED';
    h.flags.intentBalance = '1000';
    h.flags.deployed = step === 'recovery';
    const view = await h.swaps.prepareRecovery({
      swapId: 'swap-test-0001',
      idempotencyKey: 'recovery-0001',
      source: 'origin'
    });
    await h.swaps.confirmRecovery({
      swapId: view.id,
      recoveryId: 'recovery-0001',
      reviewId: view.recoveries[0].reviewId
    });
    // A quote short enough to pass its grace window within the recovery review.
    const request = h.waas.remote.request.bind(h.waas.remote);
    const expiresAt = new Date(Date.parse((await h.record()).updatedAt) + 60_000);
    h.waas.remote.request = async (method, body, credential) => {
      const result = await request(method, body, credential);
      if (method === 'PrepareEthereumTransaction')
        return { ...(result as object), expiresAt: expiresAt.toISOString() };
      return result;
    };
    // The Execute answer is lost and WaaS goes on showing the transaction as unclaimed.
    h.waas.remote.failExecute = true;
    await h.tick(step === 'recovery' ? 3 : 1);
    h.waas.remote.failExecute = false;
    h.waas.remote.txnStatus = 'quoted';
    h.advance(180_000);
    await h.tick();
    expect(await h.record()).toMatchObject({
      phase: 'attention',
      error: 'RECONCILIATION_REQUIRED'
    });
    h.waas.remote.txnStatus = 'executed';
    h.flags.deployed = true;
    if (step === 'recovery') {
      h.flags.recovered = true;
      h.flags.intentBalance = '0';
    }
    h.advance(30_000);
    await h.tick();
    const record = await h.record();
    expect(record.phase).toBe(step === 'recovery' ? 'refunded' : 'recovering');
    expect(record.error).toBeUndefined();
    expect(record.recoveries[0].error).toBeUndefined();
  });
});

describe('the recovery history limit', () => {
  it.each([
    ['expired reviews nobody confirmed', 'quoted', 'prepared'],
    ['ended recoveries', 'failed', 'RECOVERY_LIMIT']
  ] as const)('a history full of %s leaves the next one %s', async (_, status, outcome) => {
    const h = await swapHarness();
    await funded(h);
    h.intent.status = 'FAILED';
    h.receipt.status = 'FAILED';
    h.flags.intentBalance = '1000';
    const prepare = (idempotencyKey: string) =>
      h.swaps.prepareRecovery({ swapId: 'swap-test-0001', idempotencyKey, source: 'origin' });
    await prepare('recovery-first');
    const record = await h.record();
    const [first] = record.recoveries;
    record.recoveries = Array.from({ length: 100 }, (_, i) => ({
      ...first,
      id: `recovery-old-${i}`,
      status
    }));
    await h.store.putRecord(record);
    h.advance(300_001);
    const next = await prepare('recovery-next').then(
      (view) => view.recoveries.map((recovery) => recovery.id),
      (error: WalletError) => error.code
    );
    expect(next).toEqual(outcome === 'prepared' ? ['recovery-next'] : outcome);
  });
});

describe('swap store entries that cannot be trusted', () => {
  it('keeps readable swaps advancing and reports an unreadable entry, while debits fail closed', async () => {
    const h = await swapHarness();
    await funded(h);
    const healthy = await h.record();
    const entry = h.store.entries.get('swap-test-0001')!;
    h.store.entries.set('swap-corrupt-01', {
      ...entry,
      id: 'swap-corrupt-01',
      intentId: `0x${'ab'.repeat(32)}`,
      payload: `${entry.payload.slice(0, -4)}AAAA`
    });
    h.advance(5001);
    expect(await h.swaps.tick()).toMatchObject({ unreadable: ['swap-corrupt-01'] });
    const advanced = await h.record();
    expect(advanced.version).toBeGreaterThan(healthy.version);
    expect(advanced.error).toBeUndefined();
    const page = await h.swaps.list();
    expect(page.items.map((item) => item.id)).toEqual(['swap-test-0001']);
    expect(page.unreadable).toEqual(['swap-corrupt-01']);
    await expect(
      h.wallet.evm.prepareTransfer({
        idempotencyKey: 'while-unreadable',
        chainId: 8453,
        to: RECIPIENT,
        asset: 'native',
        amount: '1'
      })
    ).rejects.toMatchObject({ code: 'STORAGE_INTEGRITY' });
  });

  it.each([['for another intent', { intentId: `0x${'cd'.repeat(32)}` }]])(
    'does not accept a refund %s as the outcome',
    async (_, refund) => {
      const h = await swapHarness();
      await funded(h);
      h.receipt.status = 'REFUNDED';
      h.receipt.refundTransaction = {
        ...h.receipt.depositTransaction!,
        type: 'REFUND',
        status: 'SUCCEEDED',
        toAddress: owner,
        ...refund
      };
      await h.tick();
      expect(await h.record()).toMatchObject({
        phase: 'attention',
        error: 'REFUND_REQUIRES_REVIEW'
      });
    }
  );
});
