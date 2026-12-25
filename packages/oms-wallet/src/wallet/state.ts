import type { CredentialSigner } from '../credentialSigner.js';
import type { CompleteAuthResponse, IdentityType } from '../generated/waas.gen.js';
import type { WalletType } from '../types/waas.js';
import type {
  CompleteEmailAuthResult,
  OMSWalletExpiredSession,
  OMSWalletSession,
  PendingWalletSelection,
  WalletAccount,
  WalletSelectionBehavior
} from '../wallet.js';
import type { Method } from './proofs.js';
import type { StoredSessionRecord } from './sessionStore.js';

/** Which signing key a sign-in uses. */
export type KeySlot = 'main' | 'guest';

/** What one sign-in produced, as its stored record holds it. Replaced whole, never edited. */
export type SignIn = Omit<StoredSessionRecord, 'version' | 'scope' | 'wallet'>;

export type Holding =
  | { readonly kind: 'wallet'; readonly wallet: WalletAccount }
  /** A manual wallet selection is pending; `busy` while one of its actions runs. */
  | { readonly kind: 'offer'; readonly walletType: WalletType; busy: boolean };

/** How a state was left. `replaced`: another tab's sign-in or sign-out took over. */
export type EndReason = 'signOut' | 'expired' | 'keyLost' | 'replaced';

export interface EmailAuthCompletionParams {
  code: string;
  walletType: WalletType;
  walletSelection: WalletSelectionBehavior;
}

/** A verifier WaaS committed for an emailed code. */
export interface EmailCode {
  method: Method;
  verifier: string;
  challenge: string;
}

/** An email sign-in waiting for its code. */
export interface EmailAttempt extends EmailCode {
  sessionLifetimeSeconds: number;
  /** WaaS accepted the code. */
  spent?: boolean;
  completion?: {
    params: EmailAuthCompletionParams;
    promise: Promise<CompleteEmailAuthResult | PendingWalletSelection>;
  };
}

/** An email link waiting for its code. */
export interface EmailLinkAttempt extends EmailCode {
  walletIds: string[];
}

/** When a `CompleteAuth` request was sent (epoch ms) and the session lifetime it requested. */
export interface CompleteAuthSent {
  /** The key that signs the request: the one the sign-in it makes is recorded under. */
  signerCredentialId: string;
  sentAt: number;
  lifetimeSeconds: number;
}

/** The parts of a sign-in response that a session keeps. */
export type LinkedSignIn = Pick<CompleteAuthResponse, 'identity' | 'email' | 'credential'>;

/** A guest upgrade sent to WaaS whose outcome is not known yet. */
export interface UnsettledUpgrade {
  identityType: IdentityType;
  verifier: string;
  sent: CompleteAuthSent;
  describe: Method['describe'];
}

/** Signed out, or a sign-in in progress; each sign-in start makes a new one. */
export class Idle {
  end?: EndReason;
  emailCode?: EmailAttempt;

  constructor(
    public slot: KeySlot = 'main',
    /** Aborted when the state is left: requests made for it and not yet sent are dropped. */
    readonly ended = new AbortController()
  ) {}
}

/**
 * One sign-in. Its identity answers whether an operation's session is still the client's, and what
 * belongs to the session lives on it, so leaving it drops everything.
 */
export class Session {
  signIn!: SignIn;
  holding!: Holding;
  /** What `OMSWallet.session` returns: the same object until it changes. */
  view!: OMSWalletSession;
  end?: EndReason;
  /** WaaS answered that it no longer accepts this session's credential. */
  rejected = false;
  alarm?: ReturnType<typeof setTimeout>;
  /** Whether an expiry read is waiting for the foreground, in flight, or waiting to retry. */
  readingInForeground = false;
  /** The expiry read in flight, shared by its callers. */
  read?: Promise<ReadResult>;
  /**
   * When the expiry was last read from WaaS in this client, in epoch ms: the send time of the
   * sign-in `CompleteAuth`, or the completion of a `GetCredential`. Unset after a restore.
   */
  readAt?: number;
  /** A guest's silent sign-in in flight. */
  renewal?: Promise<boolean>;
  upgrade?: UnsettledUpgrade;
  emailLink?: EmailLinkAttempt;

  constructor(
    signIn: SignIn,
    holding: Holding,
    readonly ended = new AbortController()
  ) {
    this.hold(signIn, holding);
  }

  get slot(): KeySlot {
    return this.signIn.signerSlot ?? 'main';
  }

  /** The active wallet; undefined while a selection is pending. */
  get wallet(): WalletAccount | undefined {
    return this.holding.kind === 'wallet' ? this.holding.wallet : undefined;
  }

  hold(signIn: SignIn, holding: Holding): void {
    const { expiresAt, auth } = signIn;
    if (
      !this.view ||
      this.view.expiresAt !== expiresAt ||
      !isSameFlatRecord(this.view.auth, auth)
    ) {
      this.view = Object.freeze({ expiresAt, auth: Object.freeze({ ...auth }) });
    }
    this.signIn = signIn;
    if (holding.kind !== 'wallet') {
      this.holding = holding;
    } else if (
      // Unset on the first hold.
      this.holding?.kind !== 'wallet' ||
      !isSameFlatRecord(this.holding.wallet, holding.wallet)
    ) {
      this.holding = { kind: 'wallet', wallet: Object.freeze({ ...holding.wallet }) };
    }
  }
}

export type State = Idle | Session;

/**
 * Result of reading the session credential's current expiry from WaaS. `ended`: WaaS no longer
 * accepts the credential and the session was ended. `unavailable`: the request failed and the
 * session is unchanged. `stale`: the session changed while the request was in flight, so the result
 * was not applied. `signerMismatch`: the signer no longer holds the session's key, so the session
 * was cleared without a request.
 */
export type ReadResult =
  | { outcome: 'refreshed' | 'stale' | 'signerMismatch' }
  | { outcome: 'ended' | 'unavailable'; error: unknown };

export function isExpired({ expiresAt }: { expiresAt: string }): boolean {
  const expiresAtMs = Date.parse(expiresAt);
  return Number.isFinite(expiresAtMs) && expiresAtMs <= Date.now();
}

/**
 * Whether the session's lifetime cap has passed. WaaS never extends a session past it, so the session
 * has ended without asking.
 */
export function isPastLifetimeCap({ expiryCeiling }: { expiryCeiling?: string }): boolean {
  return Date.now() >= Date.parse(expiryCeiling ?? '');
}

/**
 * The lifetime cap of a sign-in: at least the send time plus the requested lifetime (the server's
 * clock can only put it later), and never before the expiry WaaS reported. It can be earlier than
 * WaaS's by the request's latency. Undefined when the expiry is not after the send time.
 */
export function lifetimeCap(expiresAt: string, sent: CompleteAuthSent): string | undefined {
  const expiresAtMs = Date.parse(expiresAt);
  if (!Number.isFinite(expiresAtMs) || expiresAtMs <= sent.sentAt) return undefined;
  return new Date(Math.max(sent.sentAt + sent.lifetimeSeconds * 1000, expiresAtMs)).toISOString();
}

export function sameCredential(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

/**
 * Whether `signer` still holds `key`, holds no key at all, or holds another one. A custom signer may
 * report no credential ID: that is not the key. Errors from the signer propagate.
 */
export async function keyState(
  signer: CredentialSigner,
  key: { signerCredentialId: string; signerKeyType: string }
): Promise<'held' | 'absent' | 'other'> {
  if (signer.hasCredential && !(await signer.hasCredential())) return 'absent';
  const credentialId: unknown = await signer.credentialId();
  return typeof credentialId === 'string' &&
    sameCredential(credentialId, key.signerCredentialId) &&
    signer.signingAlgorithm === key.signerKeyType
    ? 'held'
    : 'other';
}

export function expiredSessionOf(
  { expiresAt, auth }: SignIn,
  wallet: WalletAccount | undefined,
  expiredAt: string
): OMSWalletExpiredSession {
  return Object.freeze({
    wallet: wallet && Object.freeze({ ...wallet }),
    session: Object.freeze({ expiresAt, auth: Object.freeze({ ...auth }) }),
    expiredAt
  });
}

/** Whether two records with only primitive fields hold the same values. */
export function isSameFlatRecord(a: object, b: object): boolean {
  const aEntries = Object.entries(a).filter(([, value]) => value !== undefined);
  const bRecord = b as Record<string, unknown>;
  return (
    aEntries.length === Object.values(b).filter((value) => value !== undefined).length &&
    aEntries.every(([key, value]) => bRecord[key] === value)
  );
}
