import type { NetworkFamily } from '../protocol.js';
import type { ExclusiveExecutor } from '../storage.js';
import type { IdentityWallet, WalletSnapshot } from '../types.js';
import type { EngineCore } from './core.js';

import { WalletError } from '../errors.js';
import { NETWORK_FAMILIES } from '../protocol.js';
import { createSingleProcessExecutor, createSingleProcessExecutorPool } from '../storage.js';
import { validateFamilies, validateSelection } from './core.js';

const closedError = () =>
  new WalletError('WALLET_CLOSED', 'This in-memory wallet handle has been closed.', 409);

/**
 * Queues wallet creation by identity across the handles of this process: WaaS does not
 * deduplicate, so a later handle must discover what an earlier one created.
 */
const creating = createSingleProcessExecutorPool();

/**
 * The in-process queue of one in-memory handle. Every call of the handle runs through it, so once
 * `close()` starts, every later or queued call throws `WALLET_CLOSED`.
 */
export class ClosableExecutor implements ExclusiveExecutor {
  private selfClosed = false;
  private readonly inner = createSingleProcessExecutor();

  /** `ownerClosed`: whether the service that made this handle has closed. */
  constructor(private readonly ownerClosed: () => boolean = () => false) {}

  get closed(): boolean {
    return this.selfClosed || this.ownerClosed();
  }

  close(): void {
    this.selfClosed = true;
  }

  run<T>(task: () => Promise<T>): Promise<T> {
    if (this.closed) return Promise.reject(closedError());
    return this.inner.run(async () => {
      if (this.closed) throw closedError();
      return task();
    });
  }

  /** Run once more after closing, for the final revoke. */
  runAfterClose<T>(task: () => Promise<T>): Promise<T> {
    return this.inner.run(task);
  }
}

/**
 * Lifecycle of an in-memory handle: bind or create wallets, rotate, close. Transactions and
 * signing run on the same engine as a durable wallet, over this handle's memory and queue.
 */
export class EphemeralLifecycle {
  constructor(
    private readonly core: EngineCore,
    private readonly executor: ClosableExecutor
  ) {}

  /**
   * Bind wallets that exist; never create one. With `families`, costs nothing on a handle that
   * already holds them and a valid credential.
   */
  async restore(families?: readonly NetworkFamily[], selection?: unknown): Promise<WalletSnapshot> {
    const requested = families === undefined ? undefined : validateFamilies(families);
    const pins = validateSelection(selection);
    return this.executor.run(async () => {
      const state = await this.core.load();
      // Without `families` it always looks up which wallets exist, so only a named set can skip.
      const bound = !!requested && requested.every((family) => state.wallets[family]);
      if (!(bound && this.core.credentialValid(state) && !Object.keys(pins).length))
        await this.core.restoreExisting(state, requested, pins);
      return this.core.snapshot(state);
    });
  }

  /**
   * Bind existing wallets and create the missing ones. Concurrent `create()` calls for one
   * identity within this process run one at a time; across processes the caller must ensure
   * only one creates a new identity's wallets.
   */
  async create(
    families: readonly NetworkFamily[] = ['evm'],
    selection?: unknown
  ): Promise<WalletSnapshot> {
    if (this.executor.closed) throw closedError();
    const requested = validateFamilies(families);
    const pins = validateSelection(selection);
    return this.executor.run(() =>
      creating(this.core.config.namespace).run(async () => {
        // The handle may have been closed while another one was creating.
        if (this.executor.closed) throw closedError();
        const state = await this.core.load();
        await this.core.ensure(state, requested, { create: true, pins });
        return this.core.snapshot(state);
      })
    );
  }

  /** Every wallet WaaS holds for this identity, including duplicates. */
  listWallets(): Promise<readonly IdentityWallet[]> {
    return this.core.listWallets();
  }

  inspect(): Promise<WalletSnapshot> {
    return this.executor.run(async () => this.core.snapshot(await this.core.load()));
  }

  rotateCredential(): Promise<WalletSnapshot> {
    return this.executor.run(async () => {
      const state = await this.core.load();
      const held = NETWORK_FAMILIES.filter((family) => state.wallets[family]);
      if (!held.length)
        throw new WalletError(
          'WALLET_NOT_INITIALIZED',
          'No wallet has been restored on this handle. Call restore() first.',
          409
        );
      await this.core.revoke(state);
      await this.core.ensure(state, held);
      return this.core.snapshot(state);
    });
  }

  /**
   * Mark the handle closed, then revoke its credential. Idempotent: a later call revokes again if
   * an earlier revoke failed, and does nothing once the credential is gone.
   */
  async close(): Promise<void> {
    this.executor.close();
    await this.executor.runAfterClose(async () => {
      const state = await this.core.load();
      if (state.credential) await this.core.revoke(state);
    });
  }
}
