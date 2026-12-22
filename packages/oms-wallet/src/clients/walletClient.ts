import type { ContractFunctionName, Abi, Address, EncodeFunctionDataParameters } from 'viem';

import { encodeFunctionData, isAddress } from 'viem';

import type { CredentialSigner, CredentialSigningAlgorithm } from '../credentialSigner.js';
import type { OMSWalletError } from '../errors.js';
import type {
  Account,
  CommitVerifierRequest,
  CompleteAuthRequest,
  LinkAndSwitchAccountRequest,
  CompleteAuthResponse,
  ClaimWalletRequest,
  CreateWalletRequest,
  UseWalletRequest,
  ListAccessRequest,
  ListWalletsRequest,
  RevokeAccessRequest,
  AuthorizeRemoteAccessRequest,
  SignMessageRequest,
  SignTypedDataRequest,
  GetIDTokenRequest,
  IsValidMessageSignatureRequest,
  IsValidTypedDataSignatureRequest,
  PrepareEthereumTransactionRequest,
  PrepareEthereumContractCallRequest,
  PrepareSolanaTransferRequest,
  PrepareTronTransactionRequest,
  PrepareTronContractCallRequest,
  ExecuteRequest,
  ExecuteResponse,
  TransactionStatusRequest,
  PrepareResponse,
  Fetch,
  HPKEPayload,
  FeeOption as GeneratedFeeOption
} from '../generated/waas.gen.js';
import type { Network, SolanaNetwork, TronNetwork } from '../networks.js';
import type { OidcProviderConfig, ResolvedOidcProviderConfig } from '../oidc.js';
import type { OMSWalletEnvironment } from '../publishableKey.js';
import type { SigningRequestInit } from '../signedFetch.js';
import type { StorageManager } from '../storageManager.js';
import type {
  AccessGrant,
  AccessGrantPage,
  AuthorizeRemoteAccessParams,
  AuthorizedRemoteAccess,
  ListAccessPageParams,
  ListAccessParams,
  RemoteCredentialMetadata,
  RevokeAccessParams,
  RemoteAccessSession,
  SmartSessionGrantUsage,
  WalletCredential
} from '../types/accessGrant.js';
import type {
  CompleteEmailLinkParams,
  CompleteOidcRedirectLinkParams,
  LinkedAccount,
  LinkOidcIdTokenParams,
  StartEmailLinkParams,
  StartOidcRedirectLinkParams,
  UnlinkAccountParams
} from '../types/accounts.js';
import type {
  FeeOptionWithBalance,
  SendContractTransactionParams,
  SendDataTransactionParams,
  SendNativeTransactionParams,
  SendSolanaTransferParams,
  SendTransactionParams,
  SendTransactionResponse,
  SendTronTransactionParams,
  CallTronContractParams,
  TransactionStatusPollingOptions
} from '../types/transactionTypes.js';
import type {
  AbiArg,
  OidcAuthMode,
  FeeOption,
  FeeOptionSelection,
  TransactionStatusResponse,
  WalletImportCipherSuite
} from '../types/waas.js';
import type { SessionStorageKeys } from '../utils/constants.js';
import type {
  AutomaticWalletSelectionParams,
  CompleteEmailAuthParams,
  CompleteEmailAuthResult,
  CompleteOidcIdTokenAuthResult,
  CompleteOidcRedirectAuthParams,
  CompleteOidcRedirectAuthResult,
  CompleteWalletAuthResult,
  GetIdTokenParams,
  IsValidMessageSignatureParams,
  IsValidSolanaMessageSignatureParams,
  IsValidTypedDataSignatureParams,
  IsValidTronMessageSignatureParams,
  IsValidTronTypedDataSignatureParams,
  ImportEncryptedWalletParams,
  ImportWalletParams,
  ManualWalletSelectionParams,
  WalletClient,
  OMSWalletEmailSessionAuth,
  OMSWalletOAuth2SessionAuth,
  OMSWalletOidcSessionAuth,
  OMSWalletOidcSessionAuthFlow,
  OMSWalletSessionAuth,
  OMSWalletExpiredSession,
  OMSWalletSessionChangeEvent,
  OMSWalletSessionChangeListener,
  OMSWalletSession,
  PendingWalletSelection,
  SignInAsGuestParams,
  SignInWithOidcIdTokenParams,
  SignInWithOidcRedirectParams,
  SignMessageParams,
  SignSolanaMessageParams,
  SignTypedDataParams,
  SignTronMessageParams,
  SignTronTypedDataParams,
  StartEmailAuthParams,
  StartOidcRedirectAuthParams,
  StartOidcRedirectAuthResult,
  WalletAccount,
  WalletActivationResult,
  WalletImportRecipientKey,
  WalletSelectionBehavior
} from '../wallet.js';
import type { TokenBalance } from './indexerClient.js';

import { createAttestedFetch } from '../attestation.js';
import {
  WebCryptoP256CredentialSigner,
  deleteStoredWebCryptoCredential
} from '../credentialSigner.js';
import {
  isCredentialEndedError,
  isOMSWalletError,
  isUnauthorizedError,
  noSessionMessage,
  OMSWalletResponseError,
  OMSWalletSessionError,
  OMSWalletValidationError,
  OMSWalletStorageError,
  OMSWalletTransactionError,
  walletOutcomeUnconfirmed,
  OMSWalletSelectionError,
  toOMSWalletError
} from '../errors.js';
import {
  Waas as WaasClient,
  WaasPublic as WaasPublicClient,
  IdentityType,
  AuthMode as GeneratedAuthMode,
  AuthPurpose as GeneratedAuthPurpose,
  CredentialType,
  KeyFormat as GeneratedKeyFormat,
  TransportPurpose as GeneratedTransportPurpose
} from '../generated/waas.gen.js';
import { isCredentialGoneCode, isWalletNotFoundCode } from '../internal/protocol/waasErrors.js';
import { TronNetworks } from '../networks.js';
import {
  isOmsRelayOidcProvider,
  OmsRelayOidcProviders,
  resolveOidcProviderConfig
} from '../oidc.js';
import { WalletOperation } from '../operations.js';
import { RESERVED_MESSAGE_PREFIX, isReservedMessage } from '../reservedMessages.js';
import {
  createDeadlineFetch,
  createSerialFetch,
  createSignedFetch,
  isWithdrawnRequest,
  untilAborted,
  wasRequestSent,
  withWebLock
} from '../signedFetch.js';
import { createDefaultStorage, SessionStorageManager } from '../storageManager.js';
import { FeeOptionSelector, feeOptionSelection } from '../types/transactionTypes.js';
import {
  AuthMode,
  TransactionMode,
  TransactionStatus,
  WalletImportCipherSuite as WalletImportCipherSuiteValues,
  WalletKeyOrigin,
  WalletType
} from '../types/waas.js';
import {
  fromGeneratedRemoteAccessSession,
  fromGeneratedSmartSessionGrantUsages,
  toGeneratedSmartSessionGrant
} from '../utils/accessGrant.js';
import { fromGeneratedAccount, toGeneratedIdentity } from '../utils/accounts.js';
import { sessionStorageKeys } from '../utils/constants.js';
import { requireAddressChecksum, requireArgAddressChecksums } from '../utils/evmAddress.js';
import { executeWithResends } from '../utils/executeResend.js';
import { invalidResponseError } from '../utils/invalidResponse.js';
import { typedDataJson } from '../utils/jsonBigInts.js';
import { oidcIdTokenExpiresAtEpochSeconds, oidcIdTokenHandleHash } from '../utils/oidcIdToken.js';
import {
  buildOidcAuthorizationUrl,
  cleanOidcCallbackUrl,
  decodeOidcState,
  encodeOidcState,
  generateOidcNonce,
  matchesRedirectUri,
  parseOidcCallbackUrl,
  redirectUriFromCurrentUrl
} from '../utils/oidcRedirect.js';
import { hashEmailAuthAnswer } from '../utils/requestUtils.js';
import {
  requireEvmWalletAddress,
  requireNetworkId,
  requireWeiValue
} from '../utils/requireInput.js';
import {
  fromGeneratedFeeOption,
  fromGeneratedTransactionStatus,
  fromGeneratedTransactionStatusResponse,
  toGeneratedAuthMode,
  toGeneratedFeeOptionSelection,
  toGeneratedNetworkFamily,
  toGeneratedTransactionMode,
  toGeneratedWalletImportCipherSuite
} from '../utils/waasTypes.js';
import {
  fromGeneratedAccessGrant,
  fromGeneratedRemoteCredentialMetadata,
  fromGeneratedWallet
} from '../utils/walletResponse.js';
import { DEFAULT_SESSION_LIFETIME_SECONDS, MAX_SESSION_LIFETIME_SECONDS } from '../wallet.js';
import {
  requireBase64,
  sealWalletImportPrivateKey,
  validateWalletImportReference,
  walletImportPlaintext
} from '../walletImport.js';
import { IndexerClientImpl } from './indexerClient.js';

interface PendingOidcRedirectAuth {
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

interface ResolvedOidcRedirect {
  redirectAuthStorage: StorageManager;
  provider: ResolvedOidcProviderConfig;
  authMode: OidcAuthMode;
  providerRedirectUri: string;
  omsRelayReturnUri: string | undefined;
  authorizeParams: Readonly<Record<string, string>> | undefined;
}

/**
 * The session's lifetime cap from sign-in: WaaS never extends the expiry past it. Undefined when
 * unknown (a sign-in response without a usable expiry).
 */
interface SessionExpiryBounds {
  /** Sign-in plus the requested lifetime, epoch ms. */
  expiryCeilingMs: number;
}

/** When a `CompleteAuth` request was sent (epoch ms) and the session lifetime it requested. */
interface CompleteAuthSent {
  sentAt: number;
  lifetimeSeconds: number;
}

interface WalletSessionMetadata {
  expiresAt: string;
  auth: OMSWalletSessionAuth;
  signerCredentialId: string;
  signerKeyType: CredentialSigningAlgorithm;
  expiryBounds?: SessionExpiryBounds;
  /** Send time of the `CompleteAuth` that returned `expiresAt`, in epoch ms; set only at sign-in. */
  signInSentAt?: number;
}

/** A point-in-time view of a session; `wallet` is undefined while a wallet selection is pending. */
interface SessionSnapshot {
  wallet: WalletAccount | undefined;
  expiresAt: string;
  auth: OMSWalletSessionAuth;
}

interface PublishedSessionState {
  activeWallet: WalletAccount | undefined;
  session: OMSWalletSession | undefined;
}

/**
 * What changed the session, for its change event. `activation` (a wallet became active) is published as
 * `walletChanged` when a wallet was active before, and as `signedIn` otherwise.
 */
type SessionChange =
  | { reason: 'activation' | 'signedIn' | 'walletChanged' | 'expiryUpdated' | 'signedOut' }
  | { reason: 'expired'; expiredSession: OMSWalletExpiredSession };

/** The guest's wallet ID per wallet type, kept until `deleteGuestAccount` or an upgrade. */
interface StoredGuestRecord {
  version: 1;
  scope: StoredSessionRecord['scope'];
  walletIds: Partial<Record<WalletType, string>>;
}

interface StoredSessionRecord {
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

interface LoadedSessionRecord {
  record: StoredSessionRecord;
  serialized: string;
}

interface UnsettledGuestUpgrade {
  revision: number;
  identityType: IdentityType;
  verifier: string;
  sent: CompleteAuthSent;
  authOf: (response: LinkedSignIn) => OMSWalletSessionAuth;
}

/** The parts of a sign-in response that a session keeps. */
type LinkedSignIn = Pick<CompleteAuthResponse, 'identity' | 'email' | 'credential'>;

/**
 * Result of reading the session credential's current expiry from WaaS. `ended`: WaaS no longer
 * accepts the credential and the session was ended. `unsupported`: the server has no
 * `GetCredential`. `unavailable`: the request failed and the session is unchanged. `stale`: the
 * session changed while the request was in flight, so the result was not applied.
 * `signerMismatch`: the signer no longer holds the session's key, so the session was cleared
 * without a request.
 */
type CredentialRefreshResult =
  | { outcome: 'refreshed' | 'stale' | 'signerMismatch' }
  | { outcome: 'ended' | 'unavailable'; error: unknown };

interface PolledTransactionStatus {
  response: TransactionStatusResponse;
  resolution: 'resolved' | 'timed-out';
}

interface ActivePendingWalletSelection {
  id: string;
  inFlight: boolean;
  signerCredentialId: string;
  signerKeyType: CredentialSigningAlgorithm;
  walletType: WalletType;
  metadata: WalletSessionMetadata;
}

interface ActiveWalletActivationContext {
  revision: number;
  walletId: string;
  metadata: WalletSessionMetadata;
}

type WalletImportActivationContext =
  | ({ type: 'active' } & ActiveWalletActivationContext)
  | {
      type: 'pending';
      selectionId: string;
      metadata: WalletSessionMetadata;
    };

type PendingWalletSelectionActionRunner = <T>(
  operation: WalletOperation,
  action: () => Promise<T>
) => Promise<T>;

interface WalletAuthCommitGuard {
  validate(): void;
}

interface EmailAuthCompletionParams {
  code: string;
  walletType: WalletType;
  walletSelection: WalletSelectionBehavior;
}

interface ActiveEmailAuthAttempt {
  email: string;
  verifier: string;
  challenge: string;
  sessionLifetimeSeconds: number;
  completion?: {
    params: EmailAuthCompletionParams;
    promise: Promise<CompleteEmailAuthResult | PendingWalletSelection>;
  };
}

class PendingWalletSelectionImpl implements PendingWalletSelection {
  private readonly availableWalletIds: Set<string>;
  private readonly claimableWalletIds: Set<string>;

  constructor(
    public readonly walletType: WalletType,
    public readonly wallets: ReadonlyArray<WalletAccount>,
    public readonly claimableWallets: ReadonlyArray<WalletAccount>,
    public readonly credential: Readonly<WalletCredential>,
    private readonly selectWalletAction: (walletId: string) => Promise<WalletActivationResult>,
    private readonly createAndSelectWalletAction: (
      reference?: string
    ) => Promise<WalletActivationResult>,
    private readonly claimAndSelectWalletAction: (
      walletId: string
    ) => Promise<WalletActivationResult>,
    private readonly runExclusiveAction: PendingWalletSelectionActionRunner
  ) {
    this.availableWalletIds = new Set(wallets.map((wallet) => wallet.id));
    this.claimableWalletIds = new Set(claimableWallets.map((wallet) => wallet.id));
  }

  async selectWallet(params: { walletId: string }): Promise<WalletActivationResult> {
    return this.runExclusiveAction(WalletOperation.pendingWalletSelectionSelectWallet, async () => {
      if (!this.availableWalletIds.has(params.walletId)) {
        throw new OMSWalletSelectionError({
          code: 'OMS_WALLET_SELECTION_UNAVAILABLE',
          operation: WalletOperation.pendingWalletSelectionSelectWallet,
          message: 'Selected wallet is not one of the available options'
        });
      }
      return this.selectWalletAction(params.walletId);
    });
  }

  async createAndSelectWallet(
    params: { reference?: string } = {}
  ): Promise<WalletActivationResult> {
    return this.runExclusiveAction(
      WalletOperation.pendingWalletSelectionCreateAndSelectWallet,
      () => this.createAndSelectWalletAction(params.reference)
    );
  }

  async claimAndSelectWallet(params: { walletId: string }): Promise<WalletActivationResult> {
    return this.runExclusiveAction(
      WalletOperation.pendingWalletSelectionClaimAndSelectWallet,
      async () => {
        if (!this.claimableWalletIds.has(params.walletId)) {
          throw new OMSWalletSelectionError({
            code: 'OMS_WALLET_SELECTION_UNAVAILABLE',
            operation: WalletOperation.pendingWalletSelectionClaimAndSelectWallet,
            message: 'Selected wallet is not one of the claimable wallets'
          });
        }
        return this.claimAndSelectWalletAction(params.walletId);
      }
    );
  }
}

export class WalletClientImpl implements WalletClient {
  private readonly client: WaasClient;
  /** Reads the session credential's expiry, never overlapping another signed session request. */
  private readonly credentialClient: WaasClient;
  /** Sends wallet import and its recipient-key read, attested; absent without trusted PCR0s. */
  private readonly walletImportClient?: WaasClient;
  /** Sends `CommitVerifier` and `CompleteAuth`, attested when the environment has trusted PCR0s. */
  private readonly authClient: WaasClient;
  private readonly publicClient: WaasPublicClient;
  private readonly storage: StorageManager;
  private readonly storageKeys: SessionStorageKeys;
  /** Whether the signer is the default WebCrypto one, whose key other tabs share. */
  private readonly usesDefaultSigner: boolean;
  private readonly usesDefaultGuestSigner: boolean;
  private readonly redirectAuthStorage?: StorageManager;
  private readonly mainSigner: CredentialSigner;
  /** A key of its own that sign-in and sign-out leave alone. Undefined for a custom signer without one. */
  private readonly guestSigner: CredentialSigner | undefined;
  /** Which signer the session signs with; requests pick theirs when they start. */
  private signerSlot: 'main' | 'guest' = 'main';
  /** One silent guest sign-in at a time. */
  private guestReauthentication: Promise<boolean> | undefined;
  /** Settles when the last queued guest sign-in or guest link is done; they never overlap. */
  private guestKeyQueue: Promise<unknown> = Promise.resolve();
  /** A guest upgrade sent to WaaS whose outcome is not known yet. */
  private unsettledGuestUpgrade: UnsettledGuestUpgrade | undefined;
  private readonly indexerClient: IndexerClientImpl;
  private readonly environment: OMSWalletEnvironment;
  private readonly projectId: string;
  /** The key sent with each request; a rotated key of the same project replaces it. */
  private publishableKey: string;
  private readonly sessionChangeListeners = new Set<OMSWalletSessionChangeListener>();
  private readonly fastTransactionStatusPollIntervalMs = 400;
  private readonly fastTransactionStatusPollCount = 5;
  private readonly transactionStatusPollIntervalMs = 2_000;
  private readonly transactionStatusPollTimeoutMs = 60_000;

  private activeWalletAccount: WalletAccount | undefined;
  private sessionExpiresAt: string | undefined;
  private sessionAuth: OMSWalletSessionAuth | undefined;
  private sessionSignerCredentialId: string | undefined;
  private sessionSignerKeyType: CredentialSigningAlgorithm | undefined;
  private sessionExpiryBounds: SessionExpiryBounds | undefined;
  private activePendingWalletSelection: ActivePendingWalletSelection | undefined;
  private activeEmailAuthAttempt: ActiveEmailAuthAttempt | undefined;
  private activeEmailLinkAttempt:
    | { verifier: string; challenge: string; walletIds: string[]; email: string; revision: number }
    | undefined;
  private nextPendingWalletSelectionId = 1;
  private sessionExpiryTimer: ReturnType<typeof setTimeout> | undefined;
  /** Cancels an expiry read waiting for the foreground, or its retry. */
  private cancelSessionRead: (() => void) | undefined;
  /** Whether an expiry read is waiting for the foreground, in flight, or waiting to retry. */
  private sessionReadPending = false;
  /** What `activeWallet` and `session` return until the session changes. */
  private activeWalletView: WalletAccount | undefined;
  private sessionView: OMSWalletSession | undefined;
  /** The `activeWallet` and `session` of the last published change; a change is published only when they differ. */
  private publishedSessionState: PublishedSessionState = {
    activeWallet: undefined,
    session: undefined
  };
  /** Changes not yet delivered, each with the listeners registered when it happened. */
  private pendingSessionChanges: Array<{
    event: OMSWalletSessionChangeEvent;
    listeners: OMSWalletSessionChangeListener[];
  }> = [];
  private sessionChangeDrainScheduled = false;
  /** The last `expired` change, replayed to listeners added before the next sign-in or sign-out. */
  private latestExpiredChange: OMSWalletSessionChangeEvent | undefined;
  /** Whether a reconcile with the stored session is running, and whether another pass is due. */
  private reconcilingStoredSession = false;
  private reconcileStoredSessionAgain = false;
  private sessionRevision = 0;
  /** Aborted, and replaced, with every new revision; requests not yet sent are dropped then. */
  private sessionEnd = new AbortController();
  /** Revision of the last session that ended by expiry, locally or reported by WaaS. */
  private expiredSessionRevision: number | undefined;
  /**
   * Signed requests share a per-credential nonce that WaaS requires to increase, so an expiry read
   * never overlaps another signed session request: it waits until none is in flight, and requests
   * started during the read wait for it before signing.
   */
  private signedSessionRequestsInFlight = 0;
  private signedSessionRequestsIdleWaiters: Array<() => void> = [];
  private credentialReadInFlight: Promise<void> | undefined;
  /** Session revision of the last session-signed request that WaaS rejected with 7202 or 7203. */
  private rejectedSessionCredentialRevision: number | undefined;
  private credentialRefresh:
    { revision: number; promise: Promise<CredentialRefreshResult> } | undefined;
  /**
   * When the session expiry was last read from WaaS in this client, in epoch ms: the send time of
   * the sign-in `CompleteAuth`, or the completion of the last successful `GetCredential`. Unset
   * after a restore until a read succeeds.
   */
  private lastCredentialRefreshAt: number | undefined;
  /** The next delay before retrying an expiry read that could not reach WaaS. */
  private sessionReadRetryDelayMs = CREDENTIAL_REFRESH_RETRY_MIN_MS;

  private get credentialSigner(): CredentialSigner {
    return this.signerSlot === 'guest' && this.guestSigner ? this.guestSigner : this.mainSigner;
  }

  /** The active wallet's ID, or `''` without an active wallet. */
  private get walletId(): string {
    return this.activeWalletAccount?.id ?? '';
  }

  constructor(params: {
    publishableKey: string;
    projectId: string;
    environment: OMSWalletEnvironment;
    storage?: StorageManager;
    redirectAuthStorage?: StorageManager;
    credentialSigner?: CredentialSigner;
    /** The guest key's signer; required for `signInAsGuest` with a custom `credentialSigner`. */
    guestCredentialSigner?: CredentialSigner;
    /**
     * PCR0s that attest sign-in and wallet import. `null` sends those requests unattested and is
     * for tests that stub WaaS; `OMSWallet` always passes the environment's measurements.
     */
    trustedPcr0s: ReadonlyArray<string> | null;
    /** What trusts the enclave's PCR0 on sign-in and wallet import; `pinned` when omitted. */
    endorsement?: NonNullable<Parameters<typeof createAttestedFetch>[2]>['endorsement'];
  }) {
    this.environment = params.environment;
    this.storageKeys = sessionStorageKeys(params.projectId, params.environment.walletApiUrl);
    this.storage = params.storage ?? createDefaultStorage();
    this.redirectAuthStorage = params.redirectAuthStorage ?? defaultRedirectAuthStorage();
    this.mainSigner =
      params.credentialSigner ??
      new WebCryptoP256CredentialSigner(this.storageKeys.webCryptoCredential);
    this.guestSigner =
      params.guestCredentialSigner ??
      (params.credentialSigner === undefined
        ? new WebCryptoP256CredentialSigner(this.storageKeys.webCryptoGuestCredential)
        : undefined);
    this.usesDefaultSigner = params.credentialSigner === undefined;
    this.usesDefaultGuestSigner =
      params.guestCredentialSigner === undefined && params.credentialSigner === undefined;
    this.projectId = params.projectId;

    const storedSession = this.loadStoredSessionRecord();
    let restoredRecord: StoredSessionRecord | undefined;
    if (storedSession) {
      const { record } = storedSession;
      const session = { wallet: record.wallet, expiresAt: record.expiresAt, auth: record.auth };
      if (
        record.auth.type !== 'guest' &&
        this.isSessionExpired(session) &&
        hasPassedLifetimeCap(storedSessionExpiryBounds(record))
      ) {
        // Nothing can extend a session past its lifetime cap, so it ended without asking WaaS. Its
        // record stays as the sign-in hint; listeners get its expiry when they subscribe.
        this.latestExpiredChange = Object.freeze({
          reason: 'expired',
          activeWallet: undefined,
          session: undefined,
          expiredSession: expiredSessionOf(session, session.expiresAt)
        });
        this.clearSessionSignerKey(record.signerCredentialId, record.signerSlot)?.catch(() => {});
      } else {
        restoredRecord = record;
      }
    }

    this.publishableKey = params.publishableKey;
    const publishableKey = () => this.publishableKey;
    // Session requests and expiry reads signed with one credential reach WaaS one at a time.
    // Each request signs with one signer from start to end: the one the session used when it began.
    const bySigner = (build: (signer: CredentialSigner) => Fetch): Fetch => {
      const main = build(this.mainSigner);
      const guest = this.guestSigner && build(this.guestSigner);
      return (input, init) => (this.signerSlot === 'guest' && guest ? guest : main)(input, init);
    };
    const signedFetch = bySigner((signer) =>
      createSerialFetch(createSignedFetch(publishableKey, signer, this.projectId), signer)
    );
    const sessionFetch = this.sessionActivityFetch(this.sessionRequestFetch(signedFetch));
    this.client = new WaasClient(
      params.environment.walletApiUrl,
      this.ofCurrentSession(createDeadlineFetch(sessionFetch))
    );
    this.credentialClient = new WaasClient(
      params.environment.walletApiUrl,
      this.ofCurrentSession(createDeadlineFetch(this.credentialReadFetch(signedFetch)))
    );
    // Attested requests verify each response where the request is sent, after signing, so a
    // `Sequence/2` attestation is checked against the signature header WaaS received.
    const attestedClient = (trustedPcr0s: ReadonlyArray<string>): WaasClient =>
      new WaasClient(
        params.environment.walletApiUrl,
        this.ofCurrentSession(
          createDeadlineFetch(
            this.sessionActivityFetch(
              this.sessionRequestFetch(
                bySigner((signer) =>
                  createSerialFetch(
                    createSignedFetch(
                      publishableKey,
                      signer,
                      this.projectId,
                      createAttestedFetch(
                        (input, init) => globalThis.fetch(input, init),
                        trustedPcr0s,
                        // Only `Sequence/2` binds the signature header, so only it proves the enclave
                        // answered the credential that signed the request. A relay that re-signs
                        // with its own credential fails here, before a code, token or key is sent.
                        { minimumVersion: 2, endorsement: params.endorsement }
                      )
                    ),
                    signer
                  )
                )
              )
            )
          )
        )
      );
    this.walletImportClient = params.trustedPcr0s ? attestedClient(params.trustedPcr0s) : undefined;
    this.authClient = this.walletImportClient ?? this.client;
    this.publicClient = new WaasPublicClient(
      params.environment.walletApiUrl,
      createApiKeyFetch(publishableKey)
    );
    this.indexerClient = new IndexerClientImpl({
      publishableKey: params.publishableKey,
      environment: params.environment
    });

    if (restoredRecord) {
      this.installStoredSession(restoredRecord);
      // The saved session may have been extended or ended on the server since it was saved.
      this.readSessionExpiryInForeground();
    }
    // Nobody can be subscribed yet: the restored session is the state later changes compare with.
    this.publishedSessionState = { activeWallet: this.activeWallet, session: this.session };
    this.listenForStoredSessionChanges();
  }

  /** Binds each request, when it is made, to the current session. */
  private ofCurrentSession(fetch: Fetch): Fetch {
    return (input, init) => {
      const bound: SigningRequestInit = { ...init, sessionEnded: this.sessionEnd.signal };
      return fetch(input, bound);
    };
  }

  /**
   * Makes a stored session this client's session: the one restored on load, or a sign-in another
   * tab stored.
   */
  private installStoredSession(record: StoredSessionRecord): void {
    const session: SessionSnapshot = {
      wallet: cloneWalletAccount(record.wallet),
      expiresAt: record.expiresAt,
      auth: cloneSessionAuth(record.auth)
    };
    this.signerSlot = record.signerSlot ?? 'main';
    this.activeWalletAccount = session.wallet;
    this.sessionExpiresAt = session.expiresAt;
    this.sessionAuth = session.auth;
    this.sessionSignerCredentialId = record.signerCredentialId;
    this.sessionSignerKeyType = record.signerKeyType;
    this.sessionExpiryBounds = storedSessionExpiryBounds(record);
    // The expiry is not read in this client yet, so `lastCredentialRefreshAt` stays unset.
    this.scheduleSessionExpiry(session);
  }

  /**
   * Follows the session other tabs store. Their sign-ins, sign-outs, wallet switches and expiry
   * reads write the shared record, which fires `storage` here. A session that ended on its own in
   * another tab only loses its key, so the page also checks when it becomes visible. Outside a
   * browser nothing is shared.
   */
  private listenForStoredSessionChanges(): void {
    const target = globalThis as {
      addEventListener?: (type: string, listener: (event: { key?: string | null }) => void) => void;
      document?: ForegroundDocument;
    };
    if (typeof target.addEventListener !== 'function') return;
    target.addEventListener('storage', (event) => {
      if (event.key === null || event.key === this.storageKeys.session) {
        this.reconcileWithStoredSession();
      }
    });
    const doc = target.document;
    doc?.addEventListener?.('visibilitychange', () => {
      if (doc.visibilityState === 'visible') this.reconcileWithStoredSession();
    });
  }

  /** Runs `reconcileOnceWithStoredSession`, once more if triggered while it runs. */
  private reconcileWithStoredSession(): void {
    if (this.reconcilingStoredSession) {
      this.reconcileStoredSessionAgain = true;
      return;
    }
    this.reconcilingStoredSession = true;
    void (async () => {
      do {
        this.reconcileStoredSessionAgain = false;
        try {
          await this.reconcileOnceWithStoredSession();
        } catch {
          // Best effort: the next trigger or wallet call checks again.
        }
      } while (this.reconcileStoredSessionAgain);
      this.reconcilingStoredSession = false;
    })();
  }

  /**
   * Makes this client's session match the stored one, which another tab may have changed. It reads
   * storage and the signer only: it never writes storage or deletes a key, except as ending a
   * session whose key is gone does.
   */
  private async reconcileOnceWithStoredSession(): Promise<void> {
    const serialized = this.storage.get(this.storageKeys.session);
    const stored = serialized ? this.parseStoredSessionRecord(serialized) : undefined;
    // An invalid record is left to the next load, which discards it.
    if (serialized && !stored) return;

    if (!stored) {
      // Another tab signed out or started a sign-in; both delete the record and the key.
      if (this.activeWalletAccount)
        await this.clearSession({ keepSharedState: true, automatic: true });
      return;
    }

    const revision = this.sessionRevision;
    if (
      this.activeWalletAccount &&
      normalizeCredentialId(stored.signerCredentialId) ===
        normalizeCredentialId(this.sessionSignerCredentialId ?? '')
    ) {
      // The same sign-in: follow its wallet and a later expiry, unless its key is gone.
      const holdsKey = await this.sessionSignerMatches().catch(() => true);
      if (this.sessionRevision !== revision || !this.activeWalletAccount) return;
      // A wallet switch or expiry read here meanwhile rewrote the record, without a new revision.
      if (this.storage.get(this.storageKeys.session) !== serialized) {
        this.reconcileStoredSessionAgain = true;
        return;
      }
      if (!holdsKey) {
        await this.clearSessionWithMismatchedSigner();
        return;
      }
      const walletChanged = !isSameFlatRecord(this.activeWalletAccount, stored.wallet);
      if (walletChanged) this.activeWalletAccount = cloneWalletAccount(stored.wallet);
      // A guest upgraded in another tab keeps its key and becomes the linked identity.
      const authChanged = !this.sessionAuth || !isSameFlatRecord(this.sessionAuth, stored.auth);
      if (authChanged) {
        this.sessionAuth = cloneSessionAuth(stored.auth);
        this.signerSlot = stored.signerSlot ?? 'main';
      }
      const current = this.activeSessionSnapshot();
      const extended = !!current && Date.parse(stored.expiresAt) > Date.parse(current.expiresAt);
      if (extended) {
        this.sessionExpiresAt = stored.expiresAt;
        // A guest signed in again elsewhere has a new lifetime cap.
        this.sessionExpiryBounds = storedSessionExpiryBounds(stored);
      }
      // The alarm was set for the previous wallet and expiry.
      if (extended || walletChanged) this.scheduleSessionExpiry(this.activeSessionSnapshot()!);
      this.publishSessionChange({
        reason: authChanged ? 'signedIn' : walletChanged ? 'walletChanged' : 'expiryUpdated'
      });
      return;
    }

    // Another tab's sign-in. Only a live session whose key this signer holds is followed.
    if (
      this.isSessionExpired({
        wallet: stored.wallet,
        expiresAt: stored.expiresAt,
        auth: stored.auth
      })
    ) {
      return;
    }
    const holdsKey = await this.signerHoldsKeyOf(stored);
    if (
      this.sessionRevision !== revision ||
      this.storage.get(this.storageKeys.session) !== serialized
    ) {
      this.reconcileStoredSessionAgain = true;
      return;
    }
    if (!holdsKey) return;
    // This client's session or pending sign-in used a key that sign-in replaced.
    this.resetSessionStateInMemory();
    this.installStoredSession(stored);
    this.publishSessionChange({ reason: 'signedIn' });
  }

  /** Whether the signer holds the key `record` was signed in with. */
  private async signerHoldsKeyOf(record: StoredSessionRecord): Promise<boolean> {
    const signer = record.signerSlot === 'guest' ? this.guestSigner : this.mainSigner;
    if (!signer) return false;
    try {
      if (signer.hasCredential && !(await signer.hasCredential())) {
        return false;
      }
      const credentialId: unknown = await signer.credentialId();
      return (
        typeof credentialId === 'string' &&
        normalizeCredentialId(credentialId) === normalizeCredentialId(record.signerCredentialId) &&
        signer.signingAlgorithm === record.signerKeyType
      );
    } catch {
      return false;
    }
  }

  /**
   * Reads the session's expiry from WaaS once the page is in the foreground, where reading counts as
   * use: after a restore, and when the local expiry passes. A read that cannot reach WaaS is retried
   * with a backoff (1 minute, doubling to 15), each time in the foreground, until a read succeeds or
   * the session ends. A session whose local expiry passed ends unless WaaS extended it. Ending the
   * session cancels the wait, so its listeners don't keep this client alive.
   */
  private readSessionExpiryInForeground(): void {
    // One read at a time: the restore and the timer of a restored, locally expired session share it.
    if (this.sessionReadPending) return;
    this.sessionReadPending = true;
    const revision = this.sessionRevision;
    this.cancelSessionRead = whenInForeground(() => {
      this.cancelSessionRead = undefined;
      void this.readSessionExpiry(revision);
    });
  }

  private async readSessionExpiry(revision: number): Promise<void> {
    const result = await this.refreshSessionCredential();
    const current = this.activeSessionSnapshot();
    if (this.sessionRevision !== revision || !current) return;
    if (result.outcome === 'unavailable') {
      this.scheduleSessionReadRetry(revision);
      return;
    }
    this.sessionReadPending = false;
    this.sessionReadRetryDelayMs = CREDENTIAL_REFRESH_RETRY_MIN_MS;
    // WaaS did not extend it, which makes the local expiry final.
    if (this.isSessionExpired(current)) await this.expireSession(current);
  }

  private scheduleSessionReadRetry(revision: number): void {
    const delayMs = this.sessionReadRetryDelayMs;
    this.sessionReadRetryDelayMs = Math.min(delayMs * 2, CREDENTIAL_REFRESH_RETRY_MAX_MS);
    const readBefore = this.lastCredentialRefreshAt;
    const timer = setTimeout(() => {
      this.cancelSessionRead = undefined;
      this.sessionReadPending = false;
      // A wallet call may have read the expiry meanwhile.
      if (this.sessionRevision !== revision || this.lastCredentialRefreshAt !== readBefore) return;
      this.readSessionExpiryInForeground();
    }, delayMs);
    (timer as { unref?: () => void }).unref?.();
    this.cancelSessionRead = () => clearTimeout(timer);
  }

  /**
   * Sends later requests with `publishableKey`, a rotated key of the same project and environment.
   * The session belongs to the project, not to a key, so it is kept.
   */
  usePublishableKey(publishableKey: string): void {
    this.publishableKey = publishableKey;
    this.indexerClient.usePublishableKey(publishableKey);
  }

  /**
   * The active wallet. Undefined until a wallet is activated (automatic sign-in, a restored session,
   * or a choice from a pending manual selection), while a manual selection is pending, and after
   * sign-out or session expiry. Narrow on `type` to get the family-specific address type.
   */
  get activeWallet(): WalletAccount | undefined {
    const wallet = this.activeWalletAccount;
    if (!wallet) return (this.activeWalletView = undefined);
    // The same frozen object until the wallet changes, so a caller can compare reads by reference.
    if (!this.activeWalletView || !isSameFlatRecord(this.activeWalletView, wallet)) {
      this.activeWalletView = Object.freeze(cloneWalletAccount(wallet));
    }
    return this.activeWalletView;
  }

  /**
   * Durable metadata for the active wallet session. Defined exactly when `activeWallet` is. The same
   * frozen object until it changes.
   */
  get session(): OMSWalletSession | undefined {
    const expiresAt = this.sessionExpiresAt;
    const auth = this.sessionAuth;
    if (!this.activeWalletAccount || !expiresAt || !auth) return (this.sessionView = undefined);
    const view = this.sessionView;
    if (!view || view.expiresAt !== expiresAt || !isSameFlatRecord(view.auth, auth)) {
      this.sessionView = Object.freeze({ expiresAt, auth: Object.freeze({ ...auth }) });
    }
    return this.sessionView;
  }

  onSessionChange(listener: OMSWalletSessionChangeListener): () => void {
    this.sessionChangeListeners.add(listener);
    // An expiry since the last sign-in or sign-out (for example while the page was closed) is
    // replayed to this listener only. Events queued before it registered are not delivered to it.
    if (this.latestExpiredChange && !this.activeWalletAccount) {
      this.queueSessionChange(this.latestExpiredChange, [listener]);
    }
    return () => {
      this.sessionChangeListeners.delete(listener);
    };
  }

  /**
   * Publishes a change of `activeWallet` or `session` to the listeners registered now. Every change
   * except `expired` is published only when they differ from the last published ones. Call it after
   * the state changed; listeners run later, never during the caller.
   */
  private publishSessionChange(change: SessionChange): void {
    const activeWallet = this.activeWallet;
    const session = this.session;
    const previous = this.publishedSessionState;
    // An expiry is published even when nothing changes (a pending wallet selection expiring), but
    // never over an active session.
    const isExpiry = change.reason === 'expired' && !activeWallet;
    if (!isExpiry && previous.activeWallet === activeWallet && previous.session === session) return;
    this.publishedSessionState = { activeWallet, session };

    let event: OMSWalletSessionChangeEvent;
    if (change.reason === 'expired' && isExpiry) {
      event = {
        reason: 'expired',
        activeWallet: undefined,
        session: undefined,
        expiredSession: change.expiredSession
      };
      this.latestExpiredChange = event;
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
      this.latestExpiredChange = undefined;
    } else {
      event = { reason: 'signedOut', activeWallet: undefined, session: undefined };
    }
    this.queueSessionChange(Object.freeze(event), Array.from(this.sessionChangeListeners));
  }

  private queueSessionChange(
    event: OMSWalletSessionChangeEvent,
    listeners: OMSWalletSessionChangeListener[]
  ): void {
    if (listeners.length === 0) return;
    this.pendingSessionChanges.push({ event, listeners });
    if (this.sessionChangeDrainScheduled) return;
    this.sessionChangeDrainScheduled = true;
    queueMicrotask(() => this.deliverSessionChanges());
  }

  /** Delivers queued changes in order; a change published by a listener is delivered after. */
  private deliverSessionChanges(): void {
    let next = this.pendingSessionChanges.shift();
    while (next) {
      for (const listener of next.listeners) {
        if (!this.sessionChangeListeners.has(listener)) continue;
        try {
          const result = listener(next.event);
          if (isPromiseLike(result)) void result.catch(() => {});
        } catch {
          // Listener errors must not affect the SDK or other listeners.
        }
      }
      next = this.pendingSessionChanges.shift();
    }
    this.sessionChangeDrainScheduled = false;
  }

  /**
   * Initiates email-based OTP authentication by sending a one-time code to the given address.
   *
   * After this resolves, show your OTP entry UI and pass the code to `completeEmailAuth`.
   */
  async startEmailAuth(params: StartEmailAuthParams): Promise<void> {
    return this.runOperation(WalletOperation.startEmailAuth, async () => {
      const sessionLifetimeSeconds = this.sessionLifetimeSeconds(
        params.sessionLifetimeSeconds,
        WalletOperation.startEmailAuth
      );
      const revision = await this.beginSignIn(WalletOperation.startEmailAuth);
      const request: CommitVerifierRequest = {
        identityType: IdentityType.Email,
        authMode: GeneratedAuthMode.OTP,
        metadata: {},
        handle: params.email
      };
      const response = await this.authClient.commitVerifier(request);
      this.requireCurrentSessionRevision(revision, WalletOperation.startEmailAuth);
      this.activeEmailAuthAttempt = {
        email: params.email,
        verifier: response.verifier,
        challenge: response.challenge,
        sessionLifetimeSeconds
      };
    });
  }

  /**
   * Completes the email OTP flow by verifying the code the user received.
   *
   * Must be called after `startEmailAuth`. On success, this activates an
   * existing wallet or creates a new one and returns the wallet address plus
   * the credential added by WaaS.
   */
  async completeEmailAuth(
    params: ManualWalletSelectionParams<CompleteEmailAuthParams>
  ): Promise<PendingWalletSelection>;
  async completeEmailAuth(
    params: AutomaticWalletSelectionParams<CompleteEmailAuthParams>
  ): Promise<CompleteEmailAuthResult>;
  async completeEmailAuth(
    params: CompleteEmailAuthParams
  ): Promise<CompleteEmailAuthResult | PendingWalletSelection>;
  async completeEmailAuth(
    params: CompleteEmailAuthParams
  ): Promise<CompleteEmailAuthResult | PendingWalletSelection> {
    return this.runOperation(WalletOperation.completeEmailAuth, async () => {
      const completionParams: EmailAuthCompletionParams = {
        code: params.code,
        walletType: params.walletType ?? WalletType.Ethereum,
        walletSelection: params.walletSelection ?? 'automatic'
      };
      const attempt = this.currentEmailAuthAttempt(WalletOperation.completeEmailAuth);
      const completion = attempt.completion;
      if (completion) {
        if (!sameEmailAuthCompletionParams(completion.params, completionParams)) {
          throw new OMSWalletSessionError({
            operation: WalletOperation.completeEmailAuth,
            message: 'Email auth completion is already in flight'
          });
        }
        return completion.promise;
      }

      const promise: Promise<CompleteEmailAuthResult | PendingWalletSelection> =
        this.completeEmailAuthAttempt(attempt, completionParams).catch((error) => {
          const sdkError = toOMSWalletError(error, WalletOperation.completeEmailAuth);
          if (this.activeEmailAuthAttempt === attempt && attempt.completion?.promise === promise) {
            // An unverifiable response may mean the answer was already used, so a retry must
            // start sign-in again rather than resubmit this verifier.
            if (
              sdkError.code === 'OMS_AUTH_COMMITMENT_CONSUMED' ||
              sdkError.code === 'OMS_ATTESTATION_VERIFICATION_FAILED'
            ) {
              this.activeEmailAuthAttempt = undefined;
            } else {
              attempt.completion = undefined;
            }
          }
          throw sdkError;
        });
      attempt.completion = { params: completionParams, promise };
      return promise;
    });
  }

  /**
   * Signs in with an app-provided OIDC ID token.
   *
   * The application is responsible for obtaining the provider ID token and passing
   * the issuer and audience used to mint it. The SDK completes WaaS ID-token auth
   * and then activates an existing wallet or creates one.
   */
  async signInWithOidcIdToken(
    params: ManualWalletSelectionParams<SignInWithOidcIdTokenParams>
  ): Promise<PendingWalletSelection>;
  async signInWithOidcIdToken(
    params: AutomaticWalletSelectionParams<SignInWithOidcIdTokenParams>
  ): Promise<CompleteOidcIdTokenAuthResult>;
  async signInWithOidcIdToken(
    params: SignInWithOidcIdTokenParams
  ): Promise<CompleteOidcIdTokenAuthResult | PendingWalletSelection>;
  async signInWithOidcIdToken(
    params: SignInWithOidcIdTokenParams
  ): Promise<CompleteOidcIdTokenAuthResult | PendingWalletSelection> {
    return this.runOperation(WalletOperation.signInWithOidcIdToken, async () => {
      // Invalid input leaves the current session alone.
      const sessionLifetimeSeconds = this.sessionLifetimeSeconds(
        params.sessionLifetimeSeconds,
        WalletOperation.signInWithOidcIdToken
      );
      const idTokenExpiresAt = oidcIdTokenExpiresAtEpochSeconds(params.idToken);
      const authRevision = await this.beginSignIn(WalletOperation.signInWithOidcIdToken);
      const requireCurrentAuth = () =>
        this.requireCurrentSessionRevision(authRevision, WalletOperation.signInWithOidcIdToken);

      const handle = await oidcIdTokenHandleHash(params.idToken);
      requireCurrentAuth();
      const commitment = await this.authClient.commitVerifier({
        identityType: IdentityType.OIDC,
        authMode: GeneratedAuthMode.IDToken,
        metadata: {
          iss: params.issuer,
          aud: params.audience,
          exp: idTokenExpiresAt.toString()
        },
        handle
      });
      requireCurrentAuth();
      const completeRequest: CompleteAuthRequest = {
        identityType: IdentityType.OIDC,
        authMode: GeneratedAuthMode.IDToken,
        verifier: commitment.verifier,
        answer: params.idToken,
        lifetime: sessionLifetimeSeconds
      };
      const sentAt = Date.now();
      const response = await this.authClient.completeAuth(completeRequest);
      requireCurrentAuth();
      return this.completeWalletAuth(
        response,
        { sentAt, lifetimeSeconds: sessionLifetimeSeconds },
        params.walletType ?? WalletType.Ethereum,
        params.walletSelection ?? 'automatic',
        this.oidcIdTokenSessionAuthFromParams(params, response),
        WalletOperation.signInWithOidcIdToken,
        { validate: requireCurrentAuth }
      );
    });
  }

  /**
   * Starts an OIDC authorization-code redirect flow and returns the provider URL.
   *
   * Store or navigate to the returned `url`, then call `completeOidcRedirectAuth`
   * after the provider redirects back to your application.
   */
  async startOidcRedirectAuth(
    params: StartOidcRedirectAuthParams
  ): Promise<StartOidcRedirectAuthResult> {
    return this.runOperation(WalletOperation.startOidcRedirectAuth, async () => {
      const previousSession = this.session;
      const redirect = this.resolveOidcRedirect(params, 'startOidcRedirectAuth');
      const sessionLifetimeSeconds =
        params.sessionLifetimeSeconds === undefined
          ? undefined
          : this.sessionLifetimeSeconds(
              params.sessionLifetimeSeconds,
              WalletOperation.startOidcRedirectAuth
            );
      const revision = await this.beginSignIn(WalletOperation.startOidcRedirectAuth);
      return this.beginOidcRedirect(redirect, WalletOperation.startOidcRedirectAuth, {
        revision,
        walletType: params.walletType ?? WalletType.Ethereum,
        walletSelection: params.walletSelection,
        sessionLifetimeSeconds,
        loginHint: params.loginHint ?? previousSession?.auth.email
      });
    });
  }

  private resolveOidcRedirect(
    params: StartOidcRedirectLinkParams,
    method: string
  ): ResolvedOidcRedirect {
    const redirectAuthStorage = this.requireRedirectAuthStorage();
    const providerValue = params.provider;
    const provider = resolveOidcProviderConfig(providerValue);
    const isOmsRelayProvider = isOmsRelayOidcProvider(providerValue);
    const providerRedirectUri = isOmsRelayProvider
      ? this.derivedOmsRelayRedirectUri(providerValue.provider)
      : providerValue.providerRedirectUri;
    if (!providerRedirectUri) {
      throw new Error('OIDC provider requires providerRedirectUri');
    }
    requireParamsForOidcProvider(params);
    const omsRelayReturnUri =
      params.omsRelayReturnUri ??
      (isOmsRelayProvider
        ? redirectUriFromCurrentUrl(this.browserCurrentUrl(method, 'omsRelayReturnUri'))
        : undefined);
    return {
      redirectAuthStorage,
      provider,
      authMode: this.resolveOidcAuthMode(provider),
      providerRedirectUri,
      omsRelayReturnUri,
      authorizeParams: isOmsRelayProvider
        ? provider.authorizeParams
        : { ...provider.authorizeParams, ...params.authorizeParams }
    };
  }

  /** Commits the verifier, saves the pending redirect and returns the provider URL. */
  private async beginOidcRedirect(
    redirect: ResolvedOidcRedirect,
    operation: WalletOperation,
    options: {
      /** The session revision the redirect was asked for in. */
      revision: number;
      walletType: WalletType;
      walletSelection?: WalletSelectionBehavior;
      sessionLifetimeSeconds?: number;
      loginHint: string | undefined;
      linkWalletIds?: string[];
    }
  ): Promise<StartOidcRedirectAuthResult> {
    const { provider, authMode, providerRedirectUri, omsRelayReturnUri } = redirect;
    const requireCurrentAuth = () =>
      this.requireCurrentSessionRevision(options.revision, operation);
    requireCurrentAuth();
    const isOAuth2 = provider.identityType === 'oauth2';
    const request: CommitVerifierRequest = {
      identityType: isOAuth2 ? IdentityType.OAuth2 : IdentityType.OIDC,
      authMode: toGeneratedAuthMode(authMode),
      metadata: {
        iss: provider.issuer,
        aud: provider.clientId,
        redirect_uri: providerRedirectUri
      },
      ...(options.linkWalletIds ? { purpose: GeneratedAuthPurpose.Link } : {})
    };
    const response = await this.authClient.commitVerifier(request);
    requireCurrentAuth();
    const signerCredentialId = await this.credentialSigner.credentialId();
    requireCurrentAuth();
    const nonce = generateOidcNonce();
    const state = encodeOidcState({
      nonce,
      scope: this.projectId,
      ...(omsRelayReturnUri ? { redirect_uri: omsRelayReturnUri } : {})
    });

    const pending: PendingOidcRedirectAuth = {
      verifier: response.verifier,
      nonce,
      authMode,
      ...(isOAuth2 ? { identityType: 'oauth2' as const } : {}),
      ...(options.linkWalletIds ? { linkWalletIds: options.linkWalletIds } : {}),
      provider: this.sessionProviderFromOidcProvider(provider),
      providerLabel: this.sessionProviderLabelFromOidcProvider(provider),
      walletType: options.walletType,
      walletSelection: options.walletSelection,
      sessionLifetimeSeconds: options.sessionLifetimeSeconds,
      signerCredentialId,
      signerKeyType: this.credentialSigner.signingAlgorithm,
      expectedCallbackUri: omsRelayReturnUri ?? providerRedirectUri,
      issuer: provider.issuer,
      projectId: this.projectId
    };
    this.savePendingOidcRedirectAuth(redirect.redirectAuthStorage, pending);

    const url = buildOidcAuthorizationUrl({
      authorizationUrl: provider.authorizationUrl,
      clientId: provider.clientId,
      redirectUri: providerRedirectUri,
      scopes: this.resolveOidcScopes(provider),
      state,
      challenge: response.challenge,
      usePkce: authMode === AuthMode.AuthCodePKCE,
      authorizeParams: redirect.authorizeParams,
      loginHint: this.loginHintForProvider(provider, options.loginHint)
    });
    requireCurrentAuth();

    return {
      authorizationUrl: url
    };
  }

  /**
   * Completes an OIDC authorization-code redirect flow.
   *
   * This validates the state nonce persisted by `startOidcRedirectAuth`, completes
   * WaaS auth, and activates an existing wallet or creates a new one.
   */
  async completeOidcRedirectAuth(): Promise<
    CompleteOidcRedirectAuthResult | PendingWalletSelection | void
  >;
  async completeOidcRedirectAuth(
    params: ManualWalletSelectionParams<CompleteOidcRedirectAuthParams>
  ): Promise<PendingWalletSelection | void>;
  async completeOidcRedirectAuth(
    params: AutomaticWalletSelectionParams<CompleteOidcRedirectAuthParams>
  ): Promise<CompleteOidcRedirectAuthResult | void>;
  async completeOidcRedirectAuth(
    params: CompleteOidcRedirectAuthParams
  ): Promise<CompleteOidcRedirectAuthResult | PendingWalletSelection | void>;
  async completeOidcRedirectAuth(
    params: CompleteOidcRedirectAuthParams = {}
  ): Promise<CompleteOidcRedirectAuthResult | PendingWalletSelection | void> {
    return this.runOperation(WalletOperation.completeOidcRedirectAuth, async () => {
      let consumed: PendingOidcRedirectAuth | undefined;
      const authRevision = this.sessionRevision;
      const requireCurrentAuth = () =>
        this.requireCurrentSessionRevision(authRevision, WalletOperation.completeOidcRedirectAuth);

      try {
        const taken = await this.takeOidcRedirectCallback(
          params,
          WalletOperation.completeOidcRedirectAuth,
          'completeOidcRedirectAuth',
          false,
          (pending) => {
            consumed = pending;
          }
        );
        if (!taken) return undefined;
        const { pending, code } = taken;
        const walletSelection = params.walletSelection ?? pending.walletSelection ?? 'automatic';
        const sessionLifetimeSeconds = this.sessionLifetimeSeconds(
          params.sessionLifetimeSeconds ?? pending.sessionLifetimeSeconds,
          WalletOperation.completeOidcRedirectAuth
        );
        requireCurrentAuth();

        const request: CompleteAuthRequest = {
          identityType: pending.identityType === 'oauth2' ? IdentityType.OAuth2 : IdentityType.OIDC,
          authMode: toGeneratedAuthMode(pending.authMode),
          verifier: pending.verifier,
          answer: code,
          lifetime: sessionLifetimeSeconds
        };
        const sentAt = Date.now();
        const response = await this.authClient.completeAuth(request);
        requireCurrentAuth();
        const result = await this.completeWalletAuth(
          response,
          { sentAt, lifetimeSeconds: sessionLifetimeSeconds },
          pending.walletType,
          walletSelection,
          this.oidcRedirectSessionAuthFromPending(pending, response),
          WalletOperation.completeOidcRedirectAuth,
          { validate: requireCurrentAuth }
        );

        if (walletSelection === 'automatic' && !this.activeWalletAccount) {
          throw new Error('OIDC auth completed without an active wallet');
        }

        return result;
      } finally {
        if (consumed) {
          try {
            this.clearConsumedOidcRedirectAuth(consumed);
          } catch {
            // Auth result and primary failure take precedence over best-effort pending-state cleanup.
          }
        }
      }
    });
  }

  /**
   * Reads the provider callback for the pending redirect: undefined when the URL is not its
   * callback, or the redirect is of the other purpose. Marks the pending redirect consumed
   * (`onConsumed`) before anything that can fail, so it is never redeemed twice.
   */
  private async takeOidcRedirectCallback(
    params: CompleteOidcRedirectLinkParams,
    operation: WalletOperation,
    method: string,
    link: boolean,
    onConsumed: (pending: PendingOidcRedirectAuth) => void
  ): Promise<{ pending: PendingOidcRedirectAuth; code: string } | undefined> {
    const callbackUrl = params.callbackUrl ?? this.browserCurrentUrl(method, 'callbackUrl');
    const callback = parseOidcCallbackUrl(callbackUrl);
    const hasCallbackParams = !!(callback.code || callback.state || callback.error);
    if (!hasCallbackParams && params.callbackUrl === undefined) return undefined;

    const redirectAuthStorage = this.requireRedirectAuthStorage();
    if (!callback.state || (!callback.code && !callback.error)) {
      throw new Error('OIDC callback URL is missing code or state');
    }
    const pending = this.loadPendingOidcRedirectAuth(redirectAuthStorage);
    this.validateOidcState(callback.state, pending);
    if (!matchesRedirectUri(callbackUrl, pending.expectedCallbackUri)) return undefined;
    if ((pending.linkWalletIds !== undefined) !== link) return undefined;
    if (pending.consumed) {
      throw new Error('No pending OIDC redirect auth found');
    }
    this.markPendingOidcRedirectAuthConsumed(redirectAuthStorage, pending);
    onConsumed(pending);

    if (params.cleanUrl ?? params.callbackUrl === undefined) {
      this.replaceOidcCallbackUrl(callbackUrl, params.replaceUrl);
    }
    if (callback.error === 'access_denied' || callback.error === 'user_cancelled_authorize') {
      throw new OMSWalletSessionError({
        code: 'OMS_SIGN_IN_CANCELLED',
        operation,
        retryable: false,
        message: 'The sign-in was cancelled.'
      });
    }
    if (callback.error) {
      throw new Error(
        callback.errorDescription || `OIDC provider returned error: ${callback.error}`
      );
    }
    if (!callback.code) {
      throw new Error('OIDC callback URL is missing code or state');
    }
    await this.validatePendingOidcRedirectSigner(pending, operation);
    return { pending, code: callback.code };
  }

  async signInAsGuest(params: SignInAsGuestParams = {}): Promise<WalletActivationResult> {
    return this.runOperation(WalletOperation.signInAsGuest, async () => {
      const operation = WalletOperation.signInAsGuest;
      this.requireGuestSigner(operation);
      const walletType = params.walletType ?? WalletType.Ethereum;
      const revision = await this.beginSignIn(operation);
      this.signerSlot = 'guest';
      try {
        const record = this.loadGuestRecord();
        const { response, sent } = await this.authenticateGuest(revision, operation);
        this.requireCurrentSessionRevision(revision, operation);
        const storedWalletId = record?.walletIds[walletType];
        let wallet: WalletAccount;
        if (storedWalletId) {
          // Never a new wallet in its place: the guest's funds are in this one.
          wallet = await this.requestUseWallet(storedWalletId).catch((error: unknown) => {
            // Any other failure says nothing about the key: the app can retry the sign-in.
            throw isWalletNotFoundError(error) ? guestWalletUnreachable(error, operation) : error;
          });
        } else {
          const owned = (await this.listAllWalletsFromAuthResponse(response)).find(
            (candidate) => candidate.type === walletType
          );
          wallet = owned
            ? await this.requestUseWallet(owned.id)
            : await this.requestCreateWallet(walletType);
        }
        this.requireCurrentSessionRevision(revision, operation);
        this.saveGuestRecord({ ...record?.walletIds, [walletType]: wallet.id }, operation);
        const metadata = await this.sessionMetadataFromAuthResponse(response, sent, {
          type: 'guest',
          email: undefined
        });
        this.requireCurrentSessionRevision(revision, operation);
        return this.activateWallet(wallet, metadata, operation);
      } catch (error) {
        if (this.sessionRevision === revision) this.signerSlot = 'main';
        throw error;
      }
    });
  }

  async deleteGuestAccount(): Promise<void> {
    return this.runOperation(WalletOperation.deleteGuestAccount, async () => {
      const operation = WalletOperation.deleteGuestAccount;
      // A guest session, or a guest sign-in still running. An account's sign-in is left alone.
      const guestSigningIn = this.signerSlot === 'guest' && !this.activeWalletAccount;
      if (this.sessionAuth?.type === 'guest' || guestSigningIn) {
        await this.clearSession({ operation });
      }
      // An upgraded guest's key signs the linked account's session; it goes when that session ends.
      if (this.signerSlot !== 'guest') await this.guestSigner?.clear?.();
      try {
        this.storage.delete(this.storageKeys.guest);
      } catch (error) {
        throw new OMSWalletStorageError({
          operation,
          message: 'Guest account cleanup failed',
          cause: error
        });
      }
    });
  }

  /** The identities linked to the active wallet. */
  async listAccounts(): Promise<LinkedAccount[]> {
    return this.runOperation(WalletOperation.listAccounts, async () => {
      await this.requireActiveSession(WalletOperation.listAccounts);
      const walletId = this.walletId;
      const accounts: LinkedAccount[] = [];
      let cursor: string | undefined;
      do {
        const response = await this.client.listAccounts({
          walletId,
          ...(cursor ? { page: { cursor } } : {})
        });
        await this.requireSameActiveWalletSession(walletId, WalletOperation.listAccounts);
        if (!Array.isArray(response.accounts)) {
          throw invalidResponseError('ListAccounts response is missing accounts');
        }
        accounts.push(...response.accounts.map(fromGeneratedAccount));
        cursor = response.page?.cursor || undefined;
      } while (cursor);
      return accounts;
    });
  }

  /**
   * Sends a one-time code to `email` to link it to the active wallet. Pass the code to
   * `completeEmailLink`. Linking needs a sign-in less than 10 minutes old
   * (`OMS_STEP_UP_REQUIRED` otherwise).
   */
  async startEmailLink(params: StartEmailLinkParams): Promise<void> {
    return this.runOperation(WalletOperation.startEmailLink, async () => {
      const walletId = this.walletId;
      await this.requireActiveSession(WalletOperation.startEmailLink);
      this.activeEmailLinkAttempt = undefined;
      const walletIds = await this.linkWalletIds(walletId, WalletOperation.startEmailLink);
      const revision = this.sessionRevision;
      const response = await this.authClient.commitVerifier({
        identityType: IdentityType.Email,
        authMode: GeneratedAuthMode.OTP,
        metadata: {},
        handle: params.email,
        purpose: GeneratedAuthPurpose.Link
      });
      this.requireCurrentSessionRevision(revision, WalletOperation.startEmailLink);
      this.activeEmailLinkAttempt = {
        verifier: response.verifier,
        challenge: response.challenge,
        walletIds,
        email: params.email,
        revision
      };
    });
  }

  /** Links the email `startEmailLink` sent the code to. The signed-in identity stays signed in. */
  async completeEmailLink(params: CompleteEmailLinkParams): Promise<void> {
    return this.runOperation(WalletOperation.completeEmailLink, async () => {
      const attempt = this.activeEmailLinkAttempt;
      if (!attempt || attempt.revision !== this.sessionRevision) {
        throw new OMSWalletSessionError({
          operation: WalletOperation.completeEmailLink,
          message: 'No email link in progress. Call startEmailLink first.'
        });
      }
      await this.requireActiveSession(WalletOperation.completeEmailLink);
      const answer = await hashEmailAuthAnswer(attempt.challenge, params.code);
      try {
        await this.linkAccount(
          attempt.walletIds,
          {
            identityType: IdentityType.Email,
            authMode: GeneratedAuthMode.OTP,
            verifier: attempt.verifier,
            answer
          },
          (response) => this.emailSessionAuthFromResponse(response, attempt.email),
          WalletOperation.completeEmailLink
        );
      } catch (error) {
        const code = toOMSWalletError(error, WalletOperation.completeEmailLink).code;
        if (
          code === 'OMS_AUTH_COMMITMENT_CONSUMED' ||
          code === 'OMS_ATTESTATION_VERIFICATION_FAILED'
        ) {
          this.activeEmailLinkAttempt = undefined;
        }
        throw error;
      }
      if (this.activeEmailLinkAttempt === attempt) this.activeEmailLinkAttempt = undefined;
    });
  }

  /** Links the identity of an app-provided OIDC ID token to the active wallet. */
  async linkOidcIdToken(params: LinkOidcIdTokenParams): Promise<void> {
    return this.runOperation(WalletOperation.linkOidcIdToken, async () => {
      const walletId = this.walletId;
      await this.requireActiveSession(WalletOperation.linkOidcIdToken);
      const walletIds = await this.linkWalletIds(walletId, WalletOperation.linkOidcIdToken);
      const revision = this.sessionRevision;
      const commitment = await this.authClient.commitVerifier({
        identityType: IdentityType.OIDC,
        authMode: GeneratedAuthMode.IDToken,
        metadata: {
          iss: params.issuer,
          aud: params.audience,
          exp: oidcIdTokenExpiresAtEpochSeconds(params.idToken).toString()
        },
        handle: await oidcIdTokenHandleHash(params.idToken),
        purpose: GeneratedAuthPurpose.Link
      });
      this.requireCurrentSessionRevision(revision, WalletOperation.linkOidcIdToken);
      await this.linkAccount(
        walletIds,
        {
          identityType: IdentityType.OIDC,
          authMode: GeneratedAuthMode.IDToken,
          verifier: commitment.verifier,
          answer: params.idToken
        },
        (response) => this.oidcIdTokenSessionAuthFromParams(params, response),
        WalletOperation.linkOidcIdToken
      );
    });
  }

  /**
   * Starts a redirect that links the provider account to the active wallet; finish it on the
   * callback page with `completeOidcRedirectLink`. `completeOidcRedirectAuth` ignores it.
   */
  async startOidcRedirectLink(
    params: StartOidcRedirectLinkParams
  ): Promise<StartOidcRedirectAuthResult> {
    return this.runOperation(WalletOperation.startOidcRedirectLink, async () => {
      const walletId = this.walletId;
      const revision = this.sessionRevision;
      const redirect = this.resolveOidcRedirect(params, 'startOidcRedirectLink');
      await this.requireActiveSession(WalletOperation.startOidcRedirectLink);
      const linkWalletIds = await this.linkWalletIds(
        walletId,
        WalletOperation.startOidcRedirectLink
      );
      return this.beginOidcRedirect(redirect, WalletOperation.startOidcRedirectLink, {
        revision,
        walletType: this.activeWalletAccount!.type,
        loginHint: params.loginHint,
        linkWalletIds
      });
    });
  }

  /**
   * Completes a redirect `startOidcRedirectLink` started. Resolves `false` when the URL is not
   * that redirect's callback.
   */
  async completeOidcRedirectLink(params: CompleteOidcRedirectLinkParams = {}): Promise<boolean> {
    return this.runOperation(WalletOperation.completeOidcRedirectLink, async () => {
      let consumed: PendingOidcRedirectAuth | undefined;
      try {
        const taken = await this.takeOidcRedirectCallback(
          params,
          WalletOperation.completeOidcRedirectLink,
          'completeOidcRedirectLink',
          true,
          (pending) => {
            consumed = pending;
          }
        );
        if (!taken) return false;
        const { pending, code } = taken;
        await this.requireActiveSession(WalletOperation.completeOidcRedirectLink);
        const walletIds = pending.linkWalletIds!;
        if (!walletIds.includes(this.walletId)) {
          throw new OMSWalletSessionError({
            operation: WalletOperation.completeOidcRedirectLink,
            message: 'The active wallet changed since the link started'
          });
        }
        await this.linkAccount(
          walletIds,
          {
            identityType:
              pending.identityType === 'oauth2' ? IdentityType.OAuth2 : IdentityType.OIDC,
            authMode: toGeneratedAuthMode(pending.authMode),
            verifier: pending.verifier,
            answer: code
          },
          (response) => this.oidcRedirectSessionAuthFromPending(pending, response),
          WalletOperation.completeOidcRedirectLink
        );
        return true;
      } finally {
        if (consumed) {
          try {
            this.clearConsumedOidcRedirectAuth(consumed);
          } catch {
            // The link result and primary failure take precedence over best-effort cleanup.
          }
        }
      }
    });
  }

  /**
   * Removes an identity's access to the active wallet. The signed-in identity cannot unlink
   * itself, and a guest cannot unlink anyone. Sign-ins of that identity already under way keep
   * their access until they end; revoke them with `listAccess` and `revokeAccess`.
   */
  async unlinkAccount(params: UnlinkAccountParams): Promise<void> {
    return this.runOperation(WalletOperation.unlinkAccount, async () => {
      const walletId = this.walletId;
      const identity = toGeneratedIdentity(params.identity);
      await this.requireActiveSession(WalletOperation.unlinkAccount);
      await this.client.unlinkAccount({
        walletId: this.requireCallWallet(walletId, WalletOperation.unlinkAccount),
        identity
      });
    });
  }

  /**
   * Browser convenience wrapper that starts an OIDC redirect and navigates to the provider.
   */
  async signInWithOidcRedirect(params: SignInWithOidcRedirectParams): Promise<void> {
    return this.runOperation(WalletOperation.signInWithOidcRedirect, async () => {
      // Checked here as well so that the error names this operation.
      requireParamsForOidcProvider(params);
      const providerParams = isOmsRelayOidcProvider(params.provider)
        ? {
            provider: params.provider,
            omsRelayReturnUri:
              params.omsRelayReturnUri ??
              redirectUriFromCurrentUrl(
                params.currentUrl ?? this.browserCurrentUrl('signInWithOidcRedirect', 'currentUrl')
              )
          }
        : { provider: params.provider, authorizeParams: params.authorizeParams };
      const result = await this.startOidcRedirectAuth({
        ...providerParams,
        walletType: params.walletType,
        walletSelection: params.walletSelection,
        sessionLifetimeSeconds: params.sessionLifetimeSeconds,
        loginHint: params.loginHint
      });
      const assignUrl = params.assignUrl ?? this.browserAssignUrl();
      assignUrl(result.authorizationUrl);
    });
  }

  async signOut(): Promise<void> {
    return this.runOperation(WalletOperation.signOut, () =>
      this.clearSession({ operation: WalletOperation.signOut })
    );
  }

  async listWallets(): Promise<Array<WalletAccount>> {
    return this.runOperation(WalletOperation.listWallets, async () => {
      await this.requireWalletSelectionOrActiveSession(WalletOperation.listWallets);
      return this.listAllWallets();
    });
  }

  async useWallet(params: { walletId: string }): Promise<WalletActivationResult> {
    return this.runOperation(WalletOperation.useWallet, async () => {
      const context = await this.activeWalletActivationContext(WalletOperation.useWallet);
      const wallet = await this.requestUseWallet(params.walletId);
      await this.requireActiveWalletActivationContextStillActive(
        context,
        WalletOperation.useWallet
      );
      return this.activateWallet(wallet, context.metadata, WalletOperation.useWallet, true);
    });
  }

  async claimWallet(params: { walletId: string }): Promise<WalletActivationResult> {
    return this.runOperation(WalletOperation.claimWallet, async () => {
      const context = await this.activeWalletActivationContext(WalletOperation.claimWallet);
      const wallet = await this.requestClaimWallet(params.walletId);
      await this.requireActiveWalletActivationContextStillActive(
        context,
        WalletOperation.claimWallet
      );
      return this.activateWallet(wallet, context.metadata, WalletOperation.claimWallet, true);
    });
  }

  async createWallet(
    params: { walletType?: WalletType; reference?: string } = {}
  ): Promise<WalletActivationResult> {
    return this.runOperation(WalletOperation.createWallet, async () => {
      const context = await this.activeWalletActivationContext(WalletOperation.createWallet);
      const wallet = await this.requestCreateWallet(
        params.walletType ?? WalletType.Ethereum,
        params.reference
      );
      await this.requireActiveWalletActivationContextStillActive(
        context,
        WalletOperation.createWallet
      );
      return this.activateWallet(wallet, context.metadata, WalletOperation.createWallet, true);
    });
  }

  async importWallet(params: ImportWalletParams): Promise<WalletActivationResult> {
    return this.runOperation(WalletOperation.importWallet, async () => {
      const context = await this.walletImportActivationContext(
        params.type,
        WalletOperation.importWallet
      );
      return this.runWalletImportActivation(context, WalletOperation.importWallet, async () => {
        const privateKey = walletImportPlaintext(params);
        const recipientKey = await this.getWalletImportRecipientKeyUnchecked(
          WalletImportCipherSuiteValues.MlKem768X25519Sha256Aes256Gcm,
          WalletOperation.importWallet
        );
        let encryptedKey: Awaited<ReturnType<typeof sealWalletImportPrivateKey>>;
        try {
          encryptedKey = await sealWalletImportPrivateKey(recipientKey.publicKey, privateKey);
        } finally {
          privateKey.fill(0);
        }
        const wallet = await this.requestImportWallet({
          walletType: params.type,
          reference: params.reference,
          keyMaterial: {
            keyId: recipientKey.keyId,
            cipherSuite: recipientKey.cipherSuite,
            ...encryptedKey
          }
        });
        await this.requireWalletImportActivationContextStillActive(
          context,
          WalletOperation.importWallet
        );
        return this.activateWallet(
          wallet,
          context.metadata,
          WalletOperation.importWallet,
          context.type === 'active'
        );
      });
    });
  }

  async getWalletImportRecipientKey(params: {
    cipherSuite: WalletImportCipherSuite;
  }): Promise<WalletImportRecipientKey> {
    return this.runOperation(WalletOperation.getWalletImportRecipientKey, () =>
      this.getWalletImportRecipientKeyUnchecked(
        params.cipherSuite,
        WalletOperation.getWalletImportRecipientKey
      )
    );
  }

  async importEncryptedWallet(
    params: ImportEncryptedWalletParams
  ): Promise<WalletActivationResult> {
    return this.runOperation(WalletOperation.importEncryptedWallet, async () => {
      const context = await this.walletImportActivationContext(
        params.walletType,
        WalletOperation.importEncryptedWallet
      );
      return this.runWalletImportActivation(
        context,
        WalletOperation.importEncryptedWallet,
        async () => {
          validateWalletImportReference(params.reference);
          const wallet = await this.requestImportWallet(params);
          await this.requireWalletImportActivationContextStillActive(
            context,
            WalletOperation.importEncryptedWallet
          );
          return this.activateWallet(
            wallet,
            context.metadata,
            WalletOperation.importEncryptedWallet,
            context.type === 'active'
          );
        }
      );
    });
  }

  async getIdToken(params: GetIdTokenParams = {}): Promise<string> {
    return this.runOperation(WalletOperation.getIdToken, async () => {
      const walletId = this.walletId;
      const fields = {
        ttlSeconds: params.ttlSeconds,
        customClaims: jsonCopy(params.customClaims)
      };
      await this.requireActiveSession(WalletOperation.getIdToken);
      const request: GetIDTokenRequest = {
        ...fields,
        walletId: this.requireCallWallet(walletId, WalletOperation.getIdToken)
      };
      const response = await this.client.getIDToken(request);
      return response.idToken;
    });
  }

  /**
   * Ends the session in this client. `keepSharedState` leaves the stored session, pending OIDC redirect
   * state, and signer key alone because a newer session elsewhere (another tab) owns them.
   */
  private async clearSession(
    options: {
      clearStorage?: boolean;
      keepSharedState?: boolean;
      /**
       * The session ended on its own (expiry, or a signer that no longer holds its key), not by a
       * sign-out or new sign-in here: only a signing key that is still this session's is deleted,
       * and pending redirect state, which may belong to a sign-in started elsewhere, is kept.
       */
      automatic?: boolean;
      /** The change listeners hear of; `signedOut` by default. */
      end?: SessionChange;
      operation?: WalletOperation;
    } = {}
  ): Promise<void> {
    const sessionCredentialId =
      this.sessionSignerCredentialId ?? this.activePendingWalletSelection?.signerCredentialId;
    const endingAuth = this.sessionAuth;
    const endingSlot = this.signerSlot;
    const keepSharedState = options.keepSharedState ?? false;
    const clearStorage = !keepSharedState && (options.clearStorage ?? true);
    // A sign-out or new sign-in makes an earlier expiry old news, whether or not a change is published.
    if (!options.automatic) this.latestExpiredChange = undefined;
    let storageFailure: unknown;
    if (keepSharedState) {
      // Nothing shared to clean up.
    } else if (clearStorage) {
      try {
        this.storage.delete(this.storageKeys.session);
      } catch (error) {
        storageFailure = error;
      }
      if (!options.automatic) {
        try {
          this.clearPendingOidcRedirectAuth();
        } catch (error) {
          storageFailure ??= error;
        }
      }
    } else if (!options.automatic) {
      try {
        this.clearPendingOidcRedirectAuth();
      } catch (error) {
        storageFailure = error;
      }
    }
    this.resetSessionStateInMemory();
    this.signerSlot = 'main';
    const revision = this.sessionRevision;
    try {
      if (!keepSharedState) {
        // The guest key outlives a guest session: it is the guest's only way back in. Once the
        // guest was upgraded it is an ordinary session key, and goes when the session ends.
        if (endingSlot === 'guest') {
          if (endingAuth && endingAuth.type !== 'guest') {
            await this.clearSessionSignerKey(sessionCredentialId, 'guest');
          }
        } else if (options.automatic) {
          await this.clearSessionSignerKey(sessionCredentialId);
        }
        if (!options.automatic) await this.mainSigner.clear?.();
      }
    } finally {
      // Listeners hear of the end once its cleanup is done, so a sign-in they start keeps its new
      // key; a newer change made meanwhile publishes its own.
      if (this.sessionRevision === revision) {
        this.publishSessionChange(options.end ?? { reason: 'signedOut' });
      }
    }
    if (storageFailure !== undefined) {
      throw new OMSWalletStorageError({
        operation: options.operation,
        message: 'Wallet session cleanup failed',
        cause: storageFailure
      });
    }
  }

  /** Ends this client's session and pending sign-in in memory, leaving storage and the signer alone. */
  private resetSessionStateInMemory(): void {
    this.sessionRevision += 1;
    this.sessionEnd.abort();
    this.sessionEnd = new AbortController();
    this.activeWalletAccount = undefined;
    this.sessionExpiresAt = undefined;
    this.sessionAuth = undefined;
    this.sessionSignerCredentialId = undefined;
    this.sessionSignerKeyType = undefined;
    this.sessionExpiryBounds = undefined;
    this.activePendingWalletSelection = undefined;
    this.activeEmailAuthAttempt = undefined;
    this.unsettledGuestUpgrade = undefined;
    this.lastCredentialRefreshAt = undefined;
    this.sessionReadRetryDelayMs = CREDENTIAL_REFRESH_RETRY_MIN_MS;
    this.clearSessionExpiryTimer();
    this.cancelSessionRead?.();
    this.cancelSessionRead = undefined;
    this.sessionReadPending = false;
  }

  /**
   * Deletes the signing key of a session that ended. The default signers' keys are shared with
   * other tabs, and one may already hold a newer sign-in's key, so only a key that is still
   * `credentialId` is deleted, in one IndexedDB transaction; without IndexedDB the key is only in
   * this signer's memory. A custom signer is cleared as before.
   */
  private clearSessionSignerKey(
    credentialId: string | undefined,
    slot: 'main' | 'guest' = 'main'
  ): Promise<void> | undefined {
    const guest = slot === 'guest';
    const signer = guest ? this.guestSigner : this.mainSigner;
    if (!(guest ? this.usesDefaultGuestSigner : this.usesDefaultSigner)) return signer?.clear?.();
    if (credentialId === undefined) return undefined;
    const recordId = guest
      ? this.storageKeys.webCryptoGuestCredential
      : this.storageKeys.webCryptoCredential;
    return deleteStoredWebCryptoCredential(recordId, credentialId).then(async (deleted) => {
      if (!deleted) await signer?.clear?.();
    });
  }

  private clearPendingOidcRedirectAuth(): void {
    this.redirectAuthStorage?.delete(this.storageKeys.redirectAuth);
  }

  /** Removes the redirect a completion redeemed, unless a newer start has replaced it. */
  private clearConsumedOidcRedirectAuth({ nonce }: PendingOidcRedirectAuth): void {
    const storage = this.requireRedirectAuthStorage();
    if (this.loadPendingOidcRedirectAuth(storage).nonce === nonce) {
      this.clearPendingOidcRedirectAuth();
    }
  }

  async signMessage(input: SignMessageParams): Promise<string> {
    // Copied before the check: the request must sign exactly the message that was checked.
    const params = { network: input.network, message: input.message };
    if (isReservedMessage(params.message)) {
      throw new OMSWalletValidationError({
        operation: WalletOperation.signMessage,
        message: `Messages that start with "${RESERVED_MESSAGE_PREFIX}" are reserved for OMS Wallet extensions`
      });
    }
    return this.signEthereumMessage(params);
  }

  /**
   * Signs a message reserved for OMS Wallet extensions. Not part of `WalletClient`: extensions reach
   * it through the context `OMSWallet.extend` passes them.
   */
  async signReservedMessage(input: SignMessageParams): Promise<string> {
    const params = { network: input.network, message: input.message };
    if (!isReservedMessage(params.message)) {
      throw new OMSWalletValidationError({
        operation: WalletOperation.signMessage,
        message: `Reserved messages must start with "${RESERVED_MESSAGE_PREFIX}"`
      });
    }
    if (this.sessionAuth?.type === 'guest') {
      throw new OMSWalletValidationError({
        operation: WalletOperation.signMessage,
        message: 'A guest session cannot sign OMS Wallet extension messages'
      });
    }
    return this.signEthereumMessage(params);
  }

  private async signEthereumMessage(params: SignMessageParams): Promise<string> {
    return this.runOperation(WalletOperation.signMessage, async () => {
      // Read before any await: the call acts for the wallet active when it was made, with the
      // arguments it was made with.
      const walletId = this.walletId;
      const network = requireNetworkId(params.network).toString();
      const message = params.message;
      await this.requireActiveEthereumSession(WalletOperation.signMessage);
      const request: SignMessageRequest = {
        network,
        walletId: this.requireCallWallet(walletId, WalletOperation.signMessage),
        message
      };
      const response = await this.client.signMessage(request);
      return response.signature;
    });
  }

  async signSolanaMessage(params: SignSolanaMessageParams): Promise<string> {
    return this.runOperation(WalletOperation.signSolanaMessage, async () => {
      // Read before any await: the call acts for the wallet active when it was made, with the
      // arguments it was made with.
      const walletId = this.walletId;
      const message = params.message;
      await this.requireActiveSolanaSession(WalletOperation.signSolanaMessage);
      const request: SignMessageRequest = {
        network: '',
        walletId: this.requireCallWallet(walletId, WalletOperation.signSolanaMessage),
        message
      };
      const response = await this.client.signMessage(request);
      return response.signature;
    });
  }

  async signTypedData(params: SignTypedDataParams): Promise<string> {
    return this.runOperation(WalletOperation.signTypedData, async () => {
      // Read before any await: the call acts for the wallet active when it was made, with the
      // arguments it was made with.
      const walletId = this.walletId;
      const network = requireNetworkId(params.network).toString();
      const typedData = typedDataJson(params.typedData);
      await this.requireActiveEthereumSession(WalletOperation.signTypedData);
      const request: SignTypedDataRequest = {
        network,
        walletId: this.requireCallWallet(walletId, WalletOperation.signTypedData),
        typedData
      };
      const response = await this.client.signTypedData(request);
      return response.signature;
    });
  }

  async isValidMessageSignature(params: IsValidMessageSignatureParams): Promise<boolean> {
    return this.verifyMessage(
      WalletOperation.isValidMessageSignature,
      WalletType.Ethereum,
      'Ethereum',
      params
    );
  }

  async isValidSolanaMessageSignature(
    params: IsValidSolanaMessageSignatureParams
  ): Promise<boolean> {
    return this.verifyMessage(
      WalletOperation.isValidSolanaMessageSignature,
      WalletType.Solana,
      'Solana',
      params
    );
  }

  async isValidTypedDataSignature(params: IsValidTypedDataSignatureParams): Promise<boolean> {
    return this.verifyTypedData(
      WalletOperation.isValidTypedDataSignature,
      WalletType.Ethereum,
      'Ethereum',
      params
    );
  }

  async signTronMessage(params: SignTronMessageParams): Promise<string> {
    return this.runOperation(WalletOperation.signTronMessage, async () => {
      // Read before any await: the call acts for the wallet active when it was made, with the
      // arguments it was made with.
      const walletId = this.walletId;
      const message = params.message;
      await this.requireActiveTronSession(WalletOperation.signTronMessage);
      const request: SignMessageRequest = {
        network: '',
        walletId: this.requireCallWallet(walletId, WalletOperation.signTronMessage),
        message
      };
      const response = await this.client.signMessage(request);
      return response.signature;
    });
  }

  async signTronTypedData(params: SignTronTypedDataParams): Promise<string> {
    return this.runOperation(WalletOperation.signTronTypedData, async () => {
      // Read before any await: the call acts for the wallet active when it was made, with the
      // arguments it was made with.
      const walletId = this.walletId;
      const typedData = typedDataJson(params.typedData);
      await this.requireActiveTronSession(WalletOperation.signTronTypedData);
      const request: SignTypedDataRequest = {
        network: '',
        walletId: this.requireCallWallet(walletId, WalletOperation.signTronTypedData),
        typedData
      };
      const response = await this.client.signTypedData(request);
      return response.signature;
    });
  }

  async isValidTronMessageSignature(params: IsValidTronMessageSignatureParams): Promise<boolean> {
    return this.verifyMessage(
      WalletOperation.isValidTronMessageSignature,
      WalletType.Tron,
      'Tron',
      params
    );
  }

  async isValidTronTypedDataSignature(
    params: IsValidTronTypedDataSignatureParams
  ): Promise<boolean> {
    return this.verifyTypedData(
      WalletOperation.isValidTronTypedDataSignature,
      WalletType.Tron,
      'Tron',
      params
    );
  }

  async sendTransaction(params: SendNativeTransactionParams): Promise<SendTransactionResponse>;
  async sendTransaction(params: SendDataTransactionParams): Promise<SendTransactionResponse>;
  async sendTransaction<
    const abi extends Abi | readonly unknown[],
    functionName extends ContractFunctionName<abi> | undefined = ContractFunctionName<abi>
  >(params: SendContractTransactionParams<abi, functionName>): Promise<SendTransactionResponse>;
  async sendTransaction(params: SendTransactionParams): Promise<SendTransactionResponse> {
    return this.runOperation(WalletOperation.sendTransaction, async () => {
      const call = this.captureSendCall(params);
      const network = Object.freeze({ ...params.network });
      const { onPrepared } = params;
      requireAddressChecksum(params.to, 'to');
      requireWeiValue(params.value);
      const data =
        'abi' in params ? encodeFunctionData(params as EncodeFunctionDataParameters) : params.data;
      const fields = {
        network: requireNetworkId(network).toString(),
        to: params.to,
        value: (params.value ?? 0n).toString(),
        data,
        mode: toGeneratedTransactionMode(params.mode ?? TransactionMode.Relayer)
      };
      // Invalid options fail before anything is prepared.
      if (call.waitForStatus !== false) {
        this.validateTransactionStatusPollingOptions(call.statusPolling);
      }
      await this.requireActiveEthereumSession(WalletOperation.sendTransaction);

      const request: PrepareEthereumTransactionRequest = {
        ...fields,
        walletId: this.requireCallWallet(call.wallet.id, WalletOperation.sendTransaction)
      };

      const prepared = await this.client.prepareEthereumTransaction(request);
      return this.executePreparedTransaction({
        ...call,
        operation: WalletOperation.sendTransaction,
        prepared,
        network,
        onPrepared
      });
    });
  }

  async sendSolanaTransfer(params: SendSolanaTransferParams): Promise<SendTransactionResponse> {
    return this.runOperation(WalletOperation.sendSolanaTransfer, async () => {
      const operation = WalletOperation.sendSolanaTransfer;
      const call = this.captureSendCall(params);
      const network = params.network;
      const fields = {
        network,
        asset: params.asset,
        recipient: { address: params.to },
        amount: params.amount.toString(),
        mode: toGeneratedTransactionMode(params.mode ?? TransactionMode.Relayer)
      };
      await this.requireActiveSolanaSession(operation);

      const request: PrepareSolanaTransferRequest = {
        ...fields,
        walletId: this.requireCallWallet(call.wallet.id, operation)
      };

      const prepared = await this.client.prepareSolanaTransfer(request);
      return this.executePreparedTransaction({
        ...call,
        operation,
        prepared,
        network
      });
    });
  }

  async sendTronTransaction(params: SendTronTransactionParams): Promise<SendTransactionResponse> {
    return this.runOperation(WalletOperation.sendTronTransaction, async () => {
      const operation = WalletOperation.sendTronTransaction;
      const call = this.captureSendCall(params);
      const { network, maxBurn, data } = params;
      // `data` is forwarded as given: omitted means a TRX transfer, while any value (even '0x')
      // makes this a contract call.
      const fields = {
        network,
        to: params.to,
        value: (params.value ?? 0n).toString(),
        ...(data === undefined ? {} : { data }),
        mode: toGeneratedTransactionMode(TransactionMode.Native),
        maxBurn: tronMaxBurnRequest(maxBurn)
      };
      await this.requireActiveTronSession(operation);

      const request: PrepareTronTransactionRequest = {
        ...fields,
        walletId: this.requireCallWallet(call.wallet.id, operation)
      };

      const prepared = await this.client.prepareTronTransaction(request);
      requireTronMaxBurnFits(prepared, maxBurn);
      return this.executePreparedTransaction({
        ...call,
        operation,
        prepared,
        network
      });
    });
  }

  async callTronContract(params: CallTronContractParams): Promise<SendTransactionResponse> {
    return this.runOperation(WalletOperation.callTronContract, async () => {
      const operation = WalletOperation.callTronContract;
      const call = this.captureSendCall(params);
      const { network, maxBurn } = params;
      const fields = {
        network,
        contract: params.contractAddress,
        method: params.method,
        args: jsonCopy(params.args),
        mode: toGeneratedTransactionMode(TransactionMode.Native),
        maxBurn: tronMaxBurnRequest(maxBurn)
      };
      await this.requireActiveTronSession(operation);
      requireContractMethodName(fields.method);

      const request: PrepareTronContractCallRequest = {
        ...fields,
        walletId: this.requireCallWallet(call.wallet.id, operation)
      };

      const prepared = await this.client.prepareTronContractCall(request);
      requireTronMaxBurnFits(prepared, maxBurn);
      return this.executePreparedTransaction({
        ...call,
        operation,
        prepared,
        network
      });
    });
  }

  async callContract(params: {
    network: Network;
    contractAddress: Address;
    method: string;
    args?: Array<AbiArg>;
    mode?: TransactionMode;
    selectFeeOption?: FeeOptionSelector;
    waitForStatus?: boolean;
    statusPolling?: TransactionStatusPollingOptions;
  }): Promise<SendTransactionResponse> {
    return this.runOperation(WalletOperation.callContract, async () => {
      const operation = WalletOperation.callContract;
      const call = this.captureSendCall(params);
      const network = Object.freeze({ ...params.network });
      const fields = {
        network: requireNetworkId(network).toString(),
        contract: params.contractAddress,
        method: params.method,
        args: jsonCopy(params.args),
        mode: toGeneratedTransactionMode(params.mode ?? TransactionMode.Relayer)
      };
      requireAddressChecksum(fields.contract, 'contractAddress');
      requireArgAddressChecksums(fields.args);
      await this.requireActiveEthereumSession(operation);
      requireContractMethodName(fields.method);

      const request: PrepareEthereumContractCallRequest = {
        ...fields,
        walletId: this.requireCallWallet(call.wallet.id, operation)
      };

      const prepared = await this.client.prepareEthereumContractCall(request);
      return this.executePreparedTransaction({
        ...call,
        operation,
        prepared,
        network
      });
    });
  }

  async getTransactionStatus(params: { txnId: string }): Promise<TransactionStatusResponse> {
    return this.runOperation(WalletOperation.getTransactionStatus, async () =>
      fromGeneratedTransactionStatusResponse(
        await this.client.transactionStatus({ txnId: params.txnId } as TransactionStatusRequest)
      )
    );
  }

  async inspectRemoteCredential(params: {
    credentialId: string;
  }): Promise<RemoteCredentialMetadata> {
    return this.runOperation(WalletOperation.inspectRemoteCredential, async () => {
      const response = await this.publicClient.inspectCredential({
        scope: this.projectId,
        credentialId: params.credentialId
      });
      return fromGeneratedRemoteCredentialMetadata(response.metadata);
    });
  }

  async authorizeRemoteAccess(
    params: AuthorizeRemoteAccessParams
  ): Promise<AuthorizedRemoteAccess> {
    return this.runOperation(WalletOperation.authorizeRemoteAccess, async () => {
      const walletId = this.walletId;
      const fields = {
        credentialId: params.credentialId,
        grants: { entries: jsonCopy(params.grants.map(toGeneratedSmartSessionGrant)) },
        expiry: params.expiresAt,
        chainId: requireNetworkId(params.network).toString(),
        sessionId: params.sessionId
      };
      await this.requireActiveEthereumSession(WalletOperation.authorizeRemoteAccess);
      const request: AuthorizeRemoteAccessRequest = {
        ...fields,
        walletId: this.requireCallWallet(walletId, WalletOperation.authorizeRemoteAccess)
      };
      const response = await this.client.authorizeRemoteAccess(request);
      await this.requireSameActiveWalletSession(walletId, WalletOperation.authorizeRemoteAccess);
      return {
        walletId,
        sessionId: response.sessionId,
        expiresAt: response.expiry
      };
    });
  }

  async listAccess(params: ListAccessParams = {}): Promise<AccessGrant[]> {
    return this.runOperation(WalletOperation.listAccess, async () => {
      const grants: AccessGrant[] = [];
      for await (const page of this.listAccessPagesUnchecked(params, WalletOperation.listAccess)) {
        grants.push(...page.grants);
      }
      return grants;
    });
  }

  async listAccessPage(params: ListAccessPageParams = {}): Promise<AccessGrantPage> {
    return this.runOperation(WalletOperation.listAccessPage, async () => {
      await this.requireActiveSession(WalletOperation.listAccessPage);
      const walletId = this.walletId;
      return this.requestListAccessPage(
        walletId,
        params,
        params.cursor || undefined,
        WalletOperation.listAccessPage
      );
    });
  }

  async *listAccessPages(params: ListAccessParams = {}): AsyncIterable<AccessGrantPage> {
    const revision = this.sessionRevision;
    const hadActiveSession = this.activeWalletAccount !== undefined;
    try {
      yield* this.listAccessPagesUnchecked(params, WalletOperation.listAccessPages);
    } catch (error) {
      throw await this.operationError(
        error,
        WalletOperation.listAccessPages,
        revision,
        hadActiveSession
      );
    }
  }

  async getRemoteAccessSession(params: { sessionId: string }): Promise<RemoteAccessSession> {
    return this.runOperation(WalletOperation.getRemoteAccessSession, async () => {
      await this.requireActiveSession(WalletOperation.getRemoteAccessSession);
      if (!params.sessionId.trim()) throw new Error('sessionId is required');
      const walletId = this.walletId;
      const response = await this.client.getSession({ sessionId: params.sessionId });
      await this.requireSameActiveWalletSession(walletId, WalletOperation.getRemoteAccessSession);
      const session = fromGeneratedRemoteAccessSession(response.session);
      if (session.walletId !== walletId) {
        throw new Error('Session does not belong to the active wallet');
      }
      return session;
    });
  }

  async getRemoteAccessSessionUsage(params: {
    sessionId: string;
    network: Network;
  }): Promise<SmartSessionGrantUsage[]> {
    return this.runOperation(WalletOperation.getRemoteAccessSessionUsage, async () => {
      await this.requireActiveSession(WalletOperation.getRemoteAccessSessionUsage);
      if (!params.sessionId.trim()) throw new Error('sessionId is required');
      const walletId = this.walletId;
      const response = await this.client.getSessionUsage({
        sessionId: params.sessionId,
        network: requireNetworkId(params.network).toString()
      });
      await this.requireSameActiveWalletSession(
        walletId,
        WalletOperation.getRemoteAccessSessionUsage
      );
      return fromGeneratedSmartSessionGrantUsages(response.entries);
    });
  }

  async revokeAccess(params: RevokeAccessParams): Promise<void> {
    return this.runOperation(WalletOperation.revokeAccess, async () => {
      const walletId = this.walletId;
      const { credentialId, sessionId } = params;
      await this.requireActiveSession(WalletOperation.revokeAccess);
      // A guest wallet's only direct binding is the guest key's own; revoking it loses the wallet.
      if (this.sessionAuth?.type === 'guest' && sessionId === undefined) {
        throw new OMSWalletValidationError({
          operation: WalletOperation.revokeAccess,
          message:
            'A guest cannot revoke its own access: the guest wallet would be lost. Use signOut to keep it or deleteGuestAccount to discard it.'
        });
      }
      const request: RevokeAccessRequest = {
        targetCredentialId: credentialId,
        walletId: this.requireCallWallet(walletId, WalletOperation.revokeAccess),
        sessionId
      };

      await this.client.revokeAccess(request);
    });
  }

  private requireGuestSigner(operation: WalletOperation): CredentialSigner {
    if (!this.guestSigner) {
      throw new OMSWalletValidationError({
        operation,
        message: 'Guest sign-in with a custom credentialSigner requires guestCredentialSigner'
      });
    }
    return this.guestSigner;
  }

  /**
   * Signs in with the guest key, which must be the signer in use. The key signs in again whenever
   * the credential ends, so a guest always gets the default lifetime.
   */
  private async authenticateGuest(
    revision: number,
    operation: WalletOperation
  ): Promise<{
    response: CompleteAuthResponse;
    sent: CompleteAuthSent;
  }> {
    const lifetimeSeconds = DEFAULT_SESSION_LIFETIME_SECONDS;
    const commitment = await this.authClient.commitVerifier({
      identityType: IdentityType.Device,
      authMode: GeneratedAuthMode.Device,
      metadata: {}
    });
    this.requireCurrentSessionRevision(revision, operation);
    const sentAt = Date.now();
    const response = await this.authClient.completeAuth({
      identityType: IdentityType.Device,
      authMode: GeneratedAuthMode.Device,
      verifier: commitment.verifier,
      answer: '',
      lifetime: lifetimeSeconds
    });
    if (response.identity?.type !== IdentityType.Device) {
      throw invalidResponseError('Guest sign-in returned a non-device identity');
    }
    return { response, sent: { sentAt, lifetimeSeconds } };
  }

  /**
   * Signs the guest in again with its key and binds the active wallet to the new sign-in. With
   * `bindOwnedWallets`, it first binds every other wallet the guest owns. Returns the IDs bound.
   * Call it inside `withGuestKey`.
   */
  private async refreshGuestSession(
    operation: WalletOperation,
    bindOwnedWallets: boolean
  ): Promise<string[]> {
    const revision = this.sessionRevision;
    const activeWalletId = this.walletId;
    const { response, sent } = await this.authenticateGuest(revision, operation);
    this.requireCurrentSessionRevision(revision, operation);
    const bound: string[] = [];
    if (bindOwnedWallets) {
      const owned = await this.listAllWalletsFromAuthResponse(response);
      this.requireCurrentSessionRevision(revision, operation);
      for (const walletId of new Set(owned.map((wallet) => wallet.id))) {
        if (walletId === activeWalletId) continue;
        try {
          await this.requestUseWallet(walletId);
          bound.push(walletId);
        } catch (error) {
          // Linked to another account since. Any other failure fails the link: a wallet left out
          // of it would stay with the guest key alone, which goes when the upgraded session ends.
          if (!isWalletNotFoundError(error)) throw error;
        }
      }
    }
    const metadata = await this.sessionMetadataFromAuthResponse(response, sent, {
      type: 'guest',
      email: undefined
    });
    let walletId: string;
    let wallet: WalletAccount;
    do {
      // The app may switch wallets meanwhile: the one active at the end is bound and kept.
      walletId = this.walletId;
      wallet = await this.requestUseWallet(walletId).catch((error: unknown) => {
        throw isWalletNotFoundError(error) ? guestWalletUnreachable(error, operation) : error;
      });
      this.requireCurrentSessionRevision(revision, operation);
    } while (walletId !== this.walletId);
    this.requireStoredSession(metadata.signerCredentialId, operation);
    this.persistSession(wallet, metadata, operation, { reason: 'expiryUpdated' });
    return [...new Set([...bound, activeWalletId, walletId])];
  }

  /**
   * Keeps a guest session going past its credential's end by signing in again with the guest key.
   * Resolves whether the session continues.
   */
  private reauthenticateGuest(session: SessionSnapshot): Promise<boolean> {
    if (
      session.auth.type !== 'guest' ||
      this.signerSlot !== 'guest' ||
      !session.wallet ||
      this.activeWalletAccount?.id !== session.wallet.id
    ) {
      return Promise.resolve(false);
    }
    if (!this.guestReauthentication) {
      const revision = this.sessionRevision;
      // Tabs share the guest key: one signs in again, the others adopt its stored session.
      const signInAgain = () =>
        withWebLock(`oms-wallet-guest-reauth:${this.storageKeys.scope}`, undefined, async () => {
          if (this.sessionRevision !== revision) return false;
          // An upgrade that finished first leaves a fresh account session.
          if (this.sessionAuth?.type !== 'guest') return true;
          // A key that is gone would sign in as a new guest, who cannot reach this wallet.
          if (!(await this.sessionSignerMatches())) return false;
          // Signed out in another tab: follow that instead of signing in again.
          if (!this.storage.get(this.storageKeys.session)) {
            await this.reconcileOnceWithStoredSession();
            return false;
          }
          if (this.adoptRenewedGuestSession()) return true;
          await this.refreshGuestSession(WalletOperation.signInAsGuest, false);
          return true;
        });
      const attempt = this.withGuestKey(signInAgain).catch(() => false);
      this.guestReauthentication = attempt;
      void attempt.finally(() => {
        if (this.guestReauthentication === attempt) this.guestReauthentication = undefined;
      });
    }
    return this.guestReauthentication;
  }

  /** Takes the later expiry of a guest sign-in another tab stored for this key. */
  private adoptRenewedGuestSession(): boolean {
    const stored = this.loadStoredSessionRecord()?.record;
    const current = this.activeSessionSnapshot();
    if (
      !stored ||
      !current ||
      this.sessionSignerCredentialId === undefined ||
      stored.auth.type !== 'guest' ||
      stored.signerSlot !== 'guest' ||
      stored.wallet.id !== current.wallet?.id ||
      normalizeCredentialId(stored.signerCredentialId) !==
        normalizeCredentialId(this.sessionSignerCredentialId) ||
      !(Date.parse(stored.expiresAt) > Math.max(Date.now(), Date.parse(current.expiresAt)))
    ) {
      return false;
    }
    this.sessionExpiresAt = stored.expiresAt;
    this.sessionExpiryBounds = storedSessionExpiryBounds(stored);
    this.lastCredentialRefreshAt = Date.now();
    this.scheduleSessionExpiry({ ...current, expiresAt: stored.expiresAt });
    this.publishSessionChange({ reason: 'expiryUpdated' });
    return true;
  }

  /**
   * The wallets a link adds the account to: `walletId`, the wallet the link was called for, or for a
   * guest every guest wallet, after signing in again so the link passes the step-up check.
   */
  private async linkWalletIds(walletId: string, operation: WalletOperation): Promise<string[]> {
    this.requireCallWallet(walletId, operation);
    if (this.sessionAuth?.type !== 'guest') return [walletId];
    const revision = this.sessionRevision;
    return this.withGuestKey(async () => {
      this.requireCurrentSessionRevision(revision, operation);
      if (this.unsettledGuestUpgrade) await this.settleGuestUpgrade(operation);
      if (this.sessionAuth?.type !== 'guest') return [this.requireCallWallet(walletId, operation)];
      return this.refreshGuestSession(operation, true);
    });
  }

  /** Runs `action` once no other guest sign-in or guest link is running. */
  private withGuestKey<T>(action: () => Promise<T>): Promise<T> {
    const result = this.guestKeyQueue.then(action);
    this.guestKeyQueue = result.catch(() => {});
    return result;
  }

  /**
   * Links the verified account to `walletIds`. A guest's session switches to that account, which
   * replaces the guest on its wallets; the guest key keeps signing the session.
   */
  private async linkAccount(
    walletIds: string[],
    request: Omit<LinkAndSwitchAccountRequest, 'walletIds' | 'lifetime'>,
    authOf: (response: LinkedSignIn) => OMSWalletSessionAuth,
    operation: WalletOperation
  ): Promise<void> {
    const revision = this.sessionRevision;
    if (this.sessionAuth?.type === 'guest') {
      const upgraded = await this.withGuestKey(async () => {
        this.requireCurrentSessionRevision(revision, operation);
        const unsettled = this.unsettledGuestUpgrade;
        if (unsettled && (await this.settleGuestUpgrade(operation))) {
          return unsettled.verifier === request.verifier;
        }
        if (this.sessionAuth?.type !== 'guest') return false;
        await this.upgradeGuest(walletIds, request, authOf, operation);
        return true;
      });
      if (upgraded) return;
    }
    await this.authClient.linkAccount({ ...request, walletIds });
  }

  /** Moves the guest's wallets, session and key to the verified account. */
  private async upgradeGuest(
    walletIds: string[],
    request: Omit<LinkAndSwitchAccountRequest, 'walletIds' | 'lifetime'>,
    authOf: (response: LinkedSignIn) => OMSWalletSessionAuth,
    operation: WalletOperation
  ): Promise<void> {
    const revision = this.sessionRevision;
    const lifetimeSeconds = DEFAULT_SESSION_LIFETIME_SECONDS;
    const linkAndSwitch = async (ids: string[]): Promise<void> => {
      const sent = { sentAt: Date.now(), lifetimeSeconds };
      const signal = new AbortController().signal;
      this.unsettledGuestUpgrade = {
        revision,
        identityType: request.identityType,
        verifier: request.verifier,
        sent,
        authOf
      };
      let response: CompleteAuthResponse;
      try {
        response = await this.authClient.linkAndSwitchAccount(
          { ...request, walletIds: ids, lifetime: lifetimeSeconds },
          undefined,
          signal
        );
      } catch (error) {
        const sdkError = toOMSWalletError(error, operation);
        if (this.sessionRevision !== revision) throw error;
        if (!wasRequestSent(signal) || !isUpgradeOutcomeUnknown(sdkError)) {
          this.unsettledGuestUpgrade = undefined;
          throw error;
        }
        // An answer that failed attestation fails the call; the next attempt asks WaaS again.
        if (sdkError.code === 'OMS_ATTESTATION_VERIFICATION_FAILED') throw error;
        if (await this.settleGuestUpgrade(operation).catch(() => false)) return;
        throw error;
      }
      this.requireCurrentSessionRevision(revision, operation);
      await this.finishGuestUpgrade(response, sent, authOf(response), operation, false);
    };
    try {
      await linkAndSwitch(walletIds);
    } catch (error) {
      // A guest sign-in after the upgrade would take the key back from the account.
      if (this.sessionAuth?.type !== 'guest') throw error;
      // A guest sign-in since the link started leaves the other wallets unbound (`Unauthorized`).
      const needsSignIn =
        isUnauthorizedError(error) ||
        toOMSWalletError(error, operation).code === 'OMS_STEP_UP_REQUIRED';
      if (!needsSignIn) throw error;
      await linkAndSwitch(await this.refreshGuestSession(operation, true));
    }
  }

  /**
   * Asks WaaS whose key signs this session, after an upgrade whose answer was lost, and finishes the
   * upgrade if it is the account's. Resolves whether it is. The requests are attested like the
   * upgrade itself: believing a false answer would end with the guest key deleted.
   */
  private async settleGuestUpgrade(operation: WalletOperation): Promise<boolean> {
    const unsettled = this.unsettledGuestUpgrade!;
    const { revision } = unsettled;
    const walletId = this.walletId;
    await this.authClient.useWallet({ walletId });
    let caller: Account | undefined;
    let cursor: string | undefined;
    do {
      const page = await this.authClient.listAccounts({
        walletId,
        ...(cursor ? { page: { cursor } } : {})
      });
      caller = page.accounts?.find((account) => account.isCaller);
      cursor = page.page?.cursor || undefined;
    } while (!caller && cursor);
    this.requireCurrentSessionRevision(revision, operation);
    if (caller?.identity?.type === IdentityType.Device) {
      this.unsettledGuestUpgrade = undefined;
      return false;
    }
    if (!caller || caller.identity?.type !== unsettled.identityType) {
      throw invalidResponseError('ListAccounts response does not name the linked account');
    }
    const { credential } = await this.authClient.getCredential();
    if (!credential || !Number.isFinite(Date.parse(credential.expiresAt))) {
      throw invalidResponseError('Credential expiry response is invalid');
    }
    this.requireCurrentSessionRevision(revision, operation);
    const signIn = { identity: caller.identity, email: caller.email, credential };
    await this.finishGuestUpgrade(
      signIn,
      unsettled.sent,
      unsettled.authOf(signIn),
      operation,
      this.walletId === walletId
    );
    return true;
  }

  /** Makes the session the account's. WaaS has switched the key, so nothing here undoes that. */
  private async finishGuestUpgrade(
    response: Pick<CompleteAuthResponse, 'credential'>,
    sent: CompleteAuthSent,
    auth: OMSWalletSessionAuth,
    operation: WalletOperation,
    walletBound: boolean
  ): Promise<void> {
    const revision = this.sessionRevision;
    const metadata = await this.sessionMetadataFromAuthResponse(response, sent, auth);
    this.requireCurrentSessionRevision(revision, operation);
    this.requireStoredSession(metadata.signerCredentialId, operation);
    // Stored before the wallet is bound, so a page closed now does not restore a guest.
    this.persistSession(this.activeWalletAccount!, metadata, operation, null);
    this.unsettledGuestUpgrade = undefined;
    try {
      this.storage.delete(this.storageKeys.guest);
    } catch {
      // The upgrade stands; a stale guest record only points at wallets the key no longer reaches.
    }
    try {
      // The switch leaves the session's wallet bindings dormant.
      if (!walletBound) await this.bindWalletAfterUpgrade(revision, operation);
    } finally {
      if (this.sessionRevision === revision) this.publishSessionChange({ reason: 'signedIn' });
    }
  }

  private async bindWalletAfterUpgrade(
    revision: number,
    operation: WalletOperation
  ): Promise<void> {
    for (let attempt = 0; ; attempt += 1) {
      try {
        await this.requestUseWallet(this.walletId);
        return;
      } catch (error) {
        const sdkError = toOMSWalletError(error, operation);
        const waitMs = UPGRADE_BIND_BACKOFF_MS[attempt];
        if (!sdkError.retryable || waitMs === undefined) throw error;
        await this.delay(waitMs);
        this.requireCurrentSessionRevision(revision, operation);
      }
    }
  }

  private loadGuestRecord(): StoredGuestRecord | undefined {
    let serialized: string | null;
    try {
      serialized = this.storage.get(this.storageKeys.guest);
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
    const expectedScope = this.sessionScope();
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

  private saveGuestRecord(
    walletIds: StoredGuestRecord['walletIds'],
    operation: WalletOperation
  ): void {
    const stored: StoredGuestRecord = { version: 1, scope: this.sessionScope(), walletIds };
    try {
      this.storage.set(this.storageKeys.guest, JSON.stringify(stored));
    } catch (error) {
      throw new OMSWalletStorageError({
        operation,
        message: 'Guest account persistence failed',
        cause: error
      });
    }
  }

  /**
   * Requests a new wallet of the requested type from WaaS for the authenticated user. Does not
   * activate or persist it.
   */
  private async requestCreateWallet(type: WalletType, reference?: string): Promise<WalletAccount> {
    const params: CreateWalletRequest = {
      networkFamily: toGeneratedNetworkFamily(type),
      reference
    };
    const response = await this.client.createWallet(params).catch((error: unknown) => {
      throw walletOutcomeUnconfirmed(error, 'created');
    });
    return fromGeneratedWallet(response.wallet);
  }

  private async getWalletImportRecipientKeyUnchecked(
    cipherSuite: WalletImportCipherSuite,
    operation: WalletOperation
  ): Promise<WalletImportRecipientKey> {
    await this.requireWalletSelectionOrActiveSession(operation);
    const client = this.requireWalletImportClient();
    const response = await client.getRecipientKey({
      purpose: GeneratedTransportPurpose.WalletImport,
      suite: toGeneratedWalletImportCipherSuite(cipherSuite)
    });
    await this.requireWalletSelectionOrActiveSession(operation);
    if (!response.keyId.trim() || !response.publicKey.trim()) {
      throw new Error('Wallet import recipient-key response is incomplete');
    }
    return {
      keyId: response.keyId,
      cipherSuite,
      publicKey: requireBase64(response.publicKey, 'recipient publicKey')
    };
  }

  private async requestImportWallet(params: ImportEncryptedWalletParams): Promise<WalletAccount> {
    const client = this.requireWalletImportClient();
    if (!params.keyMaterial.keyId.trim()) throw new Error('keyMaterial.keyId is required');
    const keyMaterial: HPKEPayload = {
      keyId: params.keyMaterial.keyId,
      suite: toGeneratedWalletImportCipherSuite(params.keyMaterial.cipherSuite),
      encapsulatedKey: requireBase64(
        params.keyMaterial.encapsulatedKey,
        'keyMaterial.encapsulatedKey'
      ),
      ciphertext: requireBase64(params.keyMaterial.ciphertext, 'keyMaterial.ciphertext')
    };
    const response = await client
      .importWallet({
        networkFamily: toGeneratedNetworkFamily(params.walletType),
        format: GeneratedKeyFormat.PrivateKey,
        keyMaterial,
        reference: params.reference
      })
      .catch((error: unknown) => {
        throw walletOutcomeUnconfirmed(error, 'imported');
      });
    return fromGeneratedWallet(response.wallet);
  }

  private requireWalletImportClient(): WaasClient {
    if (!this.walletImportClient) {
      throw new Error('Wallet import is unavailable for this WaaS environment');
    }
    return this.walletImportClient;
  }

  /**
   * Requests an existing wallet by its server-side ID from WaaS. Does not activate or persist it.
   */
  private async requestUseWallet(walletId: string): Promise<WalletAccount> {
    const params: UseWalletRequest = { walletId };
    const response = await this.client.useWallet(params);
    return fromGeneratedWallet(response.wallet);
  }

  /**
   * Claims a preallocated wallet for the authenticated user. WaaS grants the session credential
   * access to it. Does not activate or persist it.
   */
  private async requestClaimWallet(walletId: string): Promise<WalletAccount> {
    const params: ClaimWalletRequest = { walletId };
    const response = await this.client.claimWallet(params).catch((error: unknown) => {
      throw walletOutcomeUnconfirmed(error, 'claimed');
    });
    return fromGeneratedWallet(response.wallet);
  }

  /**
   * Activates `wallet` and persists the session. `inActiveSession`: another wallet of the active
   * session is replaced. An expiry read may have moved the expiry since `metadata` was captured, so
   * the session's current expiry, bounds, and last read are kept; only the wallet changes.
   */
  private activateWallet(
    wallet: WalletAccount,
    metadata: WalletSessionMetadata,
    operation?: WalletOperation,
    inActiveSession = false
  ): WalletActivationResult {
    const current = inActiveSession ? this.currentSessionMetadata() : undefined;
    const isSameSession =
      !!current &&
      !!this.activeWalletAccount &&
      normalizeCredentialId(current.signerCredentialId) ===
        normalizeCredentialId(metadata.signerCredentialId) &&
      current.signerKeyType === metadata.signerKeyType;
    if (inActiveSession) this.requireStoredSession(metadata.signerCredentialId, operation);
    this.persistSession(wallet, isSameSession && current ? current : metadata, operation);
    this.activePendingWalletSelection = undefined;
    return { wallet: cloneWalletAccount(wallet) };
  }

  private async completeWalletAuth(
    response: CompleteAuthResponse,
    sent: CompleteAuthSent,
    walletType: WalletType,
    walletSelection: WalletSelectionBehavior,
    auth: OMSWalletSessionAuth,
    operation: WalletOperation,
    guard?: WalletAuthCommitGuard
  ): Promise<CompleteWalletAuthResult | PendingWalletSelection> {
    const metadata = await this.sessionMetadataFromAuthResponse(response, sent, auth);
    const wallets = await this.listAllWalletsFromAuthResponse(response);
    // CompleteAuth is the only place WaaS reports preallocated wallets; ListWallets omits them.
    const claimableWallets = (response.claimable ?? []).map(fromGeneratedWallet);
    const credential = fromGeneratedAccessGrant(response.credential);
    const candidateWallets = wallets.filter((wallet) => wallet.type === walletType);
    const requireCurrentAuth = () => guard?.validate();

    requireCurrentAuth();
    this.activePendingWalletSelection = undefined;

    if (walletSelection === 'manual') {
      const selection = await this.createPendingWalletSelection(
        {
          walletType,
          wallets: candidateWallets,
          claimableWallets: claimableWallets.filter((wallet) => wallet.type === walletType),
          credential,
          metadata
        },
        requireCurrentAuth
      );
      return selection;
    }

    // An owned wallet wins; otherwise claim a preallocated wallet before creating a new one.
    const wallet = candidateWallets[0];
    const claimable = wallet
      ? undefined
      : claimableWallets.find((claimableWallet) => claimableWallet.type === walletType);
    const selectedWallet = wallet
      ? await this.requestUseWallet(wallet.id)
      : claimable
        ? await this.requestClaimWallet(claimable.id)
        : await this.requestCreateWallet(walletType);
    requireCurrentAuth();
    const activated = this.activateWallet(selectedWallet, metadata, operation);
    const resultWallets = wallet ? wallets : [...wallets, activated.wallet];

    return {
      wallet: activated.wallet,
      wallets: resultWallets,
      claimableWallets: claimable
        ? claimableWallets.filter((claimableWallet) => claimableWallet.id !== claimable.id)
        : claimableWallets,
      credential
    };
  }

  private async completeEmailAuthAttempt(
    attempt: ActiveEmailAuthAttempt,
    params: EmailAuthCompletionParams
  ): Promise<CompleteEmailAuthResult | PendingWalletSelection> {
    this.requireActiveEmailAuthAttempt(attempt, WalletOperation.completeEmailAuth);
    const answer = await hashEmailAuthAnswer(attempt.challenge, params.code);
    this.requireActiveEmailAuthAttempt(attempt, WalletOperation.completeEmailAuth);

    const request: CompleteAuthRequest = {
      identityType: IdentityType.Email,
      authMode: GeneratedAuthMode.OTP,
      verifier: attempt.verifier,
      answer,
      lifetime: attempt.sessionLifetimeSeconds
    };
    const sentAt = Date.now();
    const response = await this.authClient.completeAuth(request);
    this.requireActiveEmailAuthAttempt(attempt, WalletOperation.completeEmailAuth);
    const result = await this.completeWalletAuth(
      response,
      { sentAt, lifetimeSeconds: attempt.sessionLifetimeSeconds },
      params.walletType,
      params.walletSelection,
      this.emailSessionAuthFromResponse(response, attempt.email),
      WalletOperation.completeEmailAuth,
      {
        validate: () =>
          this.requireActiveEmailAuthAttempt(attempt, WalletOperation.completeEmailAuth)
      }
    );
    this.clearEmailAuthAttempt(attempt);
    return result;
  }

  private async *listAccessPagesUnchecked(
    params: ListAccessParams,
    operation: WalletOperation
  ): AsyncIterable<AccessGrantPage> {
    await this.requireActiveSession(operation);
    const walletId = this.walletId;

    let cursor: string | undefined;
    do {
      const page = await this.requestListAccessPage(walletId, params, cursor, operation);
      cursor = page.page?.cursor;
      yield page;
    } while (cursor);
  }

  private async requestListAccessPage(
    walletId: string,
    params: ListAccessParams,
    cursor: string | undefined,
    operation: WalletOperation
  ): Promise<AccessGrantPage> {
    await this.requireSameActiveWalletSession(walletId, operation);
    const request: ListAccessRequest = {
      walletId,
      page: this.buildListAccessPage(params.pageSize, cursor),
      type: this.toGeneratedCredentialType(params.type)
    };
    const response = await this.client.listAccess(request);
    await this.requireSameActiveWalletSession(walletId, operation);

    const grants = response.credentials.map(fromGeneratedAccessGrant);
    const limit = response.page?.limit;
    const nextCursor = response.page?.cursor || undefined;
    if (limit === undefined && nextCursor === undefined) return { grants };
    return {
      grants,
      page: {
        ...(limit === undefined ? {} : { limit }),
        ...(nextCursor === undefined ? {} : { cursor: nextCursor })
      }
    };
  }

  private buildListAccessPage(
    pageSize: number | undefined,
    cursor: string | undefined
  ): ListAccessRequest['page'] | undefined {
    if (pageSize === undefined && cursor === undefined) {
      return undefined;
    }

    return {
      limit: pageSize,
      cursor
    };
  }

  private async listAllWallets(startCursor?: string): Promise<Array<WalletAccount>> {
    const wallets: Array<WalletAccount> = [];
    let cursor = startCursor;
    do {
      const request: ListWalletsRequest = cursor ? { page: { cursor } } : {};
      const response = await this.client.listWallets(request);
      wallets.push(...response.wallets.map(fromGeneratedWallet));
      cursor = response.page?.cursor || undefined;
    } while (cursor);
    return wallets;
  }

  private async listAllWalletsFromAuthResponse(
    response: CompleteAuthResponse
  ): Promise<Array<WalletAccount>> {
    const wallets = response.wallets.map(fromGeneratedWallet);
    const cursor = response.page?.cursor || undefined;
    return cursor ? wallets.concat(await this.listAllWallets(cursor)) : wallets;
  }

  private toGeneratedCredentialType(type: ListAccessParams['type']): CredentialType | undefined {
    if (type === undefined) {
      return undefined;
    }
    return type === 'direct' ? CredentialType.Direct : CredentialType.Remote;
  }

  /**
   * Saves wallet metadata and makes it this client's session, publishing `change`. The
   * non-extractable credential key is owned by the signer.
   */
  private persistSession(
    wallet: WalletAccount,
    metadata: WalletSessionMetadata,
    operation?: WalletOperation,
    /** `null` leaves publishing the change to the caller. */
    change: SessionChange | null = { reason: 'activation' }
  ): void {
    const record: StoredSessionRecord = {
      version: 2,
      scope: this.sessionScope(),
      wallet: cloneWalletAccount(wallet),
      expiresAt: metadata.expiresAt,
      auth: cloneSessionAuth(metadata.auth),
      signerCredentialId: metadata.signerCredentialId,
      signerKeyType: metadata.signerKeyType,
      ...(metadata.expiryBounds
        ? { expiryCeiling: new Date(metadata.expiryBounds.expiryCeilingMs).toISOString() }
        : {}),
      ...(this.signerSlot === 'guest' ? { signerSlot: 'guest' as const } : {})
    };
    // Sign-in reads the expiry; activating another wallet keeps the session's last read.
    const isActiveSessionExpiry =
      this.activeWalletAccount !== undefined && this.sessionExpiresAt === metadata.expiresAt;
    try {
      this.storage.set(this.storageKeys.session, JSON.stringify(record));
    } catch (error) {
      throw new OMSWalletStorageError({
        operation,
        message: 'Wallet session persistence failed',
        cause: error
      });
    }

    this.activeWalletAccount = cloneWalletAccount(wallet);
    this.sessionExpiresAt = metadata.expiresAt;
    this.sessionAuth = cloneSessionAuth(metadata.auth);
    this.sessionSignerCredentialId = metadata.signerCredentialId;
    this.sessionSignerKeyType = metadata.signerKeyType;
    this.sessionExpiryBounds = metadata.expiryBounds && { ...metadata.expiryBounds };
    if (!isActiveSessionExpiry) this.lastCredentialRefreshAt = metadata.signInSentAt ?? Date.now();
    this.scheduleSessionExpiry(this.sessionFromMetadata(this.activeWalletAccount, metadata));
    if (change) this.publishSessionChange(change);
  }

  /**
   * A change to the active session never creates the stored record or overwrites another sign-in's:
   * with its record gone or replaced, another tab ended this session, which this client now follows.
   */
  private requireStoredSession(signerCredentialId: string, operation?: WalletOperation): void {
    const stored = this.loadStoredSessionRecord()?.record;
    if (
      stored &&
      normalizeCredentialId(stored.signerCredentialId) === normalizeCredentialId(signerCredentialId)
    ) {
      return;
    }
    this.reconcileWithStoredSession();
    throw new OMSWalletSessionError({ operation, message: 'Active wallet session changed' });
  }

  private loadStoredSessionRecord(): LoadedSessionRecord | undefined {
    const serialized = this.storage.get(this.storageKeys.session);
    if (!serialized) return undefined;
    const record = this.parseStoredSessionRecord(serialized);
    if (!record) {
      this.storage.delete(this.storageKeys.session);
      return undefined;
    }
    return { serialized, record };
  }

  /**
   * Parses a stored session record of this client's scope. Undefined for an invalid record, a
   * version 1 record (SDK 0.3.x, which carries no wallet type: the user signs in again), another
   * scope's, or one without the expiry bounds (pre-release 0.4.0 builds).
   */
  private parseStoredSessionRecord(serialized: string): StoredSessionRecord | undefined {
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
        (parsed.signerSlot !== undefined && (parsed.signerSlot !== 'guest' || !this.guestSigner)) ||
        typeof scope.projectId !== 'string' ||
        typeof scope.walletApiUrl !== 'string' ||
        typeof scope.indexerGatewayUrl !== 'string' ||
        !auth
      ) {
        return undefined;
      }

      const expectedScope = this.sessionScope();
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

  private sessionScope(): StoredSessionRecord['scope'] {
    return {
      projectId: this.projectId,
      walletApiUrl: this.environment.walletApiUrl,
      indexerGatewayUrl: this.environment.indexerGatewayUrl
    };
  }

  private currentSessionMetadata(): WalletSessionMetadata | undefined {
    if (
      !this.sessionExpiresAt ||
      !this.sessionAuth ||
      !this.sessionSignerCredentialId ||
      !this.sessionSignerKeyType
    )
      return undefined;
    return {
      expiresAt: this.sessionExpiresAt,
      auth: cloneSessionAuth(this.sessionAuth),
      signerCredentialId: this.sessionSignerCredentialId,
      signerKeyType: this.sessionSignerKeyType,
      ...(this.sessionExpiryBounds ? { expiryBounds: { ...this.sessionExpiryBounds } } : {})
    };
  }

  private async activeWalletActivationContext(
    operation: WalletOperation
  ): Promise<ActiveWalletActivationContext> {
    const revision = this.sessionRevision;
    await this.requireActiveSession(operation);
    const metadata = this.currentSessionMetadata();
    if (!metadata) {
      throw new OMSWalletSessionError({
        operation,
        message: noSessionMessage
      });
    }
    return {
      revision,
      walletId: this.walletId,
      metadata
    };
  }

  private async walletImportActivationContext(
    walletType: WalletType,
    operation: WalletOperation
  ): Promise<WalletImportActivationContext> {
    const pending = this.activePendingWalletSelection;
    if (pending) {
      if (pending.walletType !== walletType) {
        throw new Error(`Pending wallet selection requires a ${pending.walletType} wallet`);
      }
      return {
        type: 'pending',
        selectionId: pending.id,
        metadata: pending.metadata
      };
    }

    const active = await this.activeWalletActivationContext(operation);
    return { type: 'active', ...active };
  }

  private async runWalletImportActivation<T>(
    context: WalletImportActivationContext,
    operation: WalletOperation,
    action: () => Promise<T>
  ): Promise<T> {
    if (context.type === 'active') {
      return action();
    }

    const pending = this.activePendingWalletSelection;
    if (!pending || pending.id !== context.selectionId) {
      throw new OMSWalletSelectionError({
        code: 'OMS_WALLET_SELECTION_STALE',
        operation,
        message: 'Pending wallet selection is no longer active'
      });
    }
    return this.runPendingWalletSelectionAction(pending, operation, action);
  }

  private async requireWalletImportActivationContextStillActive(
    context: WalletImportActivationContext,
    operation: WalletOperation
  ): Promise<void> {
    if (context.type === 'active') {
      await this.requireActiveWalletActivationContextStillActive(context, operation);
      return;
    }
    const pending = this.activePendingWalletSelection;
    if (!pending || pending.id !== context.selectionId) {
      throw new OMSWalletSelectionError({
        code: 'OMS_WALLET_SELECTION_STALE',
        operation,
        message: 'Pending wallet selection is no longer active'
      });
    }
    await this.requireActivePendingWalletSelection(pending, operation);
  }

  private async requireActiveWalletActivationContextStillActive(
    context: ActiveWalletActivationContext,
    operation: WalletOperation
  ): Promise<void> {
    await this.requireSameActiveWalletSession(context.walletId, operation);
    // A new sign-in of the same account has the same wallet.
    if (this.sessionRevision !== context.revision) {
      throw new OMSWalletSessionError({ operation, message: 'Active wallet session changed' });
    }
  }

  /**
   * `walletId`, the wallet that was active when the call was made, if it is still active. A call
   * never acts for a wallet that became active while it waited; requests carry this ID, so WaaS
   * acts on that wallet even if another one becomes active later.
   */
  private requireCallWallet(walletId: string, operation: WalletOperation): string {
    if (this.walletId !== walletId) {
      throw new OMSWalletSessionError({ operation, message: 'Active wallet session changed' });
    }
    return walletId;
  }

  private async requireSameActiveWalletSession(
    walletId: string,
    operation: WalletOperation
  ): Promise<void> {
    await this.requireActiveSession(operation);
    if (this.walletId !== walletId) {
      throw new OMSWalletSessionError({
        operation,
        message: 'Active wallet session changed'
      });
    }
  }

  private async requireWalletSelectionOrActiveSession(operation: WalletOperation): Promise<void> {
    if (this.activePendingWalletSelection) {
      await this.requireActivePendingWalletSelection(this.activePendingWalletSelection, operation);
      return;
    }

    if (this.walletId) {
      await this.requireActiveSession(operation);
      return;
    }

    throw new OMSWalletSessionError({
      operation,
      message: noSessionMessage
    });
  }

  private currentEmailAuthAttempt(operation: WalletOperation): ActiveEmailAuthAttempt {
    if (!this.activeEmailAuthAttempt) {
      throw new OMSWalletSessionError({
        operation,
        message: 'No email sign-in in progress. Call startEmailAuth first.'
      });
    }

    return this.activeEmailAuthAttempt;
  }

  private requireActiveEmailAuthAttempt(
    attempt: ActiveEmailAuthAttempt,
    operation: WalletOperation
  ): void {
    if (this.activeEmailAuthAttempt !== attempt) {
      throw new OMSWalletSessionError({
        operation,
        message: 'Email auth attempt is no longer active'
      });
    }
  }

  private clearEmailAuthAttempt(attempt: ActiveEmailAuthAttempt | undefined): void {
    if (attempt && this.activeEmailAuthAttempt === attempt) {
      this.activeEmailAuthAttempt = undefined;
    }
  }

  private async createPendingWalletSelection(
    params: {
      walletType: WalletType;
      wallets: Array<WalletAccount>;
      claimableWallets: Array<WalletAccount>;
      credential: WalletCredential;
      metadata: WalletSessionMetadata;
    },
    beforeCommit?: () => void
  ): Promise<PendingWalletSelection> {
    const signerCredentialId = await this.credentialSigner.credentialId();
    beforeCommit?.();
    const selectionSession: ActivePendingWalletSelection = {
      id: `pending-${this.nextPendingWalletSelectionId++}`,
      inFlight: false,
      signerCredentialId,
      signerKeyType: this.credentialSigner.signingAlgorithm,
      walletType: params.walletType,
      metadata: params.metadata
    };
    this.activePendingWalletSelection = selectionSession;
    this.scheduleSessionExpiry(this.sessionFromMetadata(undefined, params.metadata));

    const wallets = params.wallets.map((wallet) => ({ ...wallet }));
    const claimableWallets = params.claimableWallets.map((wallet) => ({ ...wallet }));
    const credential = { ...params.credential };

    return new PendingWalletSelectionImpl(
      params.walletType,
      wallets,
      claimableWallets,
      credential,
      async (walletId) => {
        const operation = WalletOperation.pendingWalletSelectionSelectWallet;
        await this.requireActivePendingWalletSelection(selectionSession, operation);
        const wallet = await this.requestUseWallet(walletId);
        await this.requireActivePendingWalletSelection(selectionSession, operation);
        return this.activateWallet(wallet, selectionSession.metadata, operation);
      },
      async (reference) => {
        const operation = WalletOperation.pendingWalletSelectionCreateAndSelectWallet;
        await this.requireActivePendingWalletSelection(selectionSession, operation);
        const wallet = await this.requestCreateWallet(selectionSession.walletType, reference);
        await this.requireActivePendingWalletSelection(selectionSession, operation);
        return this.activateWallet(wallet, selectionSession.metadata, operation);
      },
      async (walletId) => {
        const operation = WalletOperation.pendingWalletSelectionClaimAndSelectWallet;
        await this.requireActivePendingWalletSelection(selectionSession, operation);
        const wallet = await this.requestClaimWallet(walletId);
        await this.requireActivePendingWalletSelection(selectionSession, operation);
        return this.activateWallet(wallet, selectionSession.metadata, operation);
      },
      (operation, action) =>
        this.runPendingWalletSelectionAction(selectionSession, operation, action)
    );
  }

  private async runPendingWalletSelectionAction<T>(
    selectionSession: ActivePendingWalletSelection,
    operation: WalletOperation,
    action: () => Promise<T>
  ): Promise<T> {
    const revision = this.sessionRevision;
    if (selectionSession.inFlight) {
      throw new OMSWalletSelectionError({
        code: 'OMS_WALLET_SELECTION_IN_FLIGHT',
        operation,
        message: 'Pending wallet selection already has an action in flight'
      });
    }

    await this.requireActivePendingWalletSelection(selectionSession, operation);
    if (selectionSession.inFlight) {
      throw new OMSWalletSelectionError({
        code: 'OMS_WALLET_SELECTION_IN_FLIGHT',
        operation,
        message: 'Pending wallet selection already has an action in flight'
      });
    }

    selectionSession.inFlight = true;
    try {
      return await action();
    } catch (error) {
      throw this.walletError(error, operation, revision);
    } finally {
      selectionSession.inFlight = false;
    }
  }

  private async requireActivePendingWalletSelection(
    selectionSession: ActivePendingWalletSelection,
    operation: WalletOperation
  ): Promise<void> {
    if (this.activePendingWalletSelection?.id !== selectionSession.id) {
      throw new OMSWalletSelectionError({
        code: 'OMS_WALLET_SELECTION_STALE',
        operation,
        message: 'Pending wallet selection is no longer active'
      });
    }

    const session = this.sessionFromMetadata(undefined, selectionSession.metadata);
    if (this.isSessionExpired(session)) {
      await this.expireSession(session);
      throw new OMSWalletSessionError({
        code: 'OMS_SESSION_EXPIRED',
        operation,
        message: 'Wallet session expired'
      });
    }

    if (this.credentialSigner.hasCredential && !(await this.credentialSigner.hasCredential())) {
      this.activePendingWalletSelection = undefined;
      throw new OMSWalletSessionError({
        operation,
        message: 'No active credential'
      });
    }

    const signerCredentialId = await this.credentialSigner.credentialId();
    if (
      normalizeCredentialId(signerCredentialId) !==
        normalizeCredentialId(selectionSession.signerCredentialId) ||
      this.credentialSigner.signingAlgorithm !== selectionSession.signerKeyType
    ) {
      throw new OMSWalletSelectionError({
        code: 'OMS_WALLET_SELECTION_STALE',
        operation,
        message: 'Pending wallet selection is no longer active'
      });
    }

    if (this.activePendingWalletSelection?.id !== selectionSession.id) {
      throw new OMSWalletSelectionError({
        code: 'OMS_WALLET_SELECTION_STALE',
        operation,
        message: 'Pending wallet selection is no longer active'
      });
    }
  }

  private async sessionMetadataFromAuthResponse(
    response: Pick<CompleteAuthResponse, 'credential'>,
    sent: CompleteAuthSent,
    auth: OMSWalletSessionAuth
  ): Promise<WalletSessionMetadata> {
    const expiryBounds = signInExpiryBounds(response.credential.expiresAt, sent);
    return {
      expiresAt: response.credential.expiresAt,
      auth,
      signerCredentialId: await this.credentialSigner.credentialId(),
      signerKeyType: this.credentialSigner.signingAlgorithm,
      ...(expiryBounds ? { expiryBounds } : {}),
      signInSentAt: sent.sentAt
    };
  }

  private emailSessionAuthFromResponse(
    response: LinkedSignIn,
    requestedEmail: string
  ): OMSWalletEmailSessionAuth {
    return {
      type: 'email',
      email: response.email ?? requestedEmail
    };
  }

  private oidcIdTokenSessionAuthFromParams(
    params: SignInWithOidcIdTokenParams,
    response: LinkedSignIn
  ): OMSWalletOidcSessionAuth {
    const issuer = response.identity.iss || params.issuer;
    return {
      type: 'oidc',
      flow: 'id-token',
      issuer,
      provider: params.provider ?? builtInOidcConfigForIssuer(issuer)?.provider,
      providerLabel: params.providerLabel ?? builtInOidcConfigForIssuer(issuer)?.providerLabel,
      email: response.email
    };
  }

  private oidcRedirectSessionAuthFromPending(
    pending: PendingOidcRedirectAuth,
    response: LinkedSignIn
  ): OMSWalletOidcSessionAuth | OMSWalletOAuth2SessionAuth {
    const issuer = response.identity.iss || pending.issuer;
    if (pending.identityType === 'oauth2') {
      return {
        type: 'oauth2',
        issuer,
        provider: pending.provider,
        providerLabel: pending.providerLabel,
        email: response.email
      };
    }
    return {
      type: 'oidc',
      flow: 'redirect',
      issuer,
      provider: pending.provider ?? builtInOidcConfigForIssuer(issuer)?.provider,
      providerLabel: pending.providerLabel ?? builtInOidcConfigForIssuer(issuer)?.providerLabel,
      email: response.email
    };
  }

  private resolveOidcScopes(provider: ResolvedOidcProviderConfig): string[] {
    return provider.scopes ? [...provider.scopes] : [];
  }

  private resolveOidcAuthMode(provider: ResolvedOidcProviderConfig): OidcAuthMode {
    return provider.authMode ?? AuthMode.AuthCodePKCE;
  }

  private sessionProviderFromOidcProvider(
    provider: ResolvedOidcProviderConfig
  ): string | undefined {
    return provider.provider ?? builtInOidcConfigForIssuer(provider.issuer)?.provider;
  }

  private sessionProviderLabelFromOidcProvider(
    provider: ResolvedOidcProviderConfig
  ): string | undefined {
    return provider.providerLabel ?? builtInOidcConfigForIssuer(provider.issuer)?.providerLabel;
  }

  private derivedOmsRelayRedirectUri(relayProvider: 'google' | 'apple'): string {
    return `${this.environment.walletApiUrl.replace(/\/+$/, '')}/auth/waas/callback/${relayProvider}`;
  }

  private requireRedirectAuthStorage(): StorageManager {
    if (!this.redirectAuthStorage) {
      throw new Error('OIDC redirect auth requires redirectAuthStorage or browser sessionStorage');
    }
    return this.redirectAuthStorage;
  }

  private savePendingOidcRedirectAuth(
    storage: StorageManager,
    pending: PendingOidcRedirectAuth
  ): void {
    try {
      storage.set(this.storageKeys.redirectAuth, JSON.stringify(pending));
    } catch (error) {
      throw new OMSWalletStorageError({
        operation: WalletOperation.startOidcRedirectAuth,
        message: 'OIDC redirect auth state persistence failed',
        cause: error
      });
    }
  }

  private loadPendingOidcRedirectAuth(storage: StorageManager): PendingOidcRedirectAuth {
    const stored = storage.get(this.storageKeys.redirectAuth);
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

  private markPendingOidcRedirectAuthConsumed(
    storage: StorageManager,
    pending: PendingOidcRedirectAuth
  ): void {
    try {
      storage.set(this.storageKeys.redirectAuth, JSON.stringify({ ...pending, consumed: true }));
    } catch (error) {
      throw new OMSWalletStorageError({
        operation: WalletOperation.completeOidcRedirectAuth,
        message: 'OIDC redirect auth state consumption failed',
        cause: error
      });
    }
  }

  private validateOidcState(encodedState: string, pending: PendingOidcRedirectAuth): void {
    const state = decodeOidcState(encodedState);
    if (state.nonce !== pending.nonce) {
      throw new Error('OIDC state nonce mismatch');
    }
    if (state.scope !== pending.projectId) {
      throw new Error('OIDC state scope mismatch');
    }
    if (state.redirect_uri !== undefined && state.redirect_uri !== pending.expectedCallbackUri) {
      throw new Error('OIDC state redirect_uri mismatch');
    }
  }

  private async validatePendingOidcRedirectSigner(
    pending: PendingOidcRedirectAuth,
    operation: WalletOperation
  ): Promise<void> {
    if (this.credentialSigner.hasCredential && !(await this.credentialSigner.hasCredential())) {
      throw new OMSWalletSessionError({
        operation,
        message: 'No active credential'
      });
    }

    const signerCredentialId = await this.credentialSigner.credentialId();
    if (
      normalizeCredentialId(signerCredentialId) !==
        normalizeCredentialId(pending.signerCredentialId) ||
      this.credentialSigner.signingAlgorithm !== pending.signerKeyType
    ) {
      throw new OMSWalletSessionError({
        operation,
        message: 'OIDC redirect auth signer mismatch'
      });
    }
  }

  private replaceOidcCallbackUrl(callbackUrl: string, replaceUrl?: (url: string) => void): void {
    const cleanUrl = cleanOidcCallbackUrl(callbackUrl);
    if (replaceUrl) {
      replaceUrl(cleanUrl);
      return;
    }

    if (typeof window === 'undefined' || !window.history?.replaceState) {
      throw new Error('cleanUrl requires replaceUrl or browser history support');
    }

    window.history.replaceState({}, '', cleanUrl);
  }

  private browserCurrentUrl(operation: string, requiredParam: string): string {
    if (typeof window === 'undefined') {
      throw new Error(`${operation} requires ${requiredParam} outside a browser`);
    }
    return window.location.href;
  }

  private browserAssignUrl(): (url: string) => void {
    if (typeof window === 'undefined') {
      throw new Error('signInWithOidcRedirect requires assignUrl outside a browser');
    }
    return (url: string) => window.location.assign(url);
  }

  /**
   * The wallet and options of a send, read when the call is made: call it before any await. The
   * call acts for that wallet, and later changes to its params have no effect.
   */
  private captureSendCall(params: {
    selectFeeOption?: FeeOptionSelector;
    waitForStatus?: boolean;
    statusPolling?: TransactionStatusPollingOptions;
  }) {
    const { selectFeeOption, waitForStatus } = params;
    return {
      wallet: { id: this.walletId, address: this.activeWalletAccount?.address },
      selectFeeOption,
      waitForStatus,
      statusPolling: params.statusPolling && Object.freeze({ ...params.statusPolling })
    };
  }

  private async executePreparedTransaction(params: {
    operation: WalletOperation;
    prepared: PrepareResponse;
    network?: Network | SolanaNetwork | TronNetwork;
    selectFeeOption?: FeeOptionSelector;
    waitForStatus?: boolean;
    statusPolling?: TransactionStatusPollingOptions;
    onPrepared?: (txnId: string) => void | Promise<void>;
    /**
     * The wallet the call is for: fee balances are read for it, and Execute stops if another
     * wallet is active by then. Callbacks such as the fee selector may run after a switch.
     */
    wallet: { id: string; address?: string };
  }): Promise<SendTransactionResponse> {
    if (params.waitForStatus !== false) {
      this.validateTransactionStatusPollingOptions(params.statusPolling);
    }
    // Nothing is submitted yet: a callback that throws stops the transaction here.
    await params.onPrepared?.(params.prepared.txnId);
    const feeOption = await this.selectFeeOption({
      operation: params.operation,
      walletAddress: params.wallet.address,
      feeOptions: params.prepared.feeOptions,
      sponsored: params.prepared.sponsored,
      network: params.network,
      selectFeeOption: params.selectFeeOption
    });
    const request: ExecuteRequest = { txnId: params.prepared.txnId };
    if (feeOption) {
      request.feeOption = toGeneratedFeeOptionSelection(feeOption);
    }

    this.requireCallWallet(params.wallet.id, params.operation);
    const revision = this.sessionRevision;
    const executed = await executeWithResends({
      txnId: params.prepared.txnId,
      operation: WalletOperation.execute,
      send: (signal) => this.client.execute(request, undefined, signal),
      delay: (ms) => this.delay(ms),
      // A resend must not run under a session that ended or replaced the one that sent first,
      // nor for a wallet that is no longer the active one.
      mayResend: () => this.sessionRevision === revision && this.walletId === params.wallet.id,
      firstAttemptError: (error, sdkError) =>
        // WaaS rejected the session credential before running Execute.
        isCredentialEndedError(sdkError) && this.rejectedSessionCredentialRevision === revision
          ? error
          : undefined
    });

    if (params.waitForStatus === false) {
      return {
        txnId: params.prepared.txnId,
        status: fromGeneratedTransactionStatus(executed.status),
        statusResolution: 'not-requested'
      };
    }

    let polledStatus: PolledTransactionStatus;
    try {
      polledStatus = await this.waitForTransactionStatus(
        params.prepared.txnId,
        executed.status,
        params.statusPolling
      );
    } catch (error) {
      const sdkError = toOMSWalletError(error, WalletOperation.transactionStatus);
      throw new OMSWalletTransactionError({
        operation: WalletOperation.transactionStatus,
        txnId: params.prepared.txnId,
        status: sdkError.status,
        retryable: true,
        upstreamError: sdkError.upstreamError,
        cause: sdkError,
        message: 'Transaction was submitted, but status polling failed'
      });
    }

    return {
      txnId: params.prepared.txnId,
      status: polledStatus.response.status,
      txnHash: polledStatus.response.txnHash,
      statusResolution: polledStatus.resolution
    };
  }

  private async selectFeeOption(params: {
    operation: WalletOperation;
    /** Whose balances to show the selector. */
    walletAddress: string | undefined;
    feeOptions: GeneratedFeeOption[];
    sponsored: boolean;
    network?: Network | SolanaNetwork | TronNetwork;
    selectFeeOption?: FeeOptionSelector;
  }): Promise<FeeOptionSelection | undefined> {
    if (params.sponsored) {
      await params.selectFeeOption?.([]);
      return undefined;
    }

    if (params.feeOptions.length === 0) {
      throw new Error('No fee options available for unsponsored transaction');
    }

    const feeOptions = params.feeOptions.map(fromGeneratedFeeOption);
    if (!params.selectFeeOption) {
      return this.defaultFeeOptionSelection(feeOptions);
    }

    const options = params.network
      ? await this.enrichFeeOptionsWithBalances(params.network, feeOptions, params.walletAddress)
      : feeOptions.map((feeOption, index) => ({
          feeOption,
          selection: feeOptionSelection(feeOption, index)
        }));
    const selected = await params.selectFeeOption(options);
    if (!selected) {
      throw new OMSWalletValidationError({
        code: 'OMS_FEE_OPTION_NOT_SELECTED',
        operation: params.operation,
        retryable: false,
        message:
          params.selectFeeOption === FeeOptionSelector.firstAvailable
            ? 'No offered fee option is covered by the balance found for this wallet. Nothing was sent. If the wallet has funds, try again.'
            : 'No fee option was selected. Nothing was sent.'
      });
    }
    return selected;
  }

  private async enrichFeeOptionsWithBalances(
    network: Network | SolanaNetwork | TronNetwork,
    feeOptions: FeeOption[],
    walletAddress: string | undefined
  ): Promise<FeeOptionWithBalance[]> {
    if (!walletAddress) {
      throw new Error('No active wallet session');
    }
    if (typeof network === 'string') {
      return isTronNetwork(network)
        ? this.enrichTronFeeOptionsWithBalances(network, feeOptions, walletAddress)
        : this.enrichSolanaFeeOptionsWithBalances(network, feeOptions, walletAddress);
    }

    const contractAddresses = Array.from(
      new Set(
        feeOptions
          .map((option) => this.normalizeAddress(option.token.contractAddress))
          .filter((address): address is string => Boolean(address))
      )
    );
    const balances = await this.indexerClient
      .getBalances({
        networks: [network],
        contractAddresses,
        walletAddress,
        includeMetadata: false
      })
      .catch(() => undefined);
    const nativeBalance = feeOptions.some((option) => this.isNativeToken(option))
      ? balances?.nativeBalances.find((balance) => balance.chainId === network.id)
      : undefined;
    const tokenBalances = new Map<string, TokenBalance | undefined>(
      contractAddresses.map((contractAddress) => [
        contractAddress,
        balances?.balances.find(
          (balance) => this.normalizeAddress(balance.contractAddress) === contractAddress
        )
      ])
    );

    return feeOptions.map((feeOption, index) => {
      const balance = this.isNativeToken(feeOption)
        ? nativeBalance
        : tokenBalances.get(this.normalizeAddress(feeOption.token.contractAddress) ?? '');
      const decimals = this.balanceDecimals(feeOption);

      return {
        feeOption,
        selection: feeOptionSelection(feeOption, index),
        balance,
        available: this.formatTokenAmount(balance?.balance, decimals),
        availableRaw: balance?.balance,
        decimals
      };
    });
  }

  private enrichSolanaFeeOptionsWithBalances(
    network: SolanaNetwork,
    feeOptions: FeeOption[],
    walletAddress: string
  ): Promise<FeeOptionWithBalance[]> {
    return this.enrichGatewayFeeOptionsWithBalances(
      feeOptions,
      async (tokenAddresses, omitNativeBalances) => {
        const result = await this.indexerClient.getSolanaBalances({
          networks: [network],
          walletAddress,
          mintAddresses: tokenAddresses,
          includeMetadata: false,
          omitNativeBalances
        });
        return result.balances
          .filter((balance) => balance.network === network)
          .map((balance) => ({ ...balance, tokenAddress: balance.mintAddress }));
      }
    );
  }

  private enrichTronFeeOptionsWithBalances(
    network: TronNetwork,
    feeOptions: FeeOption[],
    walletAddress: string
  ): Promise<FeeOptionWithBalance[]> {
    return this.enrichGatewayFeeOptionsWithBalances(
      feeOptions,
      async (tokenAddresses, omitNativeBalances) => {
        const result = await this.indexerClient.getTronBalances({
          networks: [network],
          walletAddress,
          contractAddresses: tokenAddresses,
          includeMetadata: false,
          omitNativeBalances
        });
        return result.balances
          .filter((balance) => balance.network === network)
          .map((balance) => ({ ...balance, tokenAddress: balance.contractAddress }));
      }
    );
  }

  /**
   * Shared by the Solana and Tron families: `fetchBalances` returns the network's balances, with
   * `tokenAddress` set to the mint or contract address of fungible-token entries.
   */
  private async enrichGatewayFeeOptionsWithBalances(
    feeOptions: FeeOption[],
    fetchBalances: (
      tokenAddresses: string[],
      omitNativeBalances: boolean
    ) => Promise<
      Array<{
        assetType: 'native' | 'fungible-token';
        tokenAddress: string | undefined;
        balance: string;
        decimals: number;
      }>
    >
  ): Promise<FeeOptionWithBalance[]> {
    const tokenAddresses = Array.from(
      new Set(
        feeOptions
          .filter((option) => !this.isNativeToken(option))
          .map((option) => option.token.contractAddress?.trim())
          .filter((address): address is string => Boolean(address))
      )
    );
    const balances = await fetchBalances(
      tokenAddresses,
      !feeOptions.some((option) => this.isNativeToken(option))
    ).catch(() => undefined);
    const nativeBalance = balances?.find((balance) => balance.assetType === 'native');
    const balancesByToken = new Map(
      balances
        ?.filter((balance) => balance.assetType === 'fungible-token')
        .map((balance) => [balance.tokenAddress, balance]) ?? []
    );

    return feeOptions.map((feeOption, index) => {
      const balance = this.isNativeToken(feeOption)
        ? nativeBalance
        : balancesByToken.get(feeOption.token.contractAddress?.trim() ?? '');
      const decimals = balance?.decimals ?? feeOption.token.decimals;

      return {
        feeOption,
        selection: feeOptionSelection(feeOption, index),
        available: this.formatTokenAmount(balance?.balance, decimals),
        availableRaw: balance?.balance,
        decimals
      };
    });
  }

  private defaultFeeOptionSelection(feeOptions: FeeOption[]): FeeOptionSelection {
    return feeOptionSelection(feeOptions[0], 0);
  }

  private async waitForTransactionStatus(
    txnId: string,
    fallbackStatus: ExecuteResponse['status'],
    options: TransactionStatusPollingOptions = {}
  ): Promise<PolledTransactionStatus> {
    const timeoutMs = options.timeoutMs ?? this.transactionStatusPollTimeoutMs;
    const deadline = Date.now() + timeoutMs;
    let lastStatus: TransactionStatusResponse = {
      status: fromGeneratedTransactionStatus(fallbackStatus)
    };
    let completedPolls = 0;

    do {
      if (completedPolls > 0 && Date.now() >= deadline) {
        return { response: lastStatus, resolution: 'timed-out' };
      }
      lastStatus = fromGeneratedTransactionStatusResponse(
        await this.client.transactionStatus({ txnId } as TransactionStatusRequest)
      );
      completedPolls += 1;
      if (
        lastStatus.status === TransactionStatus.Executed ||
        lastStatus.status === TransactionStatus.Failed ||
        lastStatus.txnHash
      ) {
        return { response: lastStatus, resolution: 'resolved' };
      }
      const pollDelayMs = this.transactionStatusPollDelayMs(completedPolls, options);
      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) {
        return { response: lastStatus, resolution: 'timed-out' };
      }
      await this.delay(Math.min(pollDelayMs, remainingMs));
    } while (true);
  }

  private transactionStatusPollDelayMs(
    completedPolls: number,
    options: TransactionStatusPollingOptions = {}
  ): number {
    const fastPollCount = options.fastPollCount ?? this.fastTransactionStatusPollCount;
    return completedPolls < fastPollCount
      ? (options.fastIntervalMs ?? this.fastTransactionStatusPollIntervalMs)
      : (options.intervalMs ?? this.transactionStatusPollIntervalMs);
  }

  private validateTransactionStatusPollingOptions(
    options: TransactionStatusPollingOptions = {}
  ): void {
    this.requireFinitePollingNumber('timeoutMs', options.timeoutMs, { minimum: 0 });
    this.requireFinitePollingNumber('intervalMs', options.intervalMs, {
      minimum: 0,
      exclusive: true
    });
    this.requireFinitePollingNumber('fastIntervalMs', options.fastIntervalMs, {
      minimum: 0,
      exclusive: true
    });
    this.requireFinitePollingNumber('fastPollCount', options.fastPollCount, {
      minimum: 0,
      integer: true
    });
  }

  private requireFinitePollingNumber(
    name: string,
    value: number | undefined,
    constraints: { minimum: number; exclusive?: boolean; integer?: boolean }
  ): void {
    if (value === undefined) return;
    const belowMinimum = constraints.exclusive
      ? value <= constraints.minimum
      : value < constraints.minimum;
    if (
      !Number.isFinite(value) ||
      belowMinimum ||
      (constraints.integer && !Number.isInteger(value))
    ) {
      const comparison = constraints.exclusive ? 'greater than' : 'at least';
      const integer = constraints.integer ? ' integer' : '';
      throw new Error(
        `${name} must be a finite${integer} value ${comparison} ${constraints.minimum}`
      );
    }
  }

  private async requireActiveSession(
    operation: WalletOperation,
    { requireCredential = true }: { requireCredential?: boolean } = {}
  ): Promise<void> {
    const session = this.activeSessionSnapshot();
    if (!session) {
      throw new OMSWalletSessionError({
        operation,
        message: noSessionMessage
      });
    }
    if (this.isSessionExpired(session)) {
      await this.refreshLocallyExpiredSession(operation);
    }
    if (!requireCredential) return;

    const revision = this.sessionRevision;
    if (!(await this.sessionSignerMatches())) {
      // An expiry refresh may have found the mismatch and cleared the session meanwhile.
      const expired =
        this.sessionRevision === revision &&
        (await this.clearSessionWithMismatchedSigner(operation));
      throw expired
        ? new OMSWalletSessionError({
            code: 'OMS_SESSION_EXPIRED',
            operation,
            message: 'Wallet session expired'
          })
        : new OMSWalletSessionError({ operation, message: noSessionMessage });
    }
  }

  /**
   * Whether the credential signer still holds the key the session signed in with. The key can be
   * removed or replaced outside this client, for example by a sign-in in another tab.
   */
  private async sessionSignerMatches(): Promise<boolean> {
    if (this.credentialSigner.hasCredential && !(await this.credentialSigner.hasCredential())) {
      return false;
    }

    const signerCredentialId: unknown = await this.credentialSigner.credentialId();
    // A custom signer may report no credential: that is not the session's key.
    if (typeof signerCredentialId !== 'string' || !signerCredentialId) return false;
    return (
      !!this.sessionSignerCredentialId &&
      !!this.sessionSignerKeyType &&
      normalizeCredentialId(signerCredentialId) ===
        normalizeCredentialId(this.sessionSignerCredentialId) &&
      this.credentialSigner.signingAlgorithm === this.sessionSignerKeyType
    );
  }

  /**
   * Clears a session whose signer no longer holds its key, and resolves to whether it ended as
   * expired. A stored record still this session's while the signer holds no key means the session
   * ended on its own (expiry, or WaaS rejecting it), here or in another tab: it ends as expired and
   * keeps the record. When the stored session now belongs to the signer's key, a sign-in elsewhere
   * replaced this session, so only this client's state is dropped and the newer session keeps its
   * stored record and key. A replaced session is signed out, unless its expiry had passed.
   */
  private async clearSessionWithMismatchedSigner(operation?: WalletOperation): Promise<boolean> {
    const revision = this.sessionRevision;
    const session = this.activeSessionSnapshot();
    const endedOnItsOwn = await this.hasSessionEndedOnItsOwn();
    const keepSharedState = !endedOnItsOwn && (await this.isSessionReplacedElsewhere());
    // Another caller may have cleared the session while the stored record was checked.
    if (this.sessionRevision !== revision || !session) return false;
    // The session ended when that was found, unless its expiry passed first.
    const expiredAt = this.isSessionExpired(session) ? session.expiresAt : new Date().toISOString();
    if (endedOnItsOwn) {
      await this.expireSession(session, expiredAt);
      return true;
    }
    const expired = this.isSessionExpired(session);
    await this.clearSession({
      operation,
      keepSharedState,
      automatic: true,
      ...(expired
        ? { end: { reason: 'expired', expiredSession: expiredSessionOf(session, expiredAt) } }
        : {})
    });
    return expired;
  }

  /**
   * Whether the stored record is still this session's while the signer holds no key at all: the
   * session ended on its own (expiry, or WaaS rejecting it), in this client or another tab.
   */
  private async hasSessionEndedOnItsOwn(): Promise<boolean> {
    try {
      const stored = this.loadStoredSessionRecord()?.record;
      return (
        !!stored &&
        normalizeCredentialId(stored.signerCredentialId) ===
          normalizeCredentialId(this.sessionSignerCredentialId ?? '') &&
        !!this.credentialSigner.hasCredential &&
        !(await this.credentialSigner.hasCredential())
      );
    } catch {
      return false;
    }
  }

  private async isSessionReplacedElsewhere(): Promise<boolean> {
    try {
      const stored = this.loadStoredSessionRecord()?.record;
      if (
        !stored ||
        normalizeCredentialId(stored.signerCredentialId) ===
          normalizeCredentialId(this.sessionSignerCredentialId ?? '')
      ) {
        return false;
      }
      if (this.credentialSigner.hasCredential && !(await this.credentialSigner.hasCredential())) {
        return false;
      }
      return (
        normalizeCredentialId(await this.credentialSigner.credentialId()) ===
          normalizeCredentialId(stored.signerCredentialId) &&
        this.credentialSigner.signingAlgorithm === stored.signerKeyType
      );
    } catch {
      return false;
    }
  }

  private async requireActiveEthereumSession(operation: WalletOperation): Promise<void> {
    await this.requireActiveWalletType(WalletType.Ethereum, 'Ethereum', operation);
  }

  private async requireActiveSolanaSession(operation: WalletOperation): Promise<void> {
    await this.requireActiveWalletType(WalletType.Solana, 'Solana', operation);
  }

  private async requireActiveTronSession(operation: WalletOperation): Promise<void> {
    await this.requireActiveWalletType(WalletType.Tron, 'Tron', operation);
  }

  private async requireActiveWalletType(
    type: WalletType,
    label: string,
    operation: WalletOperation,
    options?: { requireCredential?: boolean }
  ): Promise<WalletAccount> {
    await this.requireActiveSession(operation, options);
    if (this.activeWalletAccount?.type !== type) {
      throw new Error(`An active ${label} wallet is required`);
    }
    return this.activeWalletAccount;
  }

  private verifyMessage(
    operation: WalletOperation,
    walletType: WalletType,
    label: string,
    params: { network?: Network; walletAddress?: string; message: string; signature: string }
  ): Promise<boolean> {
    return this.runOperation(operation, async () => {
      const request: IsValidMessageSignatureRequest = {
        ...(await this.signatureVerificationSubject(operation, walletType, label, params)),
        message: params.message,
        signature: params.signature
      };
      const response = await this.publicClient.isValidMessageSignature(request);
      return response.isValid;
    });
  }

  private verifyTypedData(
    operation: WalletOperation,
    walletType: WalletType,
    label: string,
    params: { network?: Network; walletAddress?: string; typedData: unknown; signature: string }
  ): Promise<boolean> {
    return this.runOperation(operation, async () => {
      const request: IsValidTypedDataSignatureRequest = {
        ...(await this.signatureVerificationSubject(operation, walletType, label, params)),
        typedData: typedDataJson(params.typedData),
        signature: params.signature
      };
      const response = await this.publicClient.isValidTypedDataSignature(request);
      return response.isValid;
    });
  }

  /** Whose signature a verification request asks about. Only Ethereum takes a network. */
  private async signatureVerificationSubject(
    operation: WalletOperation,
    walletType: WalletType,
    label: string,
    params: { network?: Network; walletAddress?: string }
  ) {
    return {
      network:
        walletType === WalletType.Ethereum
          ? params.network && requireNetworkId(params.network).toString()
          : undefined,
      networkFamily: toGeneratedNetworkFamily(walletType),
      walletAddress: await this.signatureVerificationAddress(
        params.walletAddress,
        walletType,
        label,
        operation
      )
    };
  }

  /**
   * Returns the address a signature is verified against: `walletAddress` when given (no session is
   * needed for the public verification request), otherwise the active wallet's address. A given
   * but empty or whitespace-only `walletAddress` is rejected rather than treated as omitted.
   */
  private async signatureVerificationAddress(
    walletAddress: string | undefined,
    type: WalletType,
    label: string,
    operation: WalletOperation
  ): Promise<string> {
    if (walletAddress !== undefined && walletAddress !== null) {
      if (!walletAddress.trim()) {
        throw new OMSWalletValidationError({
          operation,
          message: 'walletAddress must not be empty'
        });
      }
      if (type === WalletType.Ethereum) requireEvmWalletAddress(walletAddress);
      return walletAddress;
    }

    // The public verification request needs no credential, only the active wallet's address.
    const wallet = await this.requireActiveWalletType(type, label, operation, {
      requireCredential: false
    });
    return wallet.address;
  }

  private isNativeToken(feeOption: FeeOption): boolean {
    return (
      feeOption.token.type.toLowerCase() === 'native' ||
      (!feeOption.token.contractAddress && !feeOption.token.tokenId)
    );
  }

  private balanceDecimals(feeOption: FeeOption): number | undefined {
    return feeOption.token.decimals ?? (this.isNativeToken(feeOption) ? 18 : undefined);
  }

  private normalizeAddress(address: string | undefined): string | undefined {
    return address?.trim().toLowerCase() || undefined;
  }

  private formatTokenAmount(
    value: string | undefined,
    decimals: number | undefined
  ): string | undefined {
    if (value === undefined || decimals === undefined) {
      return value;
    }

    try {
      const raw = BigInt(value);
      const divisor = 10n ** BigInt(decimals);
      const whole = raw / divisor;
      const fraction = (raw % divisor).toString().padStart(decimals, '0').replace(/0+$/, '');
      return fraction ? `${whole}.${fraction}` : whole.toString();
    } catch {
      return value;
    }
  }

  private delay(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  private activeSessionSnapshot(): SessionSnapshot | undefined {
    if (!this.activeWalletAccount || !this.sessionExpiresAt || !this.sessionAuth) return undefined;
    return {
      wallet: cloneWalletAccount(this.activeWalletAccount),
      expiresAt: this.sessionExpiresAt,
      auth: { ...this.sessionAuth }
    };
  }

  private isSessionExpired(session: SessionSnapshot): boolean {
    const expiresAtMs = Date.parse(session.expiresAt);
    return Number.isFinite(expiresAtMs) && expiresAtMs <= Date.now();
  }

  private sessionFromMetadata(
    wallet: WalletAccount | undefined,
    metadata: WalletSessionMetadata
  ): SessionSnapshot {
    return {
      wallet: wallet ? cloneWalletAccount(wallet) : undefined,
      expiresAt: metadata.expiresAt,
      auth: { ...metadata.auth }
    };
  }

  /**
   * Ends `session` as expired: its stored record stays as the sign-in hint the expiry replays.
   * `expiredAt` defaults to its expiry; pass when the session was found ended earlier than that.
   * A guest session signs in again instead, and resolves `true` when it continues.
   */
  private async expireSession(
    session: SessionSnapshot,
    expiredAt = session.expiresAt
  ): Promise<boolean> {
    const revision = this.sessionRevision;
    if (await this.reauthenticateGuest(session)) return true;
    // Signed out or in again meanwhile: the session that would end here is already gone.
    if (this.sessionRevision !== revision) return false;
    this.expiredSessionRevision = revision;
    try {
      await this.clearSession({
        clearStorage: false,
        automatic: true,
        end: { reason: 'expired', expiredSession: expiredSessionOf(session, expiredAt) }
      });
    } catch {
      // The expiry is published even when credential cleanup fails.
    }
    return false;
  }

  private scheduleSessionExpiry(session: SessionSnapshot): void {
    this.clearSessionExpiryTimer();

    const expiresAtMs = Date.parse(session.expiresAt);
    if (!Number.isFinite(expiresAtMs)) return;

    const timer = setTimeout(
      () => {
        this.sessionExpiryTimer = undefined;
        void this.expireSessionFromTimer(session);
      },
      Math.min(Math.max(0, expiresAtMs - Date.now()), MAX_SESSION_EXPIRY_TIMER_MS)
    );
    this.sessionExpiryTimer = timer;
    const unrefTimer = timer as { unref?: () => void };
    unrefTimer.unref?.();
  }

  private clearSessionExpiryTimer(): void {
    if (!this.sessionExpiryTimer) return;
    clearTimeout(this.sessionExpiryTimer);
    this.sessionExpiryTimer = undefined;
  }

  /**
   * At the local expiry, a session at its lifetime cap or a pending wallet selection ends; any other
   * is read from WaaS, which may have extended it.
   */
  private async expireSessionFromTimer(session: SessionSnapshot): Promise<void> {
    if (!this.isCurrentSessionSnapshot(session)) return;
    if (!this.isSessionExpired(session)) {
      this.scheduleSessionExpiry(session);
      return;
    }
    if (!session.wallet || this.hasPassedLifetimeCap()) {
      await this.expireSession(session);
      return;
    }
    this.readSessionExpiryInForeground();
  }

  /** Whether the session's lifetime cap has passed, so nothing can extend it. */
  private hasPassedLifetimeCap(): boolean {
    return hasPassedLifetimeCap(this.sessionExpiryBounds);
  }

  /**
   * Refreshes a session found expired before an operation. Returns when WaaS extended it; throws
   * `OMS_SESSION_EXPIRED` when it ended, or the request error when
   * WaaS was unreachable, leaving the session in place.
   */
  private async refreshLocallyExpiredSession(operation: WalletOperation): Promise<void> {
    const revision = this.sessionRevision;
    const session = this.activeSessionSnapshot();
    if (session && this.hasPassedLifetimeCap()) {
      // Nothing can extend a session past its lifetime cap: it ended without asking WaaS.
      if (await this.expireSession(session)) return;
      throw new OMSWalletSessionError({
        code: 'OMS_SESSION_EXPIRED',
        operation,
        message: 'Wallet session expired'
      });
    }
    const result = await this.refreshSessionCredential();
    const current = this.activeSessionSnapshot();
    const isSameSession = this.sessionRevision === revision && !!current;
    if (result.outcome === 'refreshed' && isSameSession && !this.isSessionExpired(current)) return;
    if (result.outcome === 'signerMismatch') {
      throw new OMSWalletSessionError({
        operation,
        message: noSessionMessage
      });
    }
    if (result.outcome === 'unavailable' && isSameSession) {
      throw toOMSWalletError(result.error, operation);
    }
    if (isSameSession && (await this.expireSession(current))) return;
    throw new OMSWalletSessionError({
      code: 'OMS_SESSION_EXPIRED',
      operation,
      message: 'Wallet session expired',
      // Server-reported and local expiry share one shape: the WaaS error is kept only as `cause`.
      ...(result.outcome === 'ended' ? { cause: result.error } : {})
    });
  }

  /**
   * Reads the active session credential's current expiry from WaaS. Concurrent callers share one
   * request, and a result is applied only while the same session is current. Never rejects.
   */
  private refreshSessionCredential(): Promise<CredentialRefreshResult> {
    if (!this.activeWalletAccount) return Promise.resolve({ outcome: 'stale' });
    const revision = this.sessionRevision;
    if (this.credentialRefresh?.revision === revision) return this.credentialRefresh.promise;

    const promise = this.requestCredentialRefresh(revision);
    const refresh = { revision, promise };
    this.credentialRefresh = refresh;
    void promise.finally(() => {
      if (this.credentialRefresh === refresh) this.credentialRefresh = undefined;
    });
    return promise;
  }

  private async requestCredentialRefresh(revision: number): Promise<CredentialRefreshResult> {
    const signerCredentialId = this.sessionSignerCredentialId;
    const isCurrent = () =>
      this.sessionRevision === revision &&
      !!this.activeWalletAccount &&
      this.sessionSignerCredentialId === signerCredentialId;

    let signerMatches: boolean;
    try {
      signerMatches = await this.sessionSignerMatches();
    } catch (error) {
      return isCurrent() ? { outcome: 'unavailable', error } : { outcome: 'stale' };
    }
    if (!isCurrent()) return { outcome: 'stale' };
    if (!signerMatches) {
      // The session cannot sign its requests any more: end it without asking WaaS.
      let expired = false;
      try {
        expired = await this.clearSessionWithMismatchedSigner();
      } catch {
        // The session is cleared in memory even when storage or credential cleanup fails.
      }
      return expired
        ? { outcome: 'ended', error: new Error('Session key is gone') }
        : { outcome: 'signerMismatch' };
    }

    let expiresAt: unknown;
    try {
      const response = await this.credentialClient.getCredential();
      expiresAt = response.credential?.expiresAt;
    } catch (error) {
      if (!isCurrent()) return { outcome: 'stale' };
      // GetCredential involves no wallet, so `Unauthorized` (7207) means the credential was revoked.
      if (isCredentialEndedError(error) || isUnauthorizedError(error)) {
        const session = this.activeSessionSnapshot();
        // A guest that signed in again has a new expiry.
        if (session && (await this.expireSession(session))) return { outcome: 'refreshed' };
        return { outcome: 'ended', error };
      }
      return { outcome: 'unavailable', error };
    }

    if (!isCurrent()) return { outcome: 'stale' };
    if (typeof expiresAt !== 'string' || !Number.isFinite(Date.parse(expiresAt))) {
      return {
        outcome: 'unavailable',
        error: new OMSWalletResponseError({ message: 'Credential expiry response is invalid' })
      };
    }
    this.applyRefreshedSessionExpiry(expiresAt, Date.now());
    return { outcome: 'refreshed' };
  }

  /** Applies an expiry read by a `GetCredential` request completed at `readAt` (epoch ms). */
  private applyRefreshedSessionExpiry(expiresAt: string, readAt: number): void {
    const wallet = this.activeWalletAccount;
    const metadata = this.currentSessionMetadata();
    if (!wallet || !metadata) return;
    const refreshed: WalletSessionMetadata = { ...metadata, expiresAt };
    try {
      this.persistRefreshedSessionExpiry(wallet, refreshed);
    } catch {
      // Storage failed: keep the refreshed expiry in memory; the stored record keeps the old one.
      this.sessionExpiresAt = expiresAt;
      this.scheduleSessionExpiry(this.sessionFromMetadata(wallet, refreshed));
    }
    this.lastCredentialRefreshAt = readAt;
    this.publishSessionChange({ reason: 'expiryUpdated' });
  }

  /**
   * Stores a refreshed expiry. Clients (tabs) signing with the same key share the stored record,
   * and another one may have activated another wallet in it since this client last wrote it (this
   * client follows that through `reconcileWithStoredSession`), so only its expiry changes. A record
   * of another credential belongs to a newer session elsewhere, and a missing one was signed out
   * there: neither is written. Throws when storage fails.
   */
  private persistRefreshedSessionExpiry(
    wallet: WalletAccount,
    refreshed: WalletSessionMetadata
  ): void {
    const stored = this.loadStoredSessionRecord()?.record;
    if (
      stored &&
      normalizeCredentialId(stored.signerCredentialId) ===
        normalizeCredentialId(refreshed.signerCredentialId)
    ) {
      const record: StoredSessionRecord = { ...stored, expiresAt: refreshed.expiresAt };
      this.storage.set(this.storageKeys.session, JSON.stringify(record));
    }
    this.sessionExpiresAt = refreshed.expiresAt;
    this.scheduleSessionExpiry(this.sessionFromMetadata(wallet, refreshed));
  }

  /** Signs a session request once no expiry read is in flight, and counts it while in flight. */
  private sessionRequestFetch(fetch: Fetch): Fetch {
    return async (input: RequestInfo, init?: RequestInit): Promise<Response> => {
      const signal = init?.signal ?? undefined;
      while (this.credentialReadInFlight) await untilAborted(this.credentialReadInFlight, signal);
      this.signedSessionRequestsInFlight += 1;
      let inFlight = true;
      const finish = () => {
        if (!inFlight) return;
        inFlight = false;
        this.signedSessionRequestsInFlight -= 1;
        if (this.signedSessionRequestsInFlight === 0) {
          for (const resume of this.signedSessionRequestsIdleWaiters.splice(0)) resume();
        }
      };
      // Aborted before it was sent, the request can no longer reach WaaS, so it stops holding up
      // expiry reads even while a slow signer is still finishing.
      const finishIfNotSent = () => {
        if (signal && !wasRequestSent(signal)) finish();
      };
      signal?.addEventListener('abort', finishIfNotSent, { once: true });
      try {
        return await fetch(input, init);
      } finally {
        signal?.removeEventListener('abort', finishIfNotSent);
        finish();
      }
    };
  }

  /** Signs an expiry read once no other signed session request or read is in flight. */
  private credentialReadFetch(fetch: Fetch): Fetch {
    return async (input: RequestInfo, init?: RequestInit): Promise<Response> => {
      const signal = init?.signal ?? undefined;
      while (this.signedSessionRequestsInFlight > 0 || this.credentialReadInFlight) {
        await untilAborted(
          this.credentialReadInFlight ??
            new Promise<void>((resume) => this.signedSessionRequestsIdleWaiters.push(resume)),
          signal
        );
      }
      let release!: () => void;
      this.credentialReadInFlight = new Promise<void>((resolve) => (release = resolve));
      let inFlight = true;
      const finish = () => {
        if (!inFlight) return;
        inFlight = false;
        this.credentialReadInFlight = undefined;
        release();
      };
      // As for session requests: a read aborted before it was sent releases the requests waiting
      // for it.
      const finishIfNotSent = () => {
        if (signal && !wasRequestSent(signal)) finish();
      };
      signal?.addEventListener('abort', finishIfNotSent, { once: true });
      try {
        return await fetch(input, init);
      } finally {
        signal?.removeEventListener('abort', finishIfNotSent);
        finish();
      }
    };
  }

  /**
   * Wraps the fetch of the clients that sign with the session credential. After a successful session
   * request it starts a background expiry refresh once the last read (sign-in or refresh) is at
   * least 6 hours old, and it records when WaaS rejects the session credential, so
   * only those rejections end the session (public requests can return 7202 for other credentials).
   */
  private sessionActivityFetch(fetch: Fetch): Fetch {
    return async (input: RequestInfo, init?: RequestInit): Promise<Response> => {
      const revision = this.sessionRevision;
      const hadActiveSession = this.activeWalletAccount !== undefined;
      const response = await fetch(input, init);
      if (!hadActiveSession) return response;
      if (response.ok) {
        if (this.sessionRevision === revision) this.refreshSessionCredentialIfDue();
        return response;
      }
      const errorCode = await waasErrorCode(response);
      if (errorCode !== undefined && isCredentialGoneCode(errorCode)) {
        this.rejectedSessionCredentialRevision = revision;
      } else if (errorCode === 7207 && this.sessionRevision === revision) {
        // Unauthorized: a wallet access error, or a revoked credential. `GetCredential` involves no
        // wallet, so it tells them apart: it fails with 7207 and ends the session only when the
        // credential was revoked. One read in flight at a time is shared.
        void this.refreshSessionCredential();
      }
      return response;
    };
  }

  private refreshSessionCredentialIfDue(): void {
    if (!this.activeWalletAccount) return;
    const lastRefreshAt = this.lastCredentialRefreshAt;
    if (
      lastRefreshAt !== undefined &&
      Date.now() - lastRefreshAt < CREDENTIAL_REFRESH_INTERVAL_MS
    ) {
      return;
    }
    void this.refreshSessionCredential();
  }

  private isCurrentSessionSnapshot(session: SessionSnapshot): boolean {
    if (session.wallet) {
      return (
        this.activeWalletAccount?.id === session.wallet.id &&
        this.sessionExpiresAt === session.expiresAt
      );
    }

    return (
      !!this.activePendingWalletSelection &&
      this.activePendingWalletSelection.metadata.expiresAt === session.expiresAt
    );
  }

  private loginHintForProvider(
    provider: ResolvedOidcProviderConfig,
    loginHint: string | undefined
  ): string | undefined {
    return builtInOidcConfigForIssuer(provider.issuer)?.provider === 'google'
      ? loginHint
      : undefined;
  }

  private sessionLifetimeSeconds(value: number | undefined, operation: WalletOperation): number {
    const lifetime = value ?? DEFAULT_SESSION_LIFETIME_SECONDS;
    if (!Number.isInteger(lifetime) || lifetime < 1 || lifetime > MAX_SESSION_LIFETIME_SECONDS) {
      throw new Error(
        `${operation} requires sessionLifetimeSeconds to be an integer between 1 and ${MAX_SESSION_LIFETIME_SECONDS}`
      );
    }
    return lifetime;
  }

  /**
   * Ends the session and any pending sign-in for a new one. The new revision is read before the
   * first await, so a sign-in or sign-out that starts meanwhile supersedes this one.
   */
  private async beginSignIn(operation: WalletOperation): Promise<number> {
    const cleared = this.clearSession({ operation });
    const revision = this.sessionRevision;
    await cleared;
    this.requireCurrentSessionRevision(revision, operation);
    return revision;
  }

  private requireCurrentSessionRevision(revision: number, operation: WalletOperation): void {
    if (this.sessionRevision !== revision) {
      throw new OMSWalletSessionError({
        operation,
        message: 'Wallet session changed while auth was in flight'
      });
    }
  }

  private async runOperation<T>(operation: WalletOperation, action: () => Promise<T>): Promise<T> {
    const revision = this.sessionRevision;
    const hadActiveSession = this.activeWalletAccount !== undefined;
    try {
      return await action();
    } catch (error) {
      throw await this.operationError(error, operation, revision, hadActiveSession);
    }
  }

  /**
   * `toOMSWalletError`, reporting a request that was not sent because its session ended as a session
   * error. `revision` is the one the operation started in.
   */
  private walletError(
    error: unknown,
    operation: WalletOperation,
    revision: number
  ): OMSWalletError {
    const cause = (error as { cause?: unknown } | undefined)?.cause;
    if (!isWithdrawnRequest(error) && !isWithdrawnRequest(cause)) {
      return toOMSWalletError(error, operation);
    }
    return this.expiredSessionRevision === revision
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
   * Maps an operation failure. When WaaS rejected a request signed with the active session's
   * credential as not found or expired, the session ends like a local expiry and the operation fails with
   * `OMS_SESSION_EXPIRED`. A rejected Execute is mapped the same way (it never ran); status-polling
   * errors after a submitted transaction keep their shape so `txnId` is not lost.
   */
  private async operationError(
    error: unknown,
    operation: WalletOperation,
    revision: number,
    hadActiveSession: boolean
  ): Promise<OMSWalletError> {
    const sdkError = this.walletError(error, operation, revision);
    if (
      !hadActiveSession ||
      !isCredentialEndedError(sdkError) ||
      this.rejectedSessionCredentialRevision !== revision
    ) {
      return sdkError;
    }

    const session = this.activeSessionSnapshot();
    if (this.sessionRevision === revision && session) {
      // A guest that signed in again keeps its session; the operation can be retried.
      if (await this.expireSession(session)) return sdkError;
    } else if (this.expiredSessionRevision !== revision) {
      // The session changed for another reason (sign-out or a new sign-in) while in flight.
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
}

/** Refuses parameters that do not apply to the chosen kind of OIDC provider. */
function requireParamsForOidcProvider(params: {
  provider: OidcProviderConfig;
  authorizeParams?: Record<string, string>;
  omsRelayReturnUri?: string;
}): void {
  const isOmsRelayProvider = isOmsRelayOidcProvider(params.provider);
  if (isOmsRelayProvider && params.authorizeParams !== undefined) {
    throw new Error('OMS relay OIDC authorization parameters are fixed by the SDK');
  }
  if (!isOmsRelayProvider && params.omsRelayReturnUri !== undefined) {
    throw new Error(
      'omsRelayReturnUri is only supported for SDK built-in Google and Apple OIDC providers'
    );
  }
}

function defaultRedirectAuthStorage(): StorageManager | undefined {
  return SessionStorageManager.isAvailable() ? new SessionStorageManager() : undefined;
}

function createApiKeyFetch(publishableKey: () => string): Fetch {
  return async (input: RequestInfo, init?: RequestInit): Promise<Response> => {
    const existingHeaders = (init?.headers ?? {}) as Record<string, string>;
    const headers: Record<string, string> = {
      ...existingHeaders,
      'Api-Key': publishableKey()
    };

    return globalThis.fetch(input, { ...init, headers });
  };
}

/** A copy of `value` as it would be sent, so later changes to the caller's objects have no effect. */
function jsonCopy<T>(value: T): T {
  return value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T);
}

// Mirrors the wallet service: it builds the signature from the arg types and accepts a bare name.
const contractMethodNamePattern = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

function requireContractMethodName(method: string): void {
  if (!contractMethodNamePattern.test(method)) {
    throw new Error(
      `method must be a function name such as 'transfer', not a signature; got '${method}'`
    );
  }
}

function isTronNetwork(network: SolanaNetwork | TronNetwork): network is TronNetwork {
  return (Object.values(TronNetworks) as string[]).includes(network);
}

function isWalletType(value: unknown): value is WalletType {
  return typeof value === 'string' && Object.values(WalletType).includes(value as WalletType);
}

function isOidcAuthMode(value: unknown): value is OidcAuthMode {
  return value === AuthMode.AuthCode || value === AuthMode.AuthCodePKCE;
}

function isCredentialSigningAlgorithm(value: unknown): value is CredentialSigningAlgorithm {
  return value === 'ecdsa-p256-sha256' || value === 'ecdsa-p256k-eip191';
}

function isWalletSelectionBehavior(value: unknown): value is WalletSelectionBehavior {
  return value === 'automatic' || value === 'manual';
}

function sameEmailAuthCompletionParams(
  left: EmailAuthCompletionParams,
  right: EmailAuthCompletionParams
): boolean {
  return (
    left.code === right.code &&
    left.walletType === right.walletType &&
    left.walletSelection === right.walletSelection
  );
}

function normalizeCredentialId(value: string): string {
  return value.trim().toLowerCase();
}

/** Waits before each resend of the `UseWallet` that ends a guest upgrade. */
const UPGRADE_BIND_BACKOFF_MS = [500, 1500];

/**
 * Whether WaaS may have committed the guest upgrade that failed with `error`: no answer, a 5xx, an
 * answer that is not proven to be WaaS's, or a commitment an earlier attempt already used.
 */
function isUpgradeOutcomeUnknown(error: OMSWalletError): boolean {
  if (
    error.code === 'OMS_AUTH_COMMITMENT_CONSUMED' ||
    error.code === 'OMS_ATTESTATION_VERIFICATION_FAILED'
  ) {
    return true;
  }
  const waasCode = error.upstreamError?.service === 'waas' ? Number(error.upstreamError.code) : NaN;
  return !(waasCode >= 0) || (error.status ?? 0) >= 500;
}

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

/** The WaaS error code of a failed response, or undefined when its body has none. */
async function waasErrorCode(response: Response): Promise<number | undefined> {
  try {
    const body = (await response.clone().json()) as { code?: unknown } | null;
    return typeof body?.code === 'number' ? body.code : undefined;
  } catch {
    return undefined;
  }
}

function isPromiseLike(value: unknown): value is Promise<void> {
  return !!value && typeof (value as { catch?: unknown }).catch === 'function';
}

function cloneSessionAuth(auth: OMSWalletSessionAuth): OMSWalletSessionAuth;
function cloneSessionAuth(auth: undefined): undefined;
function cloneSessionAuth(auth: OMSWalletSessionAuth | undefined): OMSWalletSessionAuth | undefined;
function cloneSessionAuth(
  auth: OMSWalletSessionAuth | undefined
): OMSWalletSessionAuth | undefined {
  return auth ? { ...auth } : undefined;
}

function cloneWalletAccount<T extends WalletAccount>(wallet: T): T {
  return { ...wallet };
}

function expiredSessionOf(session: SessionSnapshot, expiredAt: string): OMSWalletExpiredSession {
  return Object.freeze({
    wallet: session.wallet ? Object.freeze(cloneWalletAccount(session.wallet)) : undefined,
    session: Object.freeze({
      expiresAt: session.expiresAt,
      auth: Object.freeze({ ...session.auth })
    }),
    expiredAt
  });
}

/** Whether two records with only primitive fields hold the same values. */
function isSameFlatRecord(a: object, b: object): boolean {
  const aEntries = Object.entries(a).filter(([, value]) => value !== undefined);
  const bRecord = b as Record<string, unknown>;
  return (
    aEntries.length === Object.values(b).filter((value) => value !== undefined).length &&
    aEntries.every(([key, value]) => bRecord[key] === value)
  );
}

/** The parts of a browser `Document` that `whenInForeground` uses. */
interface ForegroundDocument {
  visibilityState?: string;
  prerendering?: boolean;
  addEventListener?(type: string, listener: () => void): void;
  removeEventListener?(type: string, listener: () => void): void;
}

/**
 * Runs `action` now when the page is visible and not prerendering, or outside a browser (no
 * `document`); otherwise once, when both hold. Returns a function that cancels a pending wait.
 */
function whenInForeground(action: () => void): (() => void) | undefined {
  const doc = (globalThis as { document?: ForegroundDocument }).document;
  const isForeground = () => doc?.visibilityState === 'visible' && !doc.prerendering;
  if (!doc?.addEventListener || isForeground()) {
    action();
    return undefined;
  }
  const cancel = () => {
    doc.removeEventListener?.('visibilitychange', onChange);
    doc.removeEventListener?.('prerenderingchange', onChange);
  };
  const onChange = () => {
    if (!isForeground()) return;
    cancel();
    action();
  };
  doc.addEventListener('visibilitychange', onChange);
  doc.addEventListener('prerenderingchange', onChange);
  return cancel;
}

/**
 * Derives the lifetime cap from a sign-in: at least the send time plus the requested lifetime (the
 * server's clock can only put it later), and never before the expiry WaaS reported. Undefined when
 * the response's expiry is not usable (not after the send time).
 */
function signInExpiryBounds(
  expiresAt: string,
  sent: CompleteAuthSent
): SessionExpiryBounds | undefined {
  const expiresAtMs = Date.parse(expiresAt);
  if (!Number.isFinite(expiresAtMs) || expiresAtMs <= sent.sentAt) return undefined;
  return { expiryCeilingMs: Math.max(sent.sentAt + sent.lifetimeSeconds * 1000, expiresAtMs) };
}

/**
 * Whether the session's lifetime cap has passed. WaaS never extends a session past it, so the session
 * has ended without asking. The cap is estimated from the sign-in's send time, so it can be earlier
 * than WaaS's by that request's latency.
 */
function hasPassedLifetimeCap(bounds: SessionExpiryBounds | undefined): boolean {
  return !!bounds && Date.now() >= bounds.expiryCeilingMs;
}

/** Reads the lifetime cap of a stored session record; undefined when absent or invalid. */
function storedSessionExpiryBounds(record: {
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

/** The SDK's own Google or Apple configuration, when `issuer` is theirs. */
function builtInOidcConfigForIssuer(issuer: string): ResolvedOidcProviderConfig | undefined {
  return Object.values(OmsRelayOidcProviders)
    .map(resolveOidcProviderConfig)
    .find((config) => config.issuer === issuer);
}

function tronMaxBurnRequest(maxBurn: bigint | undefined): string | undefined {
  if (maxBurn === undefined) return undefined;
  if (typeof maxBurn !== 'bigint' || maxBurn <= 0n) {
    throw new OMSWalletValidationError({ message: 'maxBurn must be a positive bigint, in sun' });
  }
  return maxBurn.toString();
}

/**
 * WaaS applied the cap only if the quote carries `maxBurn`; an enclave without the feature ignores
 * the request field. Nothing has been sent yet, so a quote that does not prove the cap stops here.
 */
function requireTronMaxBurnFits(prepared: PrepareResponse, maxBurn: bigint | undefined): void {
  if (maxBurn === undefined) return;
  const quoted =
    typeof prepared.maxBurn === 'string' && /^(0|[1-9]\d*)$/.test(prepared.maxBurn)
      ? BigInt(prepared.maxBurn)
      : undefined;
  if (quoted === undefined) {
    throw invalidResponseError('WaaS did not confirm the maxBurn cap; nothing was sent');
  }
  if (quoted > maxBurn) {
    throw invalidResponseError(
      `WaaS quoted a worst-case burn of ${quoted} sun, above the maxBurn cap of ${maxBurn}; nothing was sent`
    );
  }
}

const MAX_SESSION_EXPIRY_TIMER_MS = 2_147_483_647;
/** Refresh the expiry after a successful wallet call once the last read is this old (6 hours). */
const CREDENTIAL_REFRESH_INTERVAL_MS = 6 * 60 * 60 * 1000;
/** Retry delays for an expiry read that could not reach WaaS (1 minute, doubling to 15 minutes). */
const CREDENTIAL_REFRESH_RETRY_MIN_MS = 60_000;
const CREDENTIAL_REFRESH_RETRY_MAX_MS = 15 * 60_000;
