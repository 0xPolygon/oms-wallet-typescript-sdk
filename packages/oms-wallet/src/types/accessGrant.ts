import type { Address } from 'viem';

import type { Network } from '../networks.js';
import type { OMSWalletIdentity } from './accounts.js';

export interface WalletCredential {
  credentialId: string;
  /**
   * The credential's expiry as reported when the credential was returned. The wallet service
   * extends it with use,
   * up to the lifetime requested at sign-in. Auth results carry the value from sign-in and are not
   * refreshed; the active session's current expiry is `wallet.session.expiresAt`.
   */
  expiresAt: string;
  isCaller: boolean;
  /**
   * The identity accountable for the entry: for a direct credential the identity that obtained
   * the binding, for a session the owner that authorized it. Absent on older entries.
   */
  identity?: OMSWalletIdentity;
}

export interface RemoteCredentialMetadata {
  appUrl: string;
  appName: string;
  appLogoUrl: string;
  custom: Readonly<Record<string, string>>;
}

/** How a constraint compares a value with the one it pins. */
export type SmartSessionRuleOperation = 'equal' | 'notEqual' | 'gte' | 'lte';

/** A constraint on one ABI parameter of a `contractCall` grant. */
export interface ContractCallParamConstraint {
  /** The parameter's name in `signature`. */
  name: string;
  /** Its ABI type: `address`, `bool`, `bytes32` or `uintN`. */
  type: string;
  operation: SmartSessionRuleOperation;
  /** Decimal for `uintN`, `0x` hex for `address` and `bytes32`, `true` or `false` for `bool`. */
  value: string;
  /** Sums the parameter over the session's calls instead of checking each call; `lte` only. */
  cumulative?: boolean;
}

/** A constraint on one field of an EIP-712 message signed under a `typedDataSign` grant. */
export interface TypedDataFieldConstraint {
  /** Dotted path into the message. */
  path: string;
  operation: SmartSessionRuleOperation;
  value: string;
  /** Sums the field over the grant's signatures (per window, with one); `lte` only. */
  cumulative?: boolean;
}

/**
 * The EIP-712 domain a `typedDataSign` grant pins. An omitted field means the domain has no such
 * field; it is not a wildcard.
 */
export interface TypedDataDomainPin {
  name?: string;
  version?: string;
  chainId: number;
  verifyingContract?: Address;
  /** 32 bytes as `0x` hex. */
  salt?: `0x${string}`;
}

/** Anchored windows of `duration` seconds from `start`, each allowing `maxUses` signatures. */
export interface SmartSessionUsageWindow {
  /** The first window's start, which is also the earliest signing time. */
  start: string;
  /** Seconds. */
  duration: number;
  maxUses: number;
}

export type SmartSessionGrant =
  | {
      kind: 'nativeTransfer';
      /**
       * The recipients the session may send to, sharing one native budget. Omitted, any recipient.
       * A single address is accepted when authorizing; sessions read back always carry a list.
       */
      to?: Address | ReadonlyArray<Address>;
      limit: bigint;
    }
  | {
      kind: 'erc20Transfer';
      token: Address;
      to?: Address;
      limit: bigint;
      cumulative?: boolean;
    }
  | {
      kind: 'contractCall';
      to: Address;
      /**
       * The pinned method as an ABI signature, for example `transfer(address to,uint256 amount)`.
       */
      signature: string;
      params?: ReadonlyArray<ContractCallParamConstraint>;
    }
  | {
      kind: 'typedDataSign';
      domain: TypedDataDomainPin;
      /** The EIP-712 `types` object, without `EIP712Domain`. */
      types: Readonly<Record<string, ReadonlyArray<{ name: string; type: string }>>>;
      primaryType: string;
      fields?: ReadonlyArray<TypedDataFieldConstraint>;
      /** Lifetime signature count. */
      maxUses?: number;
      window?: SmartSessionUsageWindow;
    }
  | {
      /**
       * A grant kind this SDK version does not know, read from the wallet service. It cannot be
       * passed to
       * `authorizeRemoteAccess`.
       */
      kind: 'unknown';
      wireKind: string;
    };

export interface DirectAccessGrant extends WalletCredential {
  type: 'direct';
}

export interface RemoteAccessGrant extends WalletCredential {
  type: 'remote';
  sessionId: string;
  metadata: RemoteCredentialMetadata;
  grants: ReadonlyArray<SmartSessionGrant>;
}

export type AccessGrant = DirectAccessGrant | RemoteAccessGrant;

export interface ListAccessParams {
  pageSize?: number;
  type?: AccessGrant['type'];
}

export interface ListAccessPageParams extends ListAccessParams {
  /** `page.cursor` from the previous `AccessGrantPage`. Omit for the first page. */
  cursor?: string;
}

export interface AccessGrantPage {
  grants: AccessGrant[];
  /** Paging metadata from the wallet service. `cursor` is absent on the last page. */
  page?: {
    limit?: number;
    cursor?: string;
  };
}

export interface AuthorizeRemoteAccessParams {
  credentialId: string;
  network: Network;
  grants: ReadonlyArray<SmartSessionGrant>;
  expiresAt: string;
  sessionId?: string;
}

export interface AuthorizedRemoteAccess {
  walletId: string;
  sessionId: string;
  expiresAt: string;
}

export interface RemoteAccessSession {
  sessionId: string;
  walletId: string;
  signerAddress: Address;
  grants: ReadonlyArray<SmartSessionGrant>;
  chainId: number;
  expiresAt: string;
}

export interface SmartSessionGrantUsage {
  grant: SmartSessionGrant;
  /** The cumulative amount used, for a grant with a cumulative limit or constraint. */
  used?: bigint;
  /** Signatures made under a `typedDataSign` grant. */
  uses?: number;
  /** The current window of a `typedDataSign` grant with one. */
  window?: {
    index: number;
    uses: number;
    used?: bigint;
  };
}

export interface RevokeAccessParams {
  credentialId: string;
  sessionId?: string;
}
