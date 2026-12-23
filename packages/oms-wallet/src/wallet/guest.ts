import type { CredentialSigner } from '../credentialSigner.js';
import type { Account, CompleteAuthResponse } from '../generated/waas.gen.js';
import type {
  OMSWalletSessionAuth,
  SignInAsGuestParams,
  WalletAccount,
  WalletActivationResult
} from '../wallet.js';
import type { WaasApi } from './api.js';
import type { WalletCalls } from './calls.js';
import type { Method } from './proofs.js';
import type { Sessions } from './sessions.js';
import type { SessionStore } from './sessionStore.js';
import type { CompleteAuthSent, State } from './state.js';
import type { Wallets } from './wallets.js';

import {
  isCredentialEndedError,
  isOMSWalletError,
  isOutcomeUnknown,
  OMSWalletSessionError,
  OMSWalletStorageError,
  OMSWalletValidationError,
  toOMSWalletError
} from '../errors.js';
import { IdentityType } from '../generated/waas.gen.js';
import { isWalletNotFoundCode } from '../internal/protocol/waasErrors.js';
import { WalletOperation } from '../operations.js';
import { inTurn, wasRequestSent } from '../signedFetch.js';
import { WalletType } from '../types/waas.js';
import { invalidResponseError } from '../utils/invalidResponse.js';
import { DEFAULT_SESSION_LIFETIME_SECONDS } from '../wallet.js';
import { commit, guestMethod, prove, signInOf } from './proofs.js';
import { Session, sameCredential } from './state.js';

/**
 * A guest's sign-in with a device key of its own, the silent sign-ins that keep it, and its upgrade
 * to an account. A guest never gets a replacement wallet: its funds are in the one it has.
 */
export class Guest {
  /** The last guest sign-in asked for: an earlier one still waiting for its turn gives way to it. */
  private lastAsked?: object;
  /** The state the last guest sign-in left the client in: what the next one may replace. */
  private lastLeft?: State;

  constructor(
    private readonly api: WaasApi,
    private readonly sessions: Sessions,
    private readonly wallets: Wallets,
    private readonly calls: WalletCalls,
    private readonly store: SessionStore,
    /** Undefined for a custom signer without one. */
    private readonly signer: CredentialSigner | undefined,
    private readonly lockName: string
  ) {}

  signIn(params: SignInAsGuestParams): Promise<WalletActivationResult> {
    const operation = WalletOperation.signInAsGuest;
    const asked = (this.lastAsked = {});
    const calledIn = this.sessions.current;
    return this.sessions.run(operation, async () => {
      const { signer } = this;
      if (!signer) {
        throw new OMSWalletValidationError({
          operation,
          message: 'Guest sign-in with a custom credentialSigner requires guestCredentialSigner'
        });
      }
      const walletType = params.walletType ?? WalletType.Ethereum;
      // In turn with guest links: a new sign-in must not replace the session one is upgrading.
      return this.inTurn(async () => {
        const { current } = this.sessions;
        // A sign-out or another sign-in asked for while this one waited wins.
        if (asked !== this.lastAsked || (current !== calledIn && current !== this.lastLeft)) {
          throw new OMSWalletSessionError({
            operation,
            message: 'Wallet session changed while auth was in flight'
          });
        }
        return this.signInNow(signer, walletType, operation);
      });
    });
  }

  private async signInNow(
    signer: CredentialSigner,
    walletType: WalletType,
    operation: WalletOperation
  ): Promise<WalletActivationResult> {
    const at = await this.sessions.begin(operation, 'guest');
    try {
      // Its stored key may be gone since this page loaded it: an upgraded guest signed out, here or
      // in another tab. The signer then fails once, and creates the next key when asked again.
      await signer.credentialId().catch(() => signer.credentialId());
      const record = this.store.loadGuest();
      const { response, sent, auth } = await this.authenticate(at, operation);
      this.sessions.requireCurrent(at, operation);
      const storedWalletId = record?.walletIds[walletType];
      let wallet: WalletAccount;
      if (storedWalletId) {
        // Never a new wallet in its place: the guest's funds are in this one.
        wallet = await this.wallets.use(at, storedWalletId).catch((error: unknown) => {
          // Any other failure says nothing about the key: the app can retry the sign-in.
          throw isWalletNotFoundError(error) ? guestWalletUnreachable(error, operation) : error;
        });
      } else {
        const owned = (await this.wallets.listFrom(at, response)).find(
          (candidate) => candidate.type === walletType
        );
        wallet = owned
          ? await this.wallets.use(at, owned.id)
          : await this.wallets.create(at, walletType);
      }
      this.sessions.requireCurrent(at, operation);
      this.store.saveGuest({ ...record?.walletIds, [walletType]: wallet.id }, operation);
      const signIn = signInOf(signer, at.slot, response, sent, auth);
      this.lastLeft = this.sessions.install(
        at,
        signIn,
        { kind: 'wallet', wallet },
        sent.sentAt,
        operation
      );
      return { wallet: { ...wallet } };
    } catch (error) {
      if (this.sessions.current === at) {
        at.slot = 'main';
        this.lastLeft = at;
      }
      throw error;
    }
  }

  delete(): Promise<void> {
    const operation = WalletOperation.deleteGuestAccount;
    // A guest sign-in still waiting for its turn must not make a new guest afterwards.
    this.lastAsked = undefined;
    return this.sessions.run(operation, async (at) => {
      // A guest session, or a guest sign-in still running. An account's sign-in is left alone.
      const isGuest =
        at instanceof Session && at.wallet ? at.signIn.auth.type === 'guest' : at.slot === 'guest';
      if (isGuest) await this.sessions.end(at, 'signOut', { operation });
      try {
        // An upgraded guest's key signs the linked account's session; it goes when that session ends.
        if (this.sessions.current.slot !== 'guest') await this.signer?.clear?.();
        this.store.deleteGuest();
      } catch (error) {
        throw new OMSWalletStorageError({
          operation,
          message: 'Guest account cleanup failed',
          cause: error
        });
      }
    });
  }

  /**
   * Signs in with the guest key. The key signs in again whenever the credential ends, so a guest
   * always gets the default lifetime.
   */
  private async authenticate(at: State, operation: WalletOperation) {
    const { verifier } = await commit(this.api, at, guestMethod, { metadata: {} });
    this.sessions.requireCurrent(at, operation);
    const proof = { verifier, answer: '' };
    return prove(
      this.api,
      this.sessions.signer(at.slot),
      at,
      guestMethod,
      proof,
      DEFAULT_SESSION_LIFETIME_SECONDS
    );
  }

  /**
   * Signs the guest in again with its key and binds the active wallet to the new sign-in. With
   * `bindOwnedWallets`, it first binds every other wallet the guest owns. Returns the IDs bound.
   * Call it inside `inTurn`.
   */
  private async refreshGuestSession(
    at: Session,
    operation: WalletOperation,
    bindOwnedWallets: boolean
  ): Promise<string[]> {
    const activeWalletId = at.wallet!.id;
    const { response, sent, auth } = await this.authenticate(at, operation);
    this.sessions.requireCurrent(at, operation);
    const bound: string[] = [];
    if (bindOwnedWallets) {
      const owned = await this.wallets.listFrom(at, response);
      this.sessions.requireCurrent(at, operation);
      for (const walletId of new Set(owned.map((wallet) => wallet.id))) {
        if (walletId === activeWalletId) continue;
        try {
          await this.wallets.use(at, walletId);
          bound.push(walletId);
        } catch (error) {
          // Linked to another account since. Any other failure fails the link: a wallet left out
          // of it would stay with the guest key alone, which goes when the upgraded session ends.
          if (!isWalletNotFoundError(error)) throw error;
        }
      }
    }
    const signer = this.sessions.signer(at.slot);
    const signIn = signInOf(signer, at.slot, response, sent, auth);
    let walletId: string;
    let wallet: WalletAccount;
    do {
      // The app may switch wallets meanwhile: the one active at the end is bound and kept.
      walletId = at.wallet!.id;
      wallet = await this.wallets.use(at, walletId).catch((error: unknown) => {
        throw isWalletNotFoundError(error) ? guestWalletUnreachable(error, operation) : error;
      });
      this.sessions.requireCurrent(at, operation);
    } while (walletId !== at.wallet!.id);
    this.sessions.update(at, { signIn, wallet, sentAt: sent.sentAt }, operation, {
      reason: 'expiryUpdated'
    });
    return [...new Set([...bound, activeWalletId, walletId])];
  }

  /**
   * Keeps a guest session going past its credential's end by signing in again with the guest key.
   * Resolves whether the session continues.
   */
  renew(at: Session): Promise<boolean> {
    if (
      at.signIn.auth.type !== 'guest' ||
      at.slot !== 'guest' ||
      !at.wallet ||
      this.sessions.current !== at
    ) {
      return Promise.resolve(false);
    }
    if (!at.renewal) {
      // Tabs share the guest key: one signs in again, the others adopt its stored session.
      const signInAgain = async () => {
        if (this.sessions.current !== at) return false;
        // An upgrade that finished first leaves a fresh account session.
        if (at.signIn.auth.type !== 'guest') return true;
        // A key that is gone would sign in as a new guest, who cannot reach this wallet.
        if (!(await this.sessions.holdsKey(at))) return false;
        // Signed out in another tab: follow that instead of signing in again.
        if (!this.store.read()) {
          await this.sessions.reconcileOnce();
          return false;
        }
        if (this.adopt(at)) return true;
        // An upgrade whose answer was lost may have moved the key to the account.
        if (at.upgrade) {
          try {
            if (await this.settleUpgrade(at, WalletOperation.signInAsGuest)) return true;
          } catch (error) {
            // The upgrade stands even when the wallet could not be bound after it.
            if (at.signIn.auth.type !== 'guest') return true;
            // Without an answer the guest is not signed in again. An upgraded key has a fresh
            // credential, so one WaaS says has ended is still the guest's.
            if (!isCredentialEndedError(error)) throw error;
            at.upgrade = undefined;
          }
        }
        await this.refreshGuestSession(at, WalletOperation.signInAsGuest, false);
        return true;
      };
      const attempt = this.inTurn(signInAgain).catch(() => false);
      at.renewal = attempt;
      void attempt.finally(() => {
        if (at.renewal === attempt) at.renewal = undefined;
      });
    }
    return at.renewal;
  }

  /**
   * Takes what another tab stored for this key: a later guest sign-in, or the account it upgraded
   * the guest to, which signing the guest in again would take the key back from.
   */
  private adopt(at: Session): boolean {
    const stored = this.store.load()?.record;
    if (
      !stored ||
      this.sessions.current !== at ||
      stored.signerSlot !== 'guest' ||
      !sameCredential(stored.signerCredentialId, at.signIn.signerCredentialId) ||
      !(Date.parse(stored.expiresAt) > Date.now())
    ) {
      return false;
    }
    const isSameGuest =
      stored.wallet.id === at.wallet?.id &&
      Date.parse(stored.expiresAt) > Date.parse(at.signIn.expiresAt);
    if (stored.auth.type === 'guest' && !isSameGuest) return false;
    at.readAt = Date.now();
    this.sessions.follow(at, stored);
    return true;
  }

  /**
   * The wallets a link adds the account to: `walletId`, the wallet the link was called for, or for a
   * guest every guest wallet, after signing in again so the link passes the step-up check.
   */
  async linkWalletIds(
    at: Session,
    walletId: string | undefined,
    operation: WalletOperation
  ): Promise<string[]> {
    const callWalletId = this.calls.requireCurrent(at, walletId, operation);
    if (at.signIn.auth.type !== 'guest') return [callWalletId];
    return this.inTurn(async () => {
      this.sessions.requireCurrent(at, operation);
      if (at.upgrade) await this.settleUpgrade(at, operation);
      if (at.signIn.auth.type !== 'guest')
        return [this.calls.requireCurrent(at, walletId, operation)];
      return this.refreshGuestSession(at, operation, true);
    });
  }

  /**
   * Runs `action` once no other guest sign-in, guest link or guest wallet request is running, in
   * this tab or another.
   */
  private inTurn<T>(action: () => Promise<T>): Promise<T> {
    return inTurn(this.lockName, undefined, action);
  }

  /**
   * Upgrades a guest session to the proven account, which replaces the guest on its wallets; the
   * guest key keeps signing the session. Resolves `false` when the session is no guest's, so the
   * account is only linked.
   */
  async upgrade(
    at: Session,
    method: Method,
    proof: { verifier: string; answer: string },
    operation: WalletOperation
  ): Promise<boolean> {
    if (at.signIn.auth.type !== 'guest') return false;
    return this.inTurn(async () => {
      this.sessions.requireCurrent(at, operation);
      const unsettled = at.upgrade;
      if (unsettled && (await this.settleUpgrade(at, operation))) {
        return unsettled.verifier === proof.verifier;
      }
      if (at.signIn.auth.type !== 'guest') return false;
      await this.linkAndSwitch(at, method, proof, operation);
      return true;
    });
  }

  /** Moves the guest's wallets, session and key to the verified account. */
  private async linkAndSwitch(
    at: Session,
    method: Method,
    proof: { verifier: string; answer: string },
    operation: WalletOperation
  ): Promise<void> {
    const { identityType, authMode, describe } = method;
    const lifetimeSeconds = DEFAULT_SESSION_LIFETIME_SECONDS;
    // Listed now, not when the link started: the guest may have made wallets since. The new sign-in
    // also passes the step-up check.
    const walletIds = await this.refreshGuestSession(at, operation, true);
    const { signerCredentialId } = at.signIn;
    const sent = { sentAt: Date.now(), lifetimeSeconds, signerCredentialId };
    const signal = new AbortController().signal;
    at.upgrade = { identityType, verifier: proof.verifier, sent, describe };
    let response: CompleteAuthResponse;
    try {
      response = await this.api
        .auth(at)
        .linkAndSwitchAccount(
          { identityType, authMode, ...proof, walletIds, lifetime: lifetimeSeconds },
          undefined,
          signal
        );
    } catch (error) {
      const sdkError = toOMSWalletError(error, operation);
      if (this.sessions.current !== at) throw error;
      // A commitment an earlier attempt already used may have been used by an upgrade.
      const unknown =
        sdkError.code === 'OMS_AUTH_COMMITMENT_CONSUMED' || isOutcomeUnknown(sdkError);
      if (!wasRequestSent(signal) || !unknown) {
        at.upgrade = undefined;
        throw error;
      }
      // An answer that failed attestation fails the call; the next attempt asks WaaS again.
      if (sdkError.code === 'OMS_ATTESTATION_VERIFICATION_FAILED') throw error;
      if (await this.settleUpgrade(at, operation).catch(() => false)) return;
      throw error;
    }
    this.sessions.requireCurrent(at, operation);
    await this.finishUpgrade(at, response, sent, describe(response), operation, false);
  }

  /**
   * Asks WaaS whose key signs this session, after an upgrade whose answer was lost, and finishes the
   * upgrade if it is the account's. Resolves whether it is. The requests are attested like the
   * upgrade itself: believing a false answer would end with the guest key deleted.
   */
  private async settleUpgrade(at: Session, operation: WalletOperation): Promise<boolean> {
    const unsettled = at.upgrade!;
    const client = this.api.auth(at);
    const walletId = at.wallet!.id;
    await client.useWallet({ walletId });
    let caller: Account | undefined;
    let cursor: string | undefined;
    do {
      const page = await client.listAccounts({
        walletId,
        ...(cursor ? { page: { cursor } } : {})
      });
      caller = page.accounts?.find((account) => account.isCaller);
      cursor = page.page?.cursor || undefined;
    } while (!caller && cursor);
    this.sessions.requireCurrent(at, operation);
    if (caller?.identity?.type === IdentityType.Device) {
      at.upgrade = undefined;
      return false;
    }
    if (!caller || caller.identity?.type !== unsettled.identityType) {
      throw invalidResponseError('ListAccounts response does not name the linked account');
    }
    const { credential } = await client.getCredential();
    if (!credential || !Number.isFinite(Date.parse(credential.expiresAt))) {
      throw invalidResponseError('Credential expiry response is invalid');
    }
    this.sessions.requireCurrent(at, operation);
    const signIn = { identity: caller.identity, email: caller.email, credential };
    await this.finishUpgrade(
      at,
      signIn,
      unsettled.sent,
      unsettled.describe(signIn),
      operation,
      at.wallet!.id === walletId
    );
    return true;
  }

  /** Makes the session the account's. WaaS has switched the key, so nothing here undoes that. */
  private async finishUpgrade(
    at: Session,
    response: Pick<CompleteAuthResponse, 'credential'>,
    sent: CompleteAuthSent,
    auth: OMSWalletSessionAuth,
    operation: WalletOperation,
    walletBound: boolean
  ): Promise<void> {
    const signer = this.sessions.signer(at.slot);
    const signIn = signInOf(signer, at.slot, response, sent, auth);
    this.sessions.requireCurrent(at, operation);
    // Stored before the wallet is bound, so a page closed now does not restore a guest.
    this.sessions.update(at, { signIn, wallet: at.wallet!, sentAt: sent.sentAt }, operation, null);
    at.upgrade = undefined;
    try {
      this.store.deleteGuest();
    } catch {
      // The upgrade stands; a stale guest record only points at wallets the key no longer reaches.
    }
    try {
      // The switch leaves the session's wallet bindings dormant.
      if (!walletBound) await this.bindWallet(at, operation);
    } finally {
      if (this.sessions.current === at) this.sessions.events.publish({ reason: 'signedIn' });
    }
  }

  private async bindWallet(at: Session, operation: WalletOperation): Promise<void> {
    for (let attempt = 0; ; attempt += 1) {
      try {
        await this.wallets.use(at, at.wallet!.id);
        return;
      } catch (error) {
        const sdkError = toOMSWalletError(error, operation);
        const waitMs = UPGRADE_BIND_BACKOFF_MS[attempt];
        if (!sdkError.retryable || waitMs === undefined) throw error;
        await new Promise((resolve) => setTimeout(resolve, waitMs));
        this.sessions.requireCurrent(at, operation);
      }
    }
  }
}

/** Waits before each resend of the `UseWallet` that ends a guest upgrade. */
const UPGRADE_BIND_BACKOFF_MS = [500, 1500];

function guestWalletUnreachable(cause: unknown, operation: WalletOperation): OMSWalletSessionError {
  return new OMSWalletSessionError({
    code: 'OMS_GUEST_WALLET_UNREACHABLE',
    operation,
    message:
      'The guest wallet is not reachable with this device key. If the guest was upgraded, sign in with the linked account; deleteGuestAccount starts a new guest.',
    cause
  });
}

/** Whether a raw WaaS error says the caller's identity owns no such wallet: 7300 or 7301. */
function isWalletNotFoundError(error: unknown): boolean {
  const code = (error as { code?: unknown } | undefined)?.code;
  return !isOMSWalletError(error) && typeof code === 'number' && isWalletNotFoundCode(code);
}
