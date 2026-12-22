import type { WalletOperation } from '../operations.js';
import type { Sessions } from './sessions.js';
import type { Session } from './state.js';

import { OMSWalletSessionError } from '../errors.js';

/**
 * Keeps a call on the session and wallet that were active when it was made: it never acts for a
 * wallet or a sign-in that took over while it waited.
 */
export class WalletCalls {
  constructor(private readonly sessions: Sessions) {}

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
