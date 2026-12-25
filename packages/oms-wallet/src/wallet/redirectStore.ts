import type { CredentialSigningAlgorithm } from '../credentialSigner.js';
import type { StorageManager } from '../storageManager.js';
import type { OidcAuthMode, WalletType } from '../types/waas.js';
import type { WalletSelectionBehavior } from '../wallet.js';

import { OMSWalletStorageError } from '../errors.js';
import { WalletOperation } from '../operations.js';
import { SessionStorageManager } from '../storageManager.js';
import { AuthMode } from '../types/waas.js';
import { isCredentialSigningAlgorithm, isWalletType } from './sessionStore.js';

export interface PendingOidcRedirectAuth {
  verifier: string;
  nonce: string;
  authMode: OidcAuthMode;
  /** Absent for `oidc`. */
  identityType?: 'oauth2';
  /** Set when the redirect links an account to these wallets instead of signing in. */
  linkWalletIds?: string[];
  provider?: string;
  providerLabel?: string;
  walletType: WalletType;
  walletSelection?: WalletSelectionBehavior;
  sessionLifetimeSeconds?: number;
  signerCredentialId: string;
  signerKeyType: CredentialSigningAlgorithm;
  expectedCallbackUri: string;
  issuer: string;
  projectId: string;
  consumed?: boolean;
}

/** The pending OIDC redirect of one client, kept from the start of a redirect to its callback. */
export class RedirectStore {
  private readonly storage: StorageManager | undefined;
  private readonly key: string;

  constructor(storage: StorageManager | undefined, key: string) {
    this.storage = storage;
    this.key = key;
  }

  /** Throws without a storage, so that a redirect fails before it starts. */
  requireStorage(): StorageManager {
    if (!this.storage) {
      throw new Error('OIDC redirect auth requires redirectAuthStorage or browser sessionStorage');
    }
    return this.storage;
  }

  save(pending: PendingOidcRedirectAuth): void {
    try {
      this.requireStorage().set(this.key, JSON.stringify(pending));
    } catch (error) {
      throw new OMSWalletStorageError({
        operation: WalletOperation.startOidcRedirectAuth,
        message: 'OIDC redirect auth state persistence failed',
        cause: error
      });
    }
  }

  load(): PendingOidcRedirectAuth {
    const stored = this.requireStorage().get(this.key);
    if (!stored) {
      throw new Error('No pending OIDC redirect auth found');
    }

    try {
      const parsed = JSON.parse(stored) as Partial<PendingOidcRedirectAuth>;
      const signerKeyType = parsed.signerKeyType;
      if (
        typeof parsed.verifier !== 'string' ||
        typeof parsed.nonce !== 'string' ||
        !isOidcAuthMode(parsed.authMode) ||
        !isWalletType(parsed.walletType) ||
        typeof parsed.signerCredentialId !== 'string' ||
        !isCredentialSigningAlgorithm(signerKeyType) ||
        typeof parsed.expectedCallbackUri !== 'string' ||
        typeof parsed.issuer !== 'string' ||
        typeof parsed.projectId !== 'string' ||
        (parsed.consumed !== undefined && typeof parsed.consumed !== 'boolean') ||
        (parsed.identityType !== undefined && parsed.identityType !== 'oauth2') ||
        (parsed.linkWalletIds !== undefined &&
          (!Array.isArray(parsed.linkWalletIds) ||
            parsed.linkWalletIds.length === 0 ||
            !parsed.linkWalletIds.every((id) => typeof id === 'string' && id.length > 0)))
      ) {
        throw new Error('Pending OIDC redirect auth is invalid');
      }

      return {
        verifier: parsed.verifier,
        nonce: parsed.nonce,
        authMode: parsed.authMode,
        ...(parsed.identityType === 'oauth2' ? { identityType: 'oauth2' as const } : {}),
        ...(parsed.linkWalletIds ? { linkWalletIds: [...parsed.linkWalletIds] } : {}),
        provider: typeof parsed.provider === 'string' ? parsed.provider : undefined,
        providerLabel: typeof parsed.providerLabel === 'string' ? parsed.providerLabel : undefined,
        walletType: parsed.walletType,
        walletSelection: isWalletSelectionBehavior(parsed.walletSelection)
          ? parsed.walletSelection
          : undefined,
        sessionLifetimeSeconds:
          typeof parsed.sessionLifetimeSeconds === 'number'
            ? parsed.sessionLifetimeSeconds
            : undefined,
        signerCredentialId: parsed.signerCredentialId,
        signerKeyType,
        expectedCallbackUri: parsed.expectedCallbackUri,
        issuer: parsed.issuer,
        projectId: parsed.projectId,
        consumed: parsed.consumed
      };
    } catch (error) {
      throw new Error('Pending OIDC redirect auth is invalid', { cause: error });
    }
  }

  markConsumed(pending: PendingOidcRedirectAuth): void {
    try {
      this.requireStorage().set(this.key, JSON.stringify({ ...pending, consumed: true }));
    } catch (error) {
      throw new OMSWalletStorageError({
        operation: WalletOperation.completeOidcRedirectAuth,
        message: 'OIDC redirect auth state consumption failed',
        cause: error
      });
    }
  }

  clear(): void {
    this.storage?.delete(this.key);
  }

  /** Removes the redirect a completion redeemed, unless a newer start has replaced it. */
  clearConsumed({ nonce }: PendingOidcRedirectAuth): void {
    if (this.load().nonce === nonce) {
      this.clear();
    }
  }
}

export function defaultRedirectAuthStorage(): StorageManager | undefined {
  return SessionStorageManager.isAvailable() ? new SessionStorageManager() : undefined;
}

function isOidcAuthMode(value: unknown): value is OidcAuthMode {
  return value === AuthMode.AuthCode || value === AuthMode.AuthCodePKCE;
}

function isWalletSelectionBehavior(value: unknown): value is WalletSelectionBehavior {
  return value === 'automatic' || value === 'manual';
}
