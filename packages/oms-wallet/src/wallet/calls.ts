import type { Waas } from '../generated/waas.gen.js';
import type { WalletOperation } from '../operations.js';
import type { WaasApi } from './api.js';
import type { Sessions } from './sessions.js';
import type { Session } from './state.js';

import { OMSWalletSessionError } from '../errors.js';
import { WalletType } from '../types/waas.js';

const WALLET_LABELS: Record<WalletType, string> = {
  [WalletType.Ethereum]: 'Ethereum',
  [WalletType.Solana]: 'Solana',
  [WalletType.Tron]: 'Tron'
};

/** A call ready to send: the session it was made in, and the wallet it acts for. */
export interface WalletCall {
  at: Session;
  waas: Waas;
  walletId: string;
}

/**
 * Keeps a call on the session and wallet that were active when it was made: it never acts for a
 * wallet or a sign-in that took over while it waited.
 */
export class WalletCalls {
  constructor(
    private readonly api: WaasApi,
    private readonly sessions: Sessions
  ) {}

  /**
   * Runs a call for the active wallet, of `type` when given. `read` runs at once, so that it copies
   * and checks the arguments the call was made with; what it returns runs once the session is ready.
   */
  run<T>(
    operation: WalletOperation,
    type: WalletType | undefined,
    read: () => (call: WalletCall) => Promise<T>
  ): Promise<T> {
    return this.sessions.run(operation, async () => {
      // Read before any await.
      const callWalletId = this.sessions.activeWallet?.id;
      const send = read();
      const at = await this.sessions.require(operation);
      if (type) this.requireType(type);
      const walletId = this.requireCurrent(at, callWalletId, operation);
      return send({ at, waas: this.api.waas(at), walletId });
    });
  }

  requireType(type: WalletType): void {
    if (this.sessions.activeWallet?.type !== type) {
      throw new Error(`An active ${WALLET_LABELS[type]} wallet is required`);
    }
  }

  /**
   * `walletId`, the wallet the call was made for, if `at` and that wallet are still active. Requests
   * carry this ID, so WaaS acts on that wallet even if another one becomes active later.
   */
  requireCurrent(at: Session, walletId: string | undefined, operation: WalletOperation): string {
    const wallet = at.wallet;
    if (this.sessions.current !== at || !wallet || wallet.id !== walletId) {
      throw new OMSWalletSessionError({ operation, message: 'Active wallet session changed' });
    }
    return wallet.id;
  }

  /** `requireCurrent` after a request: the session's expiry and key are checked first. */
  async requireStill(at: Session, walletId: string, operation: WalletOperation): Promise<void> {
    await this.sessions.require(operation);
    this.requireCurrent(at, walletId, operation);
  }
}

/** A copy of `value` as it would be sent, so later changes to the caller's objects have no effect. */
export function jsonCopy<T>(value: T, field: string): T {
  if (value === undefined) return value;
  const paths = new WeakMap<object, string>();
  const json = JSON.stringify(value, function (this: object, key, item: unknown) {
    const parent = paths.get(this);
    const step = Array.isArray(this) ? `[${key}]` : `.${key}`;
    const path = parent === undefined ? field : parent + step;
    // JSON would write it as null, which WaaS can read as no limit.
    if (typeof item === 'number' && !Number.isFinite(item)) {
      throw new Error(`${path} must be a finite number`);
    }
    if (typeof item === 'object' && item !== null) paths.set(item, path);
    return item;
  });
  return JSON.parse(json) as T;
}
