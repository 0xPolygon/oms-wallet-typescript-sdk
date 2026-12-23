import { describe, expect, it } from 'vitest';

import { UpstreamError } from '@polygonlabs/oms-server-wallet-sdk';

import { MemoryStore } from './helpers.js';
import { swapHarness } from './swap-harness.js';

type Harness = Awaited<ReturnType<typeof swapHarness>>;
const executes = (h: Harness) => h.waas.remote.callsTo('Execute');
const transferOn = (chainId: 137 | 8453, idempotencyKey: string) => ({
  idempotencyKey,
  chainId,
  to: '0x2222222222222222222222222222222222222222',
  asset: 'native',
  amount: '1'
});

/**
 * What a record of 0.3.0 shows around an Execute it journaled and then refused unsent because the
 * credential had expired: `other` adopts the `submitting` copy before the refusal is saved.
 */
async function journalThenRefuse(
  h: Awaited<ReturnType<typeof swapHarness>>,
  other: Awaited<ReturnType<Awaited<ReturnType<typeof swapHarness>>['worker']>>
) {
  const record = await h.record();
  const quoted = record.funding!;
  record.funding = { ...quoted, status: 'submitting', submitted: true };
  await h.store.putRecord(record, record.request.originChainId);
  await other.swaps
    .resolveReconciliation({ swapId: record.id, txnId: 'adopt', resolution: 'not-broadcast' })
    .catch(() => undefined);
  record.funding = { ...quoted, status: 'failed', error: 'CREDENTIAL_CHANGED' };
  record.funding.preClaimRefused = true;
  await h.store.putRecord(record, null);
}

describe('swap holds live on the swap entry', () => {
  it('holds the origin chain for this and every other process of the wallet', async () => {
    const h = await swapHarness();
    await h.confirm();
    expect(h.store.entries.get('swap-test-0001')!.reservedChainId).toBe(137);
    const other = await h.worker();
    for (const wallet of [h.wallet, other])
      await expect(
        wallet.evm.prepareTransfer(transferOn(137, `held-${crypto.randomUUID()}`))
      ).rejects.toMatchObject({ code: 'DEBIT_PENDING' });
    expect((await other.evm.prepareTransfer(transferOn(8453, 'other-chain-1'))).status).toBe(
      'quoted'
    );
  });

  it('leaves no hold behind when the swap store refuses a write', async () => {
    const h = await swapHarness();
    const q = await h.quote();
    h.store.fail = (record) => record.phase === 'preparing';
    await expect(h.swaps.confirm({ swapId: q.id, reviewId: q.quote.reviewId })).rejects.toThrow(
      'Simulated storage outage'
    );
    h.store.fail = undefined;
    expect(h.store.entries.get(q.id)!.reservedChainId).toBeNull();
    expect((await h.wallet.evm.prepareTransfer(transferOn(137, 'after-outage-1'))).status).toBe(
      'quoted'
    );
  });
});

describe('several processes advancing one swap', () => {
  it('funds a swap exactly once when two processes tick it at the same time', async () => {
    const h = await swapHarness();
    await h.confirm();
    const other = await h.worker();
    for (let i = 0; i < 6; i++) {
      h.advance(5001);
      await Promise.all([h.swaps.tick(), other.swaps.tick()]);
    }
    expect(executes(h)).toHaveLength(1);
    h.waas.remote.txnStatus = 'executed';
    h.advance(5001);
    await other.swaps.tick();
    expect((await h.record()).fundingConfirmed).toBe(true);
    expect(executes(h)).toHaveLength(1);
  });

  it('lets the store refuse a second swap for one intent', async () => {
    const h = await swapHarness();
    await h.quote('swap-test-0001');
    // A store whose intent lookup misses the existing swap still refuses the duplicate insert.
    h.store.findIntent = async () => null;
    await expect(h.quote('swap-test-0002')).rejects.toMatchObject({
      code: 'INTENT_ALREADY_TRACKED'
    });
  });

  it('polls a journaled funding submission on takeover instead of funding again', async () => {
    const h = await swapHarness();
    await h.confirm();
    await h.tick(3);
    expect((await h.record()).action).toBe('fund');
    // The process dies after Execute: its later writes to the swap store never land.
    h.store.fail = (record) =>
      record.funding?.status !== undefined && record.funding.status !== 'submitting';
    await expect(h.tick()).rejects.toThrow('Simulated storage outage');
    h.store.fail = undefined;
    expect((await h.record()).funding?.status).toBe('submitting');
    expect(executes(h)).toHaveLength(1);
    // Another process, with its own wallet state and credential, takes over.
    const other = await h.worker();
    h.advance(5001);
    await other.swaps.tick();
    h.waas.remote.txnStatus = 'executed';
    h.advance(5001);
    await other.swaps.tick();
    expect((await h.record()).fundingConfirmed).toBe(true);
    expect(executes(h)).toHaveLength(1);
  });

  it('prepares the funding again when its preparing credential is gone, sending nothing twice', async () => {
    const h = await swapHarness();
    await h.confirm();
    await h.tick(3);
    const prepared = await h.record();
    expect(prepared.action).toBe('fund');
    await h.wallet.rotateCredential();
    // A funding prepared under another credential is first left to that credential's process.
    await h.tick();
    expect((await h.record()).fundingId).toBe(prepared.fundingId);
    h.advance(60_000);
    await h.tick();
    const retried = await h.record();
    expect(retried.fundingId).toBe(`${prepared.fundingId}_r1`);
    expect(retried.action).toBe('prepare-funding');
    expect(executes(h)).toHaveLength(0);
    await h.tick(4);
    expect(executes(h)).toHaveLength(1);
    h.waas.remote.txnStatus = 'executed';
    await h.tick();
    expect((await h.record()).fundingConfirmed).toBe(true);
  });

  it("settles another store's copy of a journaled funding that was refused unsent", async () => {
    const h = await swapHarness();
    await h.confirm();
    await h.tick(3);
    const { fundingId } = await h.record();
    const otherStore = new MemoryStore();
    const other = await h.worker(otherStore);
    await journalThenRefuse(h, other);
    const stale = () => JSON.parse(otherStore.values.get(`operation:${fundingId}`)!).status;
    expect(stale()).toBe('submitting');
    // This process retries under a new ID; the other one replaces its copy from the swap record.
    await h.tick();
    h.advance(5001);
    await other.swaps.tick();
    expect(stale()).toBe('failed');
    expect((await h.record()).fundingId).toBe(`${fundingId}_r1`);
  });
});

describe('settling a step another process refused unsent', () => {
  it("lets another store clear its copy of an ended recovery's transaction", async () => {
    const h = await swapHarness();
    await h.confirm();
    await h.tick(4);
    h.waas.remote.txnStatus = 'executed';
    await h.tick();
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
    await h.tick(2);
    const otherStore = new MemoryStore();
    const other = await h.worker(otherStore);
    // The other process adopts the journaled recovery, then this process's Execute is refused.
    const save = h.store.save.bind(h.store);
    h.store.save = async (entry, options) => {
      const result = await save(entry, options);
      const transaction = (await h.store.codec!.decode(entry)).recoveries[0]?.transaction;
      if (transaction?.status === 'submitting') {
        h.store.save = save;
        await other.swaps
          .resolveReconciliation({ swapId: entry.id, txnId: 'adopt', resolution: 'not-broadcast' })
          .catch(() => undefined);
      }
      return result;
    };
    h.waas.remote.evmExecuteRefusal = 7200;
    await h.tick(2);
    const { recoveries, activeRecoveryId } = await h.record();
    expect(activeRecoveryId).toBeUndefined();
    const { transactionId, transaction } = recoveries[0];
    const copy = () => JSON.parse(otherStore.values.get(`operation:${transactionId}`)!);
    expect(copy().status).toBe('submitting');
    await other.swaps.resolveReconciliation({
      swapId: 'swap-test-0001',
      txnId: transaction!.quote!.txnId,
      resolution: 'not-broadcast'
    });
    expect(copy()).toMatchObject({ status: 'failed', error: 'EXECUTE_REFUSED' });
  });

  it('lets another store resolve its copy after the swap expired', async () => {
    const h = await swapHarness();
    await h.confirm();
    await h.tick(3);
    const { fundingId } = await h.record();
    const otherStore = new MemoryStore();
    const other = await h.worker(otherStore);
    // The other process adopts the journaled funding, which was then refused unsent, and the
    // quote expires before anyone ticks again.
    await journalThenRefuse(h, other);
    h.advance(20 * 60_000);
    await h.tick();
    expect((await h.record()).phase).toBe('expired');
    const copy = () => JSON.parse(otherStore.values.get(`operation:${fundingId}`)!);
    expect(copy().status).toBe('submitting');
    await expect(
      other.swaps.resolveReconciliation({
        swapId: 'swap-test-0001',
        txnId: copy().quote.txnId,
        resolution: 'not-broadcast'
      })
    ).resolves.toMatchObject({ phase: 'expired' });
    expect(copy().status).toBe('failed');
  });

  it('retries at once when its own quote outlived its credential', async () => {
    const h = await swapHarness();
    await h.confirm();
    await h.tick(3);
    const { fundingId } = await h.record();
    const state = JSON.parse((await h.waas.store.read('wallet'))!);
    state.credential.expiresAt = new Date(0).toISOString();
    await h.waas.store.write('wallet', JSON.stringify(state));
    await h.tick();
    expect((await h.record()).fundingId).toBe(`${fundingId}_r1`);
  });
});

describe('swaps on in-memory handles', () => {
  it('runs a swap from in-memory handles that share only the swap store, funding it once', async () => {
    const h = await swapHarness();
    const [a, b] = [await h.ephemeralWorker(), await h.ephemeralWorker()];
    const q = await a.swaps.quote({ idempotencyKey: 'swap-test-0001', ...h.fixture.input });
    await b.swaps.confirm({ swapId: q.id, reviewId: q.quote.reviewId });
    // The hold is visible to the durable wallet and to every in-memory handle.
    await expect(
      h.wallet.evm.prepareTransfer({
        idempotencyKey: 'blocked-by-ephemeral-swap',
        chainId: 137,
        to: '0x2222222222222222222222222222222222222222',
        asset: 'native',
        amount: '1'
      })
    ).rejects.toMatchObject({ code: 'DEBIT_PENDING' });
    for (let i = 0; i < 8; i++) {
      h.advance(5001);
      await Promise.all([a.swaps.tick(), b.swaps.tick()]);
    }
    expect(executes(h)).toHaveLength(1);
    h.waas.remote.txnStatus = 'executed';
    h.advance(61_000);
    await Promise.all([a.swaps.tick(), b.swaps.tick()]);
    expect((await h.record()).fundingConfirmed).toBe(true);
    expect(executes(h)).toHaveLength(1);
    await Promise.all([a.close(), b.close()]);
  });

  it("keeps another worker's funding quote when its own slower prepare is refused", async () => {
    const h = await swapHarness();
    const [a, b] = [await h.ephemeralWorker(), await h.ephemeralWorker()];
    const q = await a.swaps.quote({ idempotencyKey: 'swap-test-0001', ...h.fixture.input });
    await a.swaps.confirm({ swapId: q.id, reviewId: q.quote.reviewId });
    const request = h.waas.remote.request.bind(h.waas.remote);
    let refuse!: () => void;
    const refused = new Promise<void>((resolve) => (refuse = resolve));
    let started!: () => void;
    const preparing = new Promise<void>((resolve) => (started = resolve));
    let prepares = 0;
    h.waas.remote.request = async (method, body, credential) => {
      if (method === 'PrepareEthereumTransaction' && ++prepares === 1) {
        started();
        await refused;
        throw new UpstreamError(7200, method);
      }
      return request(method, body, credential);
    };

    h.advance(5001);
    const slow = b.swaps.tick();
    await preparing;
    h.advance(5001);
    await a.swaps.tick();
    const { funding } = await h.record();
    expect(funding).toMatchObject({ status: 'quoted' });
    refuse();
    await slow;
    h.advance(5001);
    await b.swaps.tick();

    const record = await h.record();
    expect(record.phase).not.toBe('failed');
    expect(record.funding?.quote?.txnId).toBe(funding!.quote!.txnId);
    await Promise.all([a.close(), b.close()]);
  });

  it('asks for a restore before reading swaps on a handle with no wallet bound', async () => {
    const h = await swapHarness();
    await h.confirm();
    const fresh = await h.ephemeralWorker(false);
    await expect(fresh.swaps.tick()).rejects.toMatchObject({ code: 'WALLET_NOT_INITIALIZED' });
  });
});
