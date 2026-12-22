import type { Address, Hex } from 'viem';

import { getAddress } from 'viem';

import type {
  OMSWallet,
  OMSWalletExtensionContext,
  StorageManager,
  WalletClient
} from '@polygonlabs/oms-wallet';

import { Networks, isOMSWalletError } from '@polygonlabs/oms-wallet';

import type { CreateBackend, PrivacyBackend } from './backend.js';

import { OMSWalletPrivacyError } from './errors.js';
import { innerKeySignature } from './keySignature.js';
import { privacyNetworks } from './networks.js';

/**
 * Signed once per setup to derive the private-balance keys. The prefix makes OMS Wallet refuse it
 * in `signMessage`, so code that can only call `signMessage` (a connected dApp) cannot obtain it.
 * Never change this text or the network it is signed on: a different signature means different
 * keys and no access to funds.
 *
 * Keys come from the wallet key's own signature inside the result, not the full signature, which
 * changes with deployment and configuration updates (see keySignature.ts).
 */
export const KEY_MESSAGE =
  'OMS Wallet reserved message: private balance keys v1\n\n' +
  'Signing this derives the keys of your private balance.';
const KEY_NETWORK = Networks.polygon;

/** Torn down after this long without an operation. */
export const IDLE_TIMEOUT_MS = 60_000;

/**
 * Longest wait for setting up a backend and for each backend read (recoverable balances, fees, allowance,
 * delivery status). The privacy provider cannot cancel its requests, so one that never settles would
 * hold the queue; past this the operation fails and the queue moves on, while the request finishes in
 * the background. Calls that move funds have no limit: they end through the wallet's own transaction
 * handling.
 */
export const SERVICE_TIMEOUT_MS = 120_000;

/** Setup or a backend read that took longer than `SERVICE_TIMEOUT_MS`. */
export class ServiceTimeoutError extends Error {
  override readonly name = 'ServiceTimeoutError';
}

/** `promise`, or a `ServiceTimeoutError` once `SERVICE_TIMEOUT_MS` passes first. */
export function timeLimited<T>(promise: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new ServiceTimeoutError('The privacy service did not answer in time.')),
      SERVICE_TIMEOUT_MS
    );
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// v1 and v2 fingerprints came from full wallet signatures, which can change; v3 keys come from
// the wallet key's inner signature (see keySignature.ts), so earlier ones are not compared.
const fingerprintKey = (address: Address) =>
  `oms-wallet-privacy/key-fingerprint/v3/${address.toLowerCase()}`;

/** The open backend of one wallet address. */
interface Live {
  readonly address: Address;
  /** Set up by the first operation, in the queue, so it never overlaps an earlier one. */
  backend: Promise<PrivacyBackend> | undefined;
  idleTimer: ReturnType<typeof setTimeout> | undefined;
  /** Set when the active wallet changed; a failed setup closes the backend without it. */
  walletChanged: boolean;
  unsubscribe: () => void;
}

interface PerWallet {
  /**
   * The last queued operation, settled. Operations run one at a time, so one started for a wallet
   * before it was switched away and back cannot overlap one started after.
   */
  queue: Promise<unknown>;
  /** Replaced or cleared to close it. */
  live: Live | undefined;
}

/**
 * Keyed by wallet client: `OMSWallet` instances on one stored session share a wallet client, and so
 * share one backend and one queue of operations.
 */
const wallets = new WeakMap<WalletClient, PerWallet>();

/**
 * Runs privacy operations for the active wallet. Backends are created on first use and torn down
 * after `IDLE_TIMEOUT_MS` without operations or when the active wallet changes.
 */
export class PrivacySessions {
  constructor(
    private readonly oms: OMSWallet,
    private readonly context: OMSWalletExtensionContext,
    private readonly storage: StorageManager,
    private readonly createBackend: CreateBackend
  ) {}

  /**
   * The active Ethereum wallet's address, or a `OMS_PRIVACY_NO_WALLET` error, or
   * `OMS_PRIVACY_GUEST_SESSION` for a guest. Every operation on the wallet's keys starts here.
   */
  activeAddress(operation: string): Address {
    if (this.oms.wallet.session?.auth.type === 'guest') {
      throw new OMSWalletPrivacyError({
        code: 'OMS_PRIVACY_GUEST_SESSION',
        operation,
        message: 'Private sends are not available to guests. Link an account first.'
      });
    }
    const active = this.oms.wallet.activeWallet;
    if (active?.type !== 'ethereum') {
      throw new OMSWalletPrivacyError({
        code: 'OMS_PRIVACY_NO_WALLET',
        operation,
        message:
          'An active Ethereum wallet is required. Sign in first with wallet.startEmailAuth or wallet.signInAsGuest.'
      });
    }
    return getAddress(active.address);
  }

  /**
   * Runs `action` with the active wallet's backend, after any operation already running for it.
   * `action` receives the address it is bound to and `requireCurrent`, which throws
   * `OMS_PRIVACY_WALLET_CHANGED` once the active wallet has changed since the operation started,
   * even if the same wallet is active again. Wallet calls act for the wallet active when they are
   * made, so `action` calls `requireCurrent` synchronously right before each one and right before
   * anything is submitted. With `read`, the result is also checked before it is returned.
   */
  async run<T>(
    operation: string,
    action: (
      backend: PrivacyBackend,
      address: Address,
      requireCurrent: RequireCurrent
    ) => Promise<T>,
    options: { read?: boolean } = {}
  ): Promise<T> {
    const address = this.activeAddress(operation);
    const state = this.perWallet();
    const live = this.liveFor(state, address);
    clearTimeout(live.idleTimer);

    const requireCurrent: RequireCurrent = (txnIds) => {
      if (live.walletChanged) throw walletChanged(operation, txnIds);
      requireActive(this.oms, address, operation, txnIds);
    };
    const result = state.queue.then(async () => {
      requireCurrent();
      // After a failed setup this throws that failure, for every operation queued behind it.
      const backend = await this.awaitBackend(state, live, operation);
      const value = await action(backend, address, requireCurrent);
      // A read returns nothing for a wallet that is no longer the one it started for.
      if (options.read) requireCurrent();
      return value;
    });
    const settled = result.catch(() => undefined);
    state.queue = settled;
    try {
      return await result;
    } finally {
      // Idle only once nothing is queued behind this operation.
      if (state.queue === settled && state.live === live) this.scheduleIdle(state, live);
    }
  }

  private perWallet(): PerWallet {
    const wallet = this.oms.wallet;
    let state = wallets.get(wallet);
    if (!state) {
      state = { queue: Promise.resolve(), live: undefined };
      wallets.set(wallet, state);
    }
    return state;
  }

  private liveFor(state: PerWallet, address: Address): Live {
    if (state.live?.address === address) return state.live;
    if (state.live) this.close(state, state.live);

    const live: Live = {
      address,
      backend: undefined,
      idleTimer: undefined,
      walletChanged: false,
      unsubscribe: () => {}
    };
    live.unsubscribe = this.oms.wallet.onSessionChange((event) => {
      if (event.reason === 'expiryUpdated') return;
      if (
        event.activeWallet?.address.toLowerCase() === address.toLowerCase() &&
        event.session?.auth.type !== 'guest'
      ) {
        return;
      }
      live.walletChanged = true;
      this.close(state, live);
    });
    state.live = live;
    return live;
  }

  private async setup(address: Address): Promise<PrivacyBackend> {
    requireActive(this.oms, address, 'privacy.setup');
    const fullSignature = (await this.context.signReservedMessage({
      network: KEY_NETWORK,
      message: KEY_MESSAGE
    })) as Hex;
    const keySignature = await this.keySignature(address, fullSignature);
    const backend = await this.createBackend({
      address,
      keySignature,
      chainIds: privacyNetworks.map((network) => network.id)
    });
    try {
      if (backend.address.toLowerCase() !== address.toLowerCase()) {
        throw new Error('The privacy backend is bound to another address.');
      }
      const stored = this.storage.get(fingerprintKey(address));
      if (stored !== null && stored !== backend.keyFingerprint) {
        throw new OMSWalletPrivacyError({
          code: 'OMS_PRIVACY_KEY_MISMATCH',
          operation: 'privacy.setup',
          stage: 'setup',
          message:
            'The keys derived for this wallet’s private balance differ from the ones used before. ' +
            'Nothing was sent. Contact support before retrying.'
        });
      }
      if (stored === null) this.storage.set(fingerprintKey(address), backend.keyFingerprint);
      return backend;
    } catch (error) {
      await backend.destroy().catch(() => {});
      throw error;
    }
  }

  /**
   * The wallet key's own signature inside `fullSignature`, after WaaS confirms `fullSignature` is a
   * valid signature by the wallet. Only that inner signature is stable: the full one changes with
   * deployment and configuration updates.
   */
  private async keySignature(address: Address, fullSignature: Hex): Promise<Hex> {
    const fail = (message: string) =>
      new OMSWalletPrivacyError({
        code: 'OMS_PRIVACY_KEY_MISMATCH',
        operation: 'privacy.setup',
        stage: 'setup',
        message
      });
    let extracted: Hex;
    try {
      extracted = await innerKeySignature({
        signature: fullSignature,
        wallet: address,
        message: KEY_MESSAGE
      });
    } catch {
      throw fail(
        'The wallet returned a signature this package cannot derive keys from. Nothing was sent.'
      );
    }
    // The extracted key signature alone meets the wallet's threshold, so a valid full signature
    // means its signer is the wallet's authorized key.
    const valid = await this.oms.wallet.isValidMessageSignature({
      network: KEY_NETWORK,
      walletAddress: address,
      message: KEY_MESSAGE,
      signature: fullSignature
    });
    if (!valid) throw fail('The wallet signature could not be verified. Nothing was sent.');
    return extracted;
  }

  private async awaitBackend(
    state: PerWallet,
    live: Live,
    operation: string
  ): Promise<PrivacyBackend> {
    if (!live.backend) {
      const setup = this.setup(live.address);
      live.backend = timeLimited(setup);
      // A failed or timed-out setup is reported by the operation that awaits it; the next call
      // starts over. A backend that arrives after the time limit is destroyed, never used.
      live.backend.catch((error: unknown) => {
        this.close(state, live);
        if (error instanceof ServiceTimeoutError) {
          setup.then((late) => late.destroy()).catch(() => {});
        }
      });
    }
    try {
      return await live.backend;
    } catch (error) {
      if (error instanceof OMSWalletPrivacyError) throw error;
      throw new OMSWalletPrivacyError({
        code: isOMSWalletError(error) ? 'OMS_PRIVACY_WALLET_ERROR' : 'OMS_PRIVACY_SERVICE_ERROR',
        operation,
        stage: 'setup',
        message: isOMSWalletError(error)
          ? 'The wallet could not authorize the private balance; see cause.'
          : error instanceof ServiceTimeoutError
            ? error.message
            : 'The privacy service could not be set up.',
        cause: error
      });
    }
  }

  private scheduleIdle(state: PerWallet, live: Live): void {
    live.idleTimer = setTimeout(() => this.close(state, live), IDLE_TIMEOUT_MS);
    // Lets a Node process exit while the backend is idle.
    (live.idleTimer as { unref?: () => void }).unref?.();
  }

  /** Stops new operations on `live` and destroys its backend once queued ones finish. */
  private close(state: PerWallet, live: Live): void {
    if (state.live !== live) return;
    state.live = undefined;
    clearTimeout(live.idleTimer);
    live.unsubscribe();
    void state.queue
      .then(() => live.backend)
      .then((backend) => backend?.destroy())
      .catch(() => {});
  }
}

/** Throws `OMS_PRIVACY_WALLET_CHANGED`, with `txnIds` if given, unless the operation's wallet is still current. */
export type RequireCurrent = (txnIds?: ReadonlyArray<string>) => void;

export function walletChanged(
  operation: string,
  txnIds?: ReadonlyArray<string>
): OMSWalletPrivacyError {
  return new OMSWalletPrivacyError({
    code: 'OMS_PRIVACY_WALLET_CHANGED',
    operation,
    txnIds,
    message: 'The active wallet changed.'
  });
}

export function isActive(oms: OMSWallet, address: Address): boolean {
  const active = oms.wallet.activeWallet;
  return active?.type === 'ethereum' && active.address.toLowerCase() === address.toLowerCase();
}

/**
 * Throws `OMS_PRIVACY_WALLET_CHANGED` unless `address` is the active wallet. Call it in the same
 * synchronous step as the wallet call it guards: the wallet binds each call to the wallet active
 * when the call is made.
 */
export function requireActive(
  oms: OMSWallet,
  address: Address,
  operation: string,
  txnIds?: ReadonlyArray<string>
): void {
  if (!isActive(oms, address)) throw walletChanged(operation, txnIds);
}
