import type { CredentialSigner } from '../credentialSigner.js';
import type { OMSWalletError } from '../errors.js';
import type { Fetch, GetCredentialResponse } from '../generated/waas.gen.js';
import type { WalletOperation } from '../operations.js';
import type { OMSWalletSession, WalletAccount } from '../wallet.js';
import type { SessionChange } from './events.js';
import type { RedirectStore } from './redirectStore.js';
import type { SessionStore, StoredSessionRecord } from './sessionStore.js';
import type { EndReason, Holding, KeySlot, ReadResult, SignIn, State } from './state.js';

import { deleteStoredWebCryptoCredential } from '../credentialSigner.js';
import {
  OMSWalletResponseError,
  OMSWalletSessionError,
  OMSWalletStorageError,
  OMSWalletTransactionError,
  isCredentialEndedError,
  isUnauthorizedError,
  noSessionMessage,
  toOMSWalletError
} from '../errors.js';
import { isCredentialGoneCode } from '../internal/protocol/waasErrors.js';
import { isWithdrawnRequest } from '../signedFetch.js';
import { SessionEvents } from './events.js';
import {
  Idle,
  Session,
  expiredSessionOf,
  isExpired,
  isPastLifetimeCap,
  isSameFlatRecord,
  keyState,
  sameCredential
} from './state.js';

/** One signing key; `defaultRecordId` names the IndexedDB record of a default signer's key. */
export interface SigningKey {
  signer: CredentialSigner;
  defaultRecordId?: string;
}

/**
 * What leaving a state removes. `clear` ends the client's own key; `ifOurs` deletes a key only while
 * it is still the session's. An upgraded guest's key goes with either.
 */
const ENDINGS: Record<
  EndReason,
  { record: boolean; redirect: boolean; key: 'clear' | 'ifOurs' | 'keep' }
> = {
  signOut: { record: true, redirect: true, key: 'clear' },
  expired: { record: false, redirect: false, key: 'ifOurs' },
  keyLost: { record: true, redirect: false, key: 'ifOurs' },
  replaced: { record: false, redirect: false, key: 'keep' }
};

const MAX_TIMER_MS = 2_147_483_647;
/** A successful wallet call reads the expiry again once the last read is this old (6 hours). */
const READ_INTERVAL_MS = 6 * 60 * 60 * 1000;
/** Retry delays for an expiry read that could not reach WaaS (1 minute, doubling to 15 minutes). */
const READ_RETRY_MIN_MS = 60_000;
const READ_RETRY_MAX_MS = 15 * 60_000;

/**
 * The client's session, and the only code that changes it: `begin` and `install` are the ways in,
 * `end` the way out.
 */
export class Sessions {
  current: State = new Idle();
  readonly events = new SessionEvents(() => ({
    activeWallet: this.activeWallet,
    session: this.session
  }));
  /** A guest signs in again instead of expiring; resolves whether its session continues. */
  renew: (at: Session) => Promise<boolean> = () => Promise.resolve(false);
  private reconciling = false;
  private reconcileAgain = false;
  /**
   * Counts sign-outs, sign-in starts and guest deletions, so a guest sign-in waiting for its turn can
   * tell that a later one replaced it.
   */
  signInRequests = 0;

  constructor(
    private readonly store: SessionStore,
    private readonly redirectStore: RedirectStore,
    private readonly keys: { main: SigningKey; guest: SigningKey | undefined },
    private readonly sessionKey: string,
    private readonly readCredential: (at: Session) => Promise<GetCredentialResponse>
  ) {}

  get activeWallet(): WalletAccount | undefined {
    return this.current instanceof Session ? this.current.wallet : undefined;
  }

  get session(): OMSWalletSession | undefined {
    return this.current instanceof Session && this.current.wallet ? this.current.view : undefined;
  }

  signer(slot: KeySlot): CredentialSigner {
    return (this.keys[slot] ?? this.keys.main).signer;
  }

  /** Restores the stored session, and follows the ones other tabs store. */
  restore(): void {
    const record = this.store.load()?.record;
    if (record) {
      if (record.auth.type !== 'guest' && isExpired(record) && isPastLifetimeCap(record)) {
        // Nothing can extend a session past its lifetime cap, so it ended without asking WaaS. Its
        // record stays as the sign-in hint; listeners get its expiry when they subscribe.
        this.events.replayExpiry(expiredSessionOf(record, record.wallet, record.expiresAt));
        this.discardKey(record.signerSlot ?? 'main', record.signerCredentialId)?.catch(() => {});
      } else {
        const session = restored(record);
        this.current = session;
        this.schedule(session);
        // The saved session may have been extended or ended on the server since it was saved.
        this.readInForeground(session);
      }
    }
    // Nobody can be subscribed yet: the restored session is the state later changes compare with.
    this.events.baseline();
    this.listen();
  }

  /**
   * Ends the session and any pending sign-in for a new one. The new state is current before the
   * first await, so a sign-in or sign-out that starts meanwhile supersedes this one.
   */
  async begin(operation: WalletOperation, slot: KeySlot = 'main'): Promise<Idle> {
    const cleared = this.end(this.current, 'signOut', { operation });
    const at = this.current as Idle;
    await cleared;
    this.requireCurrent(at, operation);
    at.slot = slot;
    return at;
  }

  /** Stops a sign-in that another sign-in or a sign-out has superseded. */
  requireCurrent(at: State, operation: WalletOperation): void {
    if (this.current !== at) {
      throw new OMSWalletSessionError({
        operation,
        message: 'Wallet session changed while auth was in flight'
      });
    }
  }

  /**
   * Makes a sign-in the client's session. A wallet is stored first, so a failed write changes
   * nothing; a pending selection stores nothing until a wallet is chosen.
   */
  install(
    at: State,
    signIn: SignIn,
    holding: Holding,
    sentAt: number,
    operation: WalletOperation
  ): Session {
    this.requireCurrent(at, operation);
    const session = new Session(signIn, holding, at instanceof Idle ? at.ended : undefined);
    session.readAt = sentAt;
    if (holding.kind === 'wallet') this.write(signIn, holding.wallet, operation);
    if (at instanceof Session) this.leave('replaced', session);
    else this.current = session;
    this.schedule(session);
    this.events.publish({ reason: 'activation' });
    return session;
  }

  /**
   * Changes the current session: a wallet chosen or switched, or a new sign-in of the same key. A
   * change to an active wallet never creates the stored record or overwrites another sign-in's.
   */
  update(
    at: Session,
    next: { wallet: WalletAccount; signIn?: SignIn; sentAt?: number },
    operation: WalletOperation | undefined,
    change: SessionChange | null = { reason: 'activation' }
  ): void {
    const signIn = next.signIn ?? at.signIn;
    if (at.wallet) this.requireStored(signIn.signerCredentialId, operation);
    this.write(signIn, next.wallet, operation);
    at.hold(signIn, { kind: 'wallet', wallet: next.wallet });
    if (next.sentAt !== undefined) at.readAt = next.sentAt;
    this.schedule(at);
    if (change) this.events.publish(change);
  }

  /**
   * The only way out of the current state. `expiredAt` reports the session as expired rather than
   * signed out.
   */
  async end(
    at: State,
    reason: EndReason,
    { expiredAt, operation }: { expiredAt?: string; operation?: WalletOperation } = {}
  ): Promise<void> {
    if (this.current !== at) return;
    const ending = ENDINGS[reason];
    const session = at instanceof Session ? at : undefined;
    // A sign-out or new sign-in makes an earlier expiry old news, published or not.
    if (reason === 'signOut') {
      this.signInRequests += 1;
      this.events.forgetExpiry();
    }
    let storageFailure: unknown;
    const remove = (action: () => void) => {
      try {
        action();
      } catch (error) {
        storageFailure ??= error;
      }
    };
    if (ending.record) remove(() => this.store.delete());
    if (ending.redirect) remove(() => this.redirectStore.clear());
    const next = new Idle();
    this.leave(reason, next);
    try {
      if (ending.key !== 'keep') {
        // The guest key outlives a guest session: it is the guest's only way back in. Once the
        // guest was upgraded it is an ordinary session key, and goes when the session ends.
        if (session?.slot === 'guest' && session.signIn.auth.type !== 'guest') {
          await this.discardKey('guest', session.signIn.signerCredentialId);
        } else if (ending.key === 'ifOurs' && at.slot === 'main') {
          await this.discardKey('main', session?.signIn.signerCredentialId);
        }
        if (ending.key === 'clear') {
          // Only the session's own key: another tab may have stored a newer sign-in's since.
          if (session && at.slot === 'main') {
            await this.discardKey('main', session.signIn.signerCredentialId);
          } else {
            await this.keys.main.signer.clear?.();
          }
        }
      }
    } catch (error) {
      storageFailure ??= error;
    } finally {
      // Listeners hear of the end once its cleanup is done, so a sign-in they start keeps its new
      // key; a newer change made meanwhile publishes its own.
      if (this.current === next) {
        this.events.publish(
          session && expiredAt
            ? {
                reason: 'expired',
                expiredSession: expiredSessionOf(session.signIn, session.wallet, expiredAt)
              }
            : { reason: 'signedOut' }
        );
      }
    }
    if (storageFailure !== undefined) {
      throw new OMSWalletStorageError({
        operation,
        message: 'Wallet session cleanup failed',
        cause: storageFailure
      });
    }
  }

  /** Drops a pending selection whose key is gone, leaving storage and requests alone. */
  dropOffer(at: Session): void {
    if (this.current !== at) return;
    clearTimeout(at.alarm);
    this.current = new Idle('main', at.ended);
  }

  /**
   * The active wallet session, ready for a request: its expiry read again if it passed, and its key
   * held unless `credential` is false.
   */
  async require(operation: WalletOperation, { credential = true } = {}): Promise<Session> {
    const at = this.current;
    if (!(at instanceof Session) || !at.wallet) {
      throw new OMSWalletSessionError({ operation, message: noSessionMessage });
    }
    if (isExpired(at.signIn)) await this.refreshExpired(at, operation);
    if (credential && !(await this.holdsKey(at))) {
      // An expiry read may have found the mismatch and ended the session meanwhile.
      const expired = this.current === at && (await this.loseKey(at, operation));
      throw expired
        ? new OMSWalletSessionError({
            code: 'OMS_SESSION_EXPIRED',
            operation,
            message: 'Wallet session expired'
          })
        : new OMSWalletSessionError({ operation, message: noSessionMessage });
    }
    return at;
  }

  /**
   * Whether the signer still holds the key the session signed in with. The key can be removed or
   * replaced outside this client, for example by a sign-in in another tab.
   */
  async holdsKey(at: Session): Promise<boolean> {
    return (await keyState(this.signer(at.slot), at.signIn)) === 'held';
  }

  /**
   * Ends `at` as expired: its stored record stays as the sign-in hint the expiry replays. A guest
   * signs in again instead, and resolves `true` when its session continues.
   */
  async expire(at: Session, expiredAt?: string): Promise<boolean> {
    if (await this.renew(at)) return true;
    // Signed out or in again meanwhile: the session that would end here is already gone.
    if (this.current !== at) return false;
    // The expiry is published even when credential cleanup fails.
    await this.end(at, 'expired', { expiredAt: expiredAt ?? at.signIn.expiresAt }).catch(() => {});
    return false;
  }

  /** Takes what another tab stored for this sign-in: its wallet, identity and a later expiry. */
  follow(at: Session, stored: StoredSessionRecord): void {
    const walletChanged = !isSameFlatRecord(at.wallet!, stored.wallet);
    // A guest upgraded in another tab keeps its key and becomes the linked identity.
    const authChanged = !isSameFlatRecord(at.signIn.auth, stored.auth);
    // A guest signed in again elsewhere has a new lifetime cap.
    const extended = Date.parse(stored.expiresAt) > Date.parse(at.signIn.expiresAt);
    at.hold(
      {
        ...at.signIn,
        ...(authChanged ? { auth: stored.auth, signerSlot: stored.signerSlot } : {}),
        ...(extended ? { expiresAt: stored.expiresAt, expiryCeiling: stored.expiryCeiling } : {})
      },
      { kind: 'wallet', wallet: stored.wallet }
    );
    if (extended) this.schedule(at);
    this.events.publish({
      reason: authChanged ? 'signedIn' : walletChanged ? 'walletChanged' : 'expiryUpdated'
    });
  }

  /**
   * Watches the answers to a session's requests. A success reads the expiry again once the last read
   * is old, and a rejected session credential is remembered, so only those rejections end the
   * session: public requests can answer 7202 for other credentials.
   */
  observe(at: State, send: Fetch): Fetch {
    return async (input, init) => {
      const session = at instanceof Session && at.wallet ? at : undefined;
      const response = await send(input, init);
      if (!session) return response;
      if (response.ok) {
        const due = session.readAt === undefined || Date.now() - session.readAt >= READ_INTERVAL_MS;
        if (due && this.current === session) void this.refresh(session);
        return response;
      }
      const code = await waasErrorCode(response);
      if (code !== undefined && isCredentialGoneCode(code)) {
        session.rejected = true;
      } else if (code === 7207 && this.current === session) {
        // Unauthorized: a wallet access error, or a revoked credential. `GetCredential` involves no
        // wallet, so it tells them apart: it fails with 7207 only when the credential was revoked.
        void this.refresh(session);
      }
      return response;
    };
  }

  /** Runs one public operation, mapping its failure for the state it started in. */
  async run<T>(operation: WalletOperation, action: (at: State) => Promise<T>): Promise<T> {
    const at = this.current;
    try {
      return await action(at);
    } catch (error) {
      throw await this.operationError(error, operation, at);
    }
  }

  /** `toOMSWalletError`, reporting a request not sent because its session ended as a session error. */
  walletError(error: unknown, operation: WalletOperation, at: State): OMSWalletError {
    const cause = (error as { cause?: unknown } | undefined)?.cause;
    if (!isWithdrawnRequest(error) && !isWithdrawnRequest(cause)) {
      return toOMSWalletError(error, operation);
    }
    return at.end === 'expired'
      ? new OMSWalletSessionError({
          code: 'OMS_SESSION_EXPIRED',
          operation,
          message: 'Wallet session expired',
          cause: error
        })
      : new OMSWalletSessionError({
          operation,
          message: 'Active wallet session changed',
          cause: error
        });
  }

  /**
   * Maps an operation failure. When WaaS rejected the session's credential as not found or expired,
   * the session ends like a local expiry and the operation fails with `OMS_SESSION_EXPIRED`. A
   * rejected Execute is mapped the same way (it never ran); status-polling errors after a submitted
   * transaction keep their shape so `txnId` is not lost.
   */
  async operationError(
    error: unknown,
    operation: WalletOperation,
    at: State
  ): Promise<OMSWalletError> {
    const sdkError = this.walletError(error, operation, at);
    if (!(at instanceof Session) || !at.rejected || !isCredentialEndedError(sdkError)) {
      return sdkError;
    }
    if (this.current === at) {
      // A guest that signed in again keeps its session; the operation can be retried.
      if (await this.expire(at)) return sdkError;
    } else if (at.end !== 'expired') {
      // Left for another reason (sign-out or a new sign-in) while in flight.
      return sdkError;
    }
    if (
      sdkError instanceof OMSWalletSessionError ||
      sdkError instanceof OMSWalletTransactionError
    ) {
      return sdkError;
    }
    return new OMSWalletSessionError({
      code: 'OMS_SESSION_EXPIRED',
      operation,
      message: 'Wallet session expired',
      // Server-reported and local expiry share one shape: the WaaS error is kept only as `cause`.
      cause: error
    });
  }

  /** Makes the session match the stored one, which another tab may have changed. */
  async reconcileOnce(): Promise<void> {
    const serialized = this.store.read();
    const stored = serialized ? this.store.parse(serialized) : undefined;
    // An invalid record is left to the next load, which discards it.
    if (serialized && !stored) return;

    const at = this.current;
    const session = at instanceof Session && at.wallet ? at : undefined;
    // Another tab signed out or started a sign-in; both delete the record and the key.
    if (!stored) {
      if (session) await this.end(session, 'replaced');
      return;
    }

    const unchanged = () => this.current === at && this.store.read() === serialized;
    if (session && sameCredential(stored.signerCredentialId, session.signIn.signerCredentialId)) {
      // The same sign-in: follow it, unless its key is gone.
      const held = await this.holdsKey(session).catch(() => true);
      if (this.current !== at) return;
      // A wallet switch or expiry read here meanwhile rewrote the record.
      if (!unchanged()) this.reconcileAgain = true;
      else if (held) this.follow(session, stored);
      else await this.loseKey(session);
      return;
    }

    // Another tab's sign-in. Only a live session whose key this signer holds is followed.
    if (isExpired(stored)) return;
    const key = this.keys[stored.signerSlot ?? 'main'];
    const held = !!key && (await keyState(key.signer, stored).catch(() => 'other')) === 'held';
    if (!unchanged()) {
      this.reconcileAgain = true;
      return;
    }
    if (!held) return;
    // This client's session or pending sign-in used a key that sign-in replaced.
    const next = restored(stored);
    this.leave('replaced', next);
    this.schedule(next);
    this.events.publish({ reason: 'signedIn' });
  }

  private leave(reason: EndReason, next: State): void {
    const left = this.current;
    left.end = reason;
    if (left instanceof Session) clearTimeout(left.alarm);
    left.ended.abort();
    this.current = next;
  }

  private write(signIn: SignIn, wallet: WalletAccount, operation?: WalletOperation): void {
    try {
      this.store.write({ version: 2, scope: this.store.scope, wallet: { ...wallet }, ...signIn });
    } catch (error) {
      throw new OMSWalletStorageError({
        operation,
        message: 'Wallet session persistence failed',
        cause: error
      });
    }
  }

  /**
   * With its record gone or replaced, another tab ended this session, which this client now follows.
   */
  private requireStored(signerCredentialId: string, operation?: WalletOperation): void {
    const stored = this.store.load()?.record;
    if (stored && sameCredential(stored.signerCredentialId, signerCredentialId)) return;
    this.reconcile();
    throw new OMSWalletSessionError({ operation, message: 'Active wallet session changed' });
  }

  /**
   * Deletes the signing key of a session that ended. The default signers' keys are shared with other
   * tabs, and one may already hold a newer sign-in's key, so only a key that is still `credentialId`
   * is deleted, in one IndexedDB transaction; without IndexedDB the key is only in this signer's
   * memory. A custom signer is cleared.
   */
  private discardKey(slot: KeySlot, credentialId: string | undefined): Promise<void> | undefined {
    const key = this.keys[slot];
    if (!key?.defaultRecordId) return key?.signer.clear?.();
    if (credentialId === undefined) return undefined;
    return deleteStoredWebCryptoCredential(key.defaultRecordId, credentialId).then(
      async (deleted) => {
        if (!deleted) await key.signer.clear?.();
      }
    );
  }

  /**
   * Ends a session whose signer no longer holds its key, and resolves to whether it ended as
   * expired. A stored record still this session's while the signer holds no key means the session
   * ended on its own (expiry, or WaaS rejecting it), here or in another tab. A stored record of
   * another sign-in, or one that cannot be read and so may be, is left alone: only this client's
   * state goes.
   */
  private async loseKey(at: Session, operation?: WalletOperation): Promise<boolean> {
    const signer = this.signer(at.slot);
    const storedRecord = () => this.store.load()?.record;
    const isOwn = (record: StoredSessionRecord) =>
      sameCredential(record.signerCredentialId, at.signIn.signerCredentialId);
    let endedOnItsOwn = false;
    let replaced: boolean;
    try {
      const stored = storedRecord();
      endedOnItsOwn =
        !!stored && isOwn(stored) && !!signer.hasCredential && !(await signer.hasCredential());
    } catch {
      // An unreadable record or signer says nothing about why the key is gone.
    }
    try {
      const stored = endedOnItsOwn ? undefined : storedRecord();
      replaced = !!stored && !isOwn(stored);
    } catch {
      replaced = true;
    }
    // Another caller may have ended the session while the stored record was checked.
    if (this.current !== at) return false;
    // The session ended when that was found, unless its expiry passed first.
    const past = isExpired(at.signIn);
    const expiredAt = past ? at.signIn.expiresAt : new Date().toISOString();
    if (endedOnItsOwn) {
      await this.expire(at, expiredAt);
      return true;
    }
    await this.end(at, replaced ? 'replaced' : 'keyLost', {
      operation,
      expiredAt: past ? expiredAt : undefined
    });
    return past;
  }

  /**
   * Refreshes a session found expired before an operation. Returns when WaaS extended it; throws
   * `OMS_SESSION_EXPIRED` when it ended, or the request error when WaaS was unreachable, leaving the
   * session in place.
   */
  private async refreshExpired(at: Session, operation: WalletOperation): Promise<void> {
    const expired = (options?: { cause: unknown }) =>
      new OMSWalletSessionError({
        code: 'OMS_SESSION_EXPIRED',
        operation,
        message: 'Wallet session expired',
        ...options
      });
    // Nothing can extend a session past its lifetime cap: it ended without asking WaaS.
    if (isPastLifetimeCap(at.signIn)) {
      if (await this.expire(at)) return;
      throw expired();
    }
    const result = await this.refresh(at);
    const same = this.current === at;
    if (result.outcome === 'refreshed' && same && !isExpired(at.signIn)) return;
    if (result.outcome === 'signerMismatch') {
      throw new OMSWalletSessionError({ operation, message: noSessionMessage });
    }
    if (result.outcome === 'unavailable' && same) throw toOMSWalletError(result.error, operation);
    if (same && (await this.expire(at))) return;
    // Server-reported and local expiry share one shape: the WaaS error is kept only as `cause`.
    throw expired(result.outcome === 'ended' ? { cause: result.error } : undefined);
  }

  /** Reads the session credential's expiry from WaaS. Concurrent callers share one request. */
  private refresh(at: Session): Promise<ReadResult> {
    if (at.read) return at.read;
    const read = this.requestRead(at);
    at.read = read;
    // Not chained, so callers resume as soon as the read settles.
    void read.finally(() => {
      at.read = undefined;
    });
    return read;
  }

  private async requestRead(at: Session): Promise<ReadResult> {
    let held: boolean;
    try {
      held = await this.holdsKey(at);
    } catch (error) {
      return this.current === at ? { outcome: 'unavailable', error } : { outcome: 'stale' };
    }
    if (this.current !== at) return { outcome: 'stale' };
    if (!held) {
      // The session cannot sign its requests any more: end it without asking WaaS.
      let expired = false;
      try {
        expired = await this.loseKey(at);
      } catch {
        // The session is left in memory even when storage or credential cleanup fails.
      }
      return expired
        ? { outcome: 'ended', error: new Error('Session key is gone') }
        : { outcome: 'signerMismatch' };
    }

    let expiresAt: unknown;
    try {
      expiresAt = (await this.readCredential(at)).credential?.expiresAt;
    } catch (error) {
      if (this.current !== at) return { outcome: 'stale' };
      // GetCredential involves no wallet, so `Unauthorized` (7207) means the credential was revoked.
      if (isCredentialEndedError(error) || isUnauthorizedError(error)) {
        // A guest that signed in again has a new expiry.
        return (await this.expire(at)) ? { outcome: 'refreshed' } : { outcome: 'ended', error };
      }
      return { outcome: 'unavailable', error };
    }

    if (this.current !== at) return { outcome: 'stale' };
    if (typeof expiresAt !== 'string' || !Number.isFinite(Date.parse(expiresAt))) {
      return {
        outcome: 'unavailable',
        error: new OMSWalletResponseError({ message: 'Credential expiry response is invalid' })
      };
    }
    this.applyExpiry(at, expiresAt);
    return { outcome: 'refreshed' };
  }

  /**
   * Stores a read expiry. Tabs signing with the same key share the record, and another one may have
   * activated another wallet in it, so only its expiry changes. A record of another sign-in, or a
   * missing one (signed out there), is not written. A failed write keeps the expiry in memory.
   */
  private applyExpiry(at: Session, expiresAt: string): void {
    try {
      const stored = this.store.load()?.record;
      if (stored && sameCredential(stored.signerCredentialId, at.signIn.signerCredentialId)) {
        this.store.write({ ...stored, expiresAt });
      }
    } catch {
      // The stored record keeps the old expiry.
    }
    at.hold({ ...at.signIn, expiresAt }, at.holding);
    at.readAt = Date.now();
    this.schedule(at);
    this.events.publish({ reason: 'expiryUpdated' });
  }

  private schedule(at: Session): void {
    clearTimeout(at.alarm);
    const expiresAtMs = Date.parse(at.signIn.expiresAt);
    if (!Number.isFinite(expiresAtMs)) return;
    const delayMs = Math.min(Math.max(0, expiresAtMs - Date.now()), MAX_TIMER_MS);
    at.alarm = unref(setTimeout(() => void this.ring(at), delayMs));
  }

  /**
   * At the local expiry, a session at its lifetime cap or a pending wallet selection ends; any other
   * is read from WaaS, which may have extended it.
   */
  private async ring(at: Session): Promise<void> {
    if (this.current !== at) return;
    if (!isExpired(at.signIn)) this.schedule(at);
    else if (!at.wallet || isPastLifetimeCap(at.signIn)) await this.expire(at);
    else this.readInForeground(at);
  }

  /**
   * Reads the expiry once the page is in the foreground, where reading counts as use: after a
   * restore, and when the local expiry passes. A read that cannot reach WaaS is retried with a
   * backoff (1 minute, doubling to 15), each time in the foreground, until a read succeeds or the
   * session ends. A session whose local expiry passed ends unless WaaS extended it.
   */
  private readInForeground(at: Session, retryMs = READ_RETRY_MIN_MS): void {
    // One read at a time: the restore and the alarm of a restored, locally expired session share it.
    if (at.readingInForeground) return;
    at.readingInForeground = true;
    whenInForeground(at.ended.signal, () => void this.readExpiry(at, retryMs));
  }

  private async readExpiry(at: Session, retryMs: number): Promise<void> {
    const { outcome } = await this.refresh(at);
    if (this.current !== at) return;
    if (outcome !== 'unavailable') {
      at.readingInForeground = false;
      // WaaS did not extend it, which makes the local expiry final.
      if (isExpired(at.signIn)) await this.expire(at);
      return;
    }
    const readBefore = at.readAt;
    const retry = () => {
      at.readingInForeground = false;
      // A wallet call may have read the expiry meanwhile.
      if (at.readAt === readBefore) {
        this.readInForeground(at, Math.min(retryMs * 2, READ_RETRY_MAX_MS));
      }
    };
    const timer = unref(setTimeout(retry, retryMs));
    at.ended.signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
  }

  /**
   * Follows the session other tabs store. Their sign-ins, sign-outs, wallet switches and expiry
   * reads write the shared record, which fires `storage` here. A session that ended on its own in
   * another tab only loses its key, so the page also checks when it becomes visible. Outside a
   * browser nothing is shared.
   */
  private listen(): void {
    const target = globalThis as {
      addEventListener?: (type: string, listener: (event: { key?: string | null }) => void) => void;
      document?: ForegroundDocument;
    };
    if (typeof target.addEventListener !== 'function') return;
    target.addEventListener('storage', (event) => {
      if (event.key === null || event.key === this.sessionKey) this.reconcile();
    });
    const doc = target.document;
    doc?.addEventListener?.('visibilitychange', () => {
      if (doc.visibilityState === 'visible') this.reconcile();
    });
  }

  /** Runs `reconcileOnce`, once more if triggered while it runs. */
  private reconcile(): void {
    if (this.reconciling) {
      this.reconcileAgain = true;
      return;
    }
    this.reconciling = true;
    void (async () => {
      do {
        this.reconcileAgain = false;
        try {
          await this.reconcileOnce();
        } catch {
          // Best effort: the next trigger or wallet call checks again.
        }
      } while (this.reconcileAgain);
      this.reconciling = false;
    })();
  }
}

/** The session a stored record holds. Its expiry is not read in this client yet. */
function restored({ version: _, scope: _scope, wallet, ...signIn }: StoredSessionRecord): Session {
  return new Session(signIn, { kind: 'wallet', wallet });
}

/** The WaaS error code of a failed response, or undefined when its body has none. */
async function waasErrorCode(response: Response): Promise<number | undefined> {
  try {
    const body = (await response.clone().json()) as { code?: unknown } | null;
    return typeof body?.code === 'number' ? body.code : undefined;
  } catch {
    return undefined;
  }
}

/** A timer that does not keep a Node process running. */
function unref(timer: ReturnType<typeof setTimeout>): ReturnType<typeof setTimeout> {
  (timer as { unref?: () => void }).unref?.();
  return timer;
}

/** The parts of a browser `Document` that the session uses. */
interface ForegroundDocument {
  visibilityState?: string;
  prerendering?: boolean;
  addEventListener?(type: string, listener: () => void): void;
  removeEventListener?(type: string, listener: () => void): void;
}

/**
 * Runs `action` now when the page is visible and not prerendering, or outside a browser (no
 * `document`); otherwise once, when both hold, unless `signal` aborts first.
 */
function whenInForeground(signal: AbortSignal, action: () => void): void {
  const doc = (globalThis as { document?: ForegroundDocument }).document;
  const isForeground = () => doc?.visibilityState === 'visible' && !doc.prerendering;
  if (!doc?.addEventListener || isForeground()) {
    action();
    return;
  }
  const stop = () => {
    doc.removeEventListener?.('visibilitychange', onChange);
    doc.removeEventListener?.('prerenderingchange', onChange);
  };
  const onChange = () => {
    if (!isForeground()) return;
    stop();
    action();
  };
  doc.addEventListener('visibilitychange', onChange);
  doc.addEventListener('prerenderingchange', onChange);
  signal.addEventListener('abort', stop, { once: true });
}
