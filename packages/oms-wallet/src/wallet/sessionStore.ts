import { isAddress } from 'viem';

import type { CredentialSigningAlgorithm } from '../credentialSigner.js';
import type { StorageManager } from '../storageManager.js';
import type { SessionStorageKeys } from '../utils/constants.js';
import type {
  OMSWalletOidcSessionAuthFlow,
  OMSWalletSessionAuth,
  WalletAccount
} from '../wallet.js';

import { OMSWalletStorageError } from '../errors.js';
import { WalletOperation } from '../operations.js';
import { WalletKeyOrigin, WalletType } from '../types/waas.js';

/**
 * The session's lifetime cap from sign-in: WaaS never extends the expiry past it. Undefined when
 * unknown (a sign-in response without a usable expiry).
 */
export interface SessionExpiryBounds {
  /** Sign-in plus the requested lifetime, epoch ms. */
  expiryCeilingMs: number;
}

/** The guest's wallet ID per wallet type, kept until `deleteGuestAccount` or an upgrade. */
export interface StoredGuestRecord {
  version: 1;
  scope: StoredSessionRecord['scope'];
  walletIds: Partial<Record<WalletType, string>>;
}

export interface StoredSessionRecord {
  version: 2;
  scope: {
    projectId: string;
    walletApiUrl: string;
    indexerGatewayUrl: string;
  };
  wallet: WalletAccount;
  expiresAt: string;
  auth: OMSWalletSessionAuth;
  signerCredentialId: string;
  signerKeyType: CredentialSigningAlgorithm;
  /**
   * `SessionExpiryBounds.expiryCeilingMs` as an ISO 8601 timestamp. Absent when unknown; a record
   * without it is discarded on load.
   */
  expiryCeiling?: string;
  /** `guest` when the session signs with the guest key: a guest's, or one upgraded from a guest. */
  signerSlot?: 'guest';
}

export interface LoadedSessionRecord {
  record: StoredSessionRecord;
  serialized: string;
}

/** The stored session and guest account of one project on one wallet API origin. */
export class SessionStore {
  private readonly storage: StorageManager;
  private readonly keys: SessionStorageKeys;
  /** The scope every record of this client is written with. */
  readonly scope: StoredSessionRecord['scope'];
  /** Whether a session that signs with the guest key can be restored. */
  private readonly acceptsGuestSlot: boolean;

  constructor(params: {
    storage: StorageManager;
    keys: SessionStorageKeys;
    scope: StoredSessionRecord['scope'];
    acceptsGuestSlot: boolean;
  }) {
    this.storage = params.storage;
    this.keys = params.keys;
    this.scope = params.scope;
    this.acceptsGuestSlot = params.acceptsGuestSlot;
  }

  /** The stored session as written, unparsed. */
  read(): string | null {
    return this.storage.get(this.keys.session);
  }

  load(): LoadedSessionRecord | undefined {
    const serialized = this.read();
    if (!serialized) return undefined;
    const record = this.parse(serialized);
    if (!record) {
      this.delete();
      return undefined;
    }
    return { serialized, record };
  }

  /**
   * Parses a stored session record of this client's scope. Undefined for an invalid record, a
   * version 1 record (SDK 0.3.x, which carries no wallet type: the user signs in again), another
   * scope's, or one without the expiry bounds (pre-release 0.4.0 builds).
   */
  parse(serialized: string): StoredSessionRecord | undefined {
    try {
      const parsed = JSON.parse(serialized) as Record<string, unknown>;
      const scope = parsed.scope as Record<string, unknown> | undefined;
      const auth = normalizeSessionAuth(parsed.auth);
      const signerCredentialId = parsed.signerCredentialId;
      const signerKeyType = parsed.signerKeyType;
      const wallet = parseStoredWalletAccount(parsed.wallet);
      if (
        parsed.version !== 2 ||
        !wallet ||
        typeof parsed.expiresAt !== 'string' ||
        typeof signerCredentialId !== 'string' ||
        !isCredentialSigningAlgorithm(signerKeyType) ||
        !scope ||
        (parsed.signerSlot !== undefined &&
          (parsed.signerSlot !== 'guest' || !this.acceptsGuestSlot)) ||
        typeof scope.projectId !== 'string' ||
        typeof scope.walletApiUrl !== 'string' ||
        typeof scope.indexerGatewayUrl !== 'string' ||
        !auth
      ) {
        return undefined;
      }

      const expectedScope = this.scope;
      if (
        scope.projectId !== expectedScope.projectId ||
        scope.walletApiUrl !== expectedScope.walletApiUrl ||
        scope.indexerGatewayUrl !== expectedScope.indexerGatewayUrl
      ) {
        return undefined;
      }

      const expiryBounds = storedSessionExpiryBounds(parsed);
      if (!expiryBounds) return undefined;
      return {
        version: 2,
        scope: expectedScope,
        wallet,
        expiresAt: parsed.expiresAt,
        auth,
        signerCredentialId,
        signerKeyType,
        expiryCeiling: new Date(expiryBounds.expiryCeilingMs).toISOString(),
        ...(parsed.signerSlot === 'guest' ? { signerSlot: 'guest' as const } : {})
      };
    } catch {
      return undefined;
    }
  }

  write(record: StoredSessionRecord): void {
    this.storage.set(this.keys.session, JSON.stringify(record));
  }

  delete(): void {
    this.storage.delete(this.keys.session);
  }

  loadGuest(): StoredGuestRecord | undefined {
    let serialized: string | null;
    try {
      serialized = this.storage.get(this.keys.guest);
    } catch (error) {
      // Not "no record": that would sign in without the guest's stored wallets.
      throw new OMSWalletStorageError({
        operation: WalletOperation.signInAsGuest,
        message: 'Guest account read failed',
        cause: error
      });
    }
    if (!serialized) return undefined;
    let parsed: unknown;
    try {
      parsed = JSON.parse(serialized);
    } catch {
      return undefined;
    }
    if (!parsed || typeof parsed !== 'object') return undefined;
    const record = parsed as Record<string, unknown>;
    const scope = record.scope as Record<string, unknown> | undefined;
    const expectedScope = this.scope;
    if (
      record.version !== 1 ||
      !scope ||
      scope.projectId !== expectedScope.projectId ||
      scope.walletApiUrl !== expectedScope.walletApiUrl ||
      scope.indexerGatewayUrl !== expectedScope.indexerGatewayUrl ||
      !record.walletIds ||
      typeof record.walletIds !== 'object'
    ) {
      return undefined;
    }
    const walletIds: Partial<Record<WalletType, string>> = {};
    for (const type of Object.values(WalletType)) {
      const walletId = (record.walletIds as Record<string, unknown>)[type];
      if (typeof walletId === 'string' && walletId !== '') walletIds[type] = walletId;
    }
    return { version: 1, scope: expectedScope, walletIds };
  }

  saveGuest(walletIds: StoredGuestRecord['walletIds'], operation: WalletOperation): void {
    const stored: StoredGuestRecord = { version: 1, scope: this.scope, walletIds };
    try {
      this.storage.set(this.keys.guest, JSON.stringify(stored));
    } catch (error) {
      throw new OMSWalletStorageError({
        operation,
        message: 'Guest account persistence failed',
        cause: error
      });
    }
  }

  deleteGuest(): void {
    this.storage.delete(this.keys.guest);
  }
}

/** Reads the lifetime cap of a stored session record; undefined when absent or invalid. */
export function storedSessionExpiryBounds(record: {
  expiryCeiling?: unknown;
}): SessionExpiryBounds | undefined {
  if (typeof record.expiryCeiling !== 'string') return undefined;
  const expiryCeilingMs = Date.parse(record.expiryCeiling);
  return Number.isFinite(expiryCeilingMs) ? { expiryCeilingMs } : undefined;
}

function parseStoredWalletAccount(value: unknown): WalletAccount | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const wallet = value as Record<string, unknown>;
  if (
    typeof wallet.id !== 'string' ||
    !wallet.id ||
    typeof wallet.address !== 'string' ||
    !wallet.address ||
    !isWalletType(wallet.type) ||
    !isWalletKeyOrigin(wallet.keyOrigin) ||
    (wallet.reference !== undefined && typeof wallet.reference !== 'string')
  ) {
    return undefined;
  }
  if (wallet.type === WalletType.Ethereum && !isAddress(wallet.address, { strict: false })) {
    return undefined;
  }
  return {
    id: wallet.id,
    type: wallet.type,
    address: wallet.address,
    ...(wallet.reference === undefined ? {} : { reference: wallet.reference }),
    keyOrigin: wallet.keyOrigin
  } as WalletAccount;
}

function isWalletKeyOrigin(value: unknown): value is WalletKeyOrigin {
  return (
    typeof value === 'string' && Object.values(WalletKeyOrigin).includes(value as WalletKeyOrigin)
  );
}

function normalizeSessionAuth(value: unknown): OMSWalletSessionAuth | undefined {
  if (!value || typeof value !== 'object') return undefined;

  const auth = value as Record<string, unknown>;
  if (auth.type === 'email' && typeof auth.email === 'string') {
    return {
      type: 'email',
      email: auth.email
    };
  }

  if (auth.type === 'oidc' && typeof auth.issuer === 'string' && isSessionAuthFlow(auth.flow)) {
    return {
      type: 'oidc',
      flow: auth.flow,
      issuer: auth.issuer,
      provider: typeof auth.provider === 'string' ? auth.provider : undefined,
      providerLabel: typeof auth.providerLabel === 'string' ? auth.providerLabel : undefined,
      email: typeof auth.email === 'string' ? auth.email : undefined
    };
  }

  if (auth.type === 'guest') return { type: 'guest', email: undefined };

  if (auth.type === 'oauth2' && typeof auth.issuer === 'string') {
    return {
      type: 'oauth2',
      issuer: auth.issuer,
      provider: typeof auth.provider === 'string' ? auth.provider : undefined,
      providerLabel: typeof auth.providerLabel === 'string' ? auth.providerLabel : undefined,
      email: typeof auth.email === 'string' ? auth.email : undefined
    };
  }

  return undefined;
}

function isSessionAuthFlow(value: unknown): value is OMSWalletOidcSessionAuthFlow {
  return value === 'redirect' || value === 'id-token';
}

export function isWalletType(value: unknown): value is WalletType {
  return typeof value === 'string' && Object.values(WalletType).includes(value as WalletType);
}

export function isCredentialSigningAlgorithm(value: unknown): value is CredentialSigningAlgorithm {
  return value === 'ecdsa-p256-sha256' || value === 'ecdsa-p256k-eip191';
}
