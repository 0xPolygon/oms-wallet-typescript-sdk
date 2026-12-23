import type {
  OMSWalletExpiredSession,
  OMSWalletSession,
  OMSWalletSessionChangeEvent,
  OMSWalletSessionChangeListener,
  WalletAccount
} from '../wallet.js';

/**
 * What changed the session, for its change event. `activation` (a wallet became active) is published as
 * `walletChanged` when a wallet was active before, and as `signedIn` otherwise.
 */
export type SessionChange =
  | { reason: 'activation' | 'signedIn' | 'walletChanged' | 'expiryUpdated' }
  /** `endedSelection` reports the end of a pending wallet selection, which the views never showed. */
  | { reason: 'signedOut'; endedSelection?: boolean }
  | { reason: 'expired'; expiredSession: OMSWalletExpiredSession };

export interface SessionViews {
  activeWallet: WalletAccount | undefined;
  session: OMSWalletSession | undefined;
}

/** The listeners of session changes, and what they last heard. */
export class SessionEvents {
  private readonly listeners = new Set<OMSWalletSessionChangeListener>();
  /** A change is published only when the views differ from these. */
  private published: SessionViews = { activeWallet: undefined, session: undefined };
  /** The last `expired` change, replayed to listeners added before the next sign-in or sign-out. */
  private latestExpired: OMSWalletSessionChangeEvent | undefined;

  constructor(private readonly views: () => SessionViews) {}

  on(listener: OMSWalletSessionChangeListener): () => void {
    this.listeners.add(listener);
    // An expiry since the last sign-in or sign-out (for example while the page was closed) is
    // replayed to this listener only. Events queued before it registered are not delivered to it.
    if (this.latestExpired && !this.views().activeWallet) {
      this.queue(this.latestExpired, [listener]);
    }
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Makes the current views what later changes compare with, without telling anyone. */
  baseline(): void {
    this.published = this.views();
  }

  /** A session found expired while nobody could listen: replayed to listeners as they subscribe. */
  replayExpiry(expiredSession: OMSWalletExpiredSession): void {
    this.latestExpired = Object.freeze({
      reason: 'expired',
      activeWallet: undefined,
      session: undefined,
      expiredSession
    });
  }

  /** A sign-out or new sign-in makes an earlier expiry old news. */
  forgetExpiry(): void {
    this.latestExpired = undefined;
  }

  /**
   * Publishes a change to the listeners registered now. Every change except `expired` and the end of
   * a pending selection is published only when the views differ. Call it after the state changed; listeners run later, never during
   * the caller.
   */
  publish(change: SessionChange): void {
    const { activeWallet, session } = this.views();
    const previous = this.published;
    // An expiry is published even when nothing changes (a pending wallet selection expiring), but
    // never over an active session.
    const isExpiry = change.reason === 'expired' && !activeWallet;
    const unchanged = previous.activeWallet === activeWallet && previous.session === session;
    if (unchanged && !isExpiry && !(change.reason === 'signedOut' && change.endedSelection)) return;
    this.published = { activeWallet, session };

    let event: OMSWalletSessionChangeEvent;
    if (change.reason === 'expired' && isExpiry) {
      event = {
        reason: 'expired',
        activeWallet: undefined,
        session: undefined,
        expiredSession: change.expiredSession
      };
      this.latestExpired = event;
    } else if (activeWallet && session) {
      // The reason follows the state: a wallet active now was activated, or its expiry moved.
      const reason =
        change.reason === 'signedIn' ||
        change.reason === 'expiryUpdated' ||
        change.reason === 'walletChanged'
          ? change.reason
          : previous.activeWallet
            ? 'walletChanged'
            : 'signedIn';
      event = { reason, activeWallet, session };
      this.latestExpired = undefined;
    } else {
      event = { reason: 'signedOut', activeWallet: undefined, session: undefined };
    }
    this.queue(Object.freeze(event), Array.from(this.listeners));
  }

  /** Delivers one change in its own microtask: changes arrive in the order they were published. */
  private queue(
    event: OMSWalletSessionChangeEvent,
    listeners: OMSWalletSessionChangeListener[]
  ): void {
    queueMicrotask(() => {
      for (const listener of listeners) {
        if (!this.listeners.has(listener)) continue;
        try {
          const result: unknown = listener(event);
          if (isPromiseLike(result)) void result.catch(() => {});
        } catch {
          // Listener errors must not affect the SDK or other listeners.
        }
      }
    });
  }
}

function isPromiseLike(value: unknown): value is Promise<void> {
  return !!value && typeof (value as { catch?: unknown }).catch === 'function';
}
