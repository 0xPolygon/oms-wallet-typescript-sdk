import type { ContractFunctionName, Abi, Address, EncodeFunctionDataParameters } from 'viem';

import { encodeFunctionData } from 'viem';

import type { CredentialSigner } from '../credentialSigner.js';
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
  HPKEPayload
} from '../generated/waas.gen.js';
import type { Network, SolanaNetwork, TronNetwork } from '../networks.js';
import type { OidcProviderConfig, ResolvedOidcProviderConfig } from '../oidc.js';
import type { OMSWalletEnvironment } from '../publishableKey.js';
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
  SendContractTransactionParams,
  SendDataTransactionParams,
  SendNativeTransactionParams,
  SendSolanaTransferParams,
  SendTransactionParams,
  SendTransactionResponse,
  SendTronTransactionParams,
  CallTronContractParams,
  TransactionStatusPollingOptions,
  FeeOptionSelector
} from '../types/transactionTypes.js';
import type {
  AbiArg,
  OidcAuthMode,
  TransactionStatusResponse,
  WalletImportCipherSuite
} from '../types/waas.js';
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
  OMSWalletSessionAuth,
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
import type { PendingOidcRedirectAuth } from '../wallet/redirectStore.js';
import type {
  CompleteAuthSent,
  EmailAttempt,
  EmailAuthCompletionParams,
  Holding,
  KeySlot,
  LinkedSignIn,
  SignIn,
  State
} from '../wallet/state.js';

import { WebCryptoP256CredentialSigner } from '../credentialSigner.js';
import {
  isCredentialEndedError,
  isOMSWalletError,
  isUnauthorizedError,
  OMSWalletSessionError,
  OMSWalletValidationError,
  OMSWalletStorageError,
  OMSWalletTransactionError,
  walletOutcomeUnconfirmed,
  OMSWalletSelectionError,
  toOMSWalletError
} from '../errors.js';
import {
  IdentityType,
  AuthMode as GeneratedAuthMode,
  AuthPurpose as GeneratedAuthPurpose,
  CredentialType,
  KeyFormat as GeneratedKeyFormat,
  TransportPurpose as GeneratedTransportPurpose
} from '../generated/waas.gen.js';
import { isWalletNotFoundCode } from '../internal/protocol/waasErrors.js';
import {
  isOmsRelayOidcProvider,
  OmsRelayOidcProviders,
  resolveOidcProviderConfig
} from '../oidc.js';
import { WalletOperation } from '../operations.js';
import { RESERVED_MESSAGE_PREFIX, isReservedMessage } from '../reservedMessages.js';
import { wasRequestSent, withWebLock } from '../signedFetch.js';
import { createDefaultStorage } from '../storageManager.js';
import {
  AuthMode,
  TransactionMode,
  TransactionStatus,
  WalletImportCipherSuite as WalletImportCipherSuiteValues,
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
import { WaasApi } from '../wallet/api.js';
import { selectFeeOption } from '../wallet/fees.js';
import { RedirectStore, defaultRedirectAuthStorage } from '../wallet/redirectStore.js';
import { Sessions } from '../wallet/sessions.js';
import { SessionStore } from '../wallet/sessionStore.js';
import {
  Idle,
  Session,
  isExpired,
  keyState,
  lifetimeCap,
  sameCredential
} from '../wallet/state.js';
import {
  requireBase64,
  sealWalletImportPrivateKey,
  validateWalletImportReference,
  walletImportPlaintext
} from '../walletImport.js';
import { IndexerClientImpl } from './indexerClient.js';

interface ResolvedOidcRedirect {
  provider: ResolvedOidcProviderConfig;
  authMode: OidcAuthMode;
  providerRedirectUri: string;
  omsRelayReturnUri: string | undefined;
  authorizeParams: Readonly<Record<string, string>> | undefined;
}

interface PolledTransactionStatus {
  response: TransactionStatusResponse;
  resolution: 'resolved' | 'timed-out';
}

type PendingWalletSelectionActionRunner = <T>(
  operation: WalletOperation,
  action: () => Promise<T>
) => Promise<T>;

/** A pending manual wallet selection, held by its session. */
type Offer = Extract<Holding, { kind: 'offer' }>;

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
  private readonly api: WaasApi;
  private readonly sessions: Sessions;
  private readonly sessionStore: SessionStore;
  private readonly redirectStore: RedirectStore;
  /** A key of its own that sign-in and sign-out leave alone. Undefined for a custom signer without one. */
  private readonly guestSigner: CredentialSigner | undefined;
  private readonly guestLockName: string;
  /** Settles when the last queued guest sign-in or guest link is done; they never overlap. */
  private guestKeyQueue: Promise<unknown> = Promise.resolve();
  private readonly indexerClient: IndexerClientImpl;
  private readonly environment: OMSWalletEnvironment;
  private readonly projectId: string;
  /** The key sent with each request; a rotated key of the same project replaces it. */
  private publishableKey: string;
  private readonly fastTransactionStatusPollIntervalMs = 400;
  private readonly fastTransactionStatusPollCount = 5;
  private readonly transactionStatusPollIntervalMs = 2_000;
  private readonly transactionStatusPollTimeoutMs = 60_000;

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
    endorsement?: ConstructorParameters<typeof WaasApi>[0]['endorsement'];
  }) {
    this.environment = params.environment;
    this.projectId = params.projectId;
    this.publishableKey = params.publishableKey;
    const storageKeys = sessionStorageKeys(params.projectId, params.environment.walletApiUrl);
    this.guestLockName = `oms-wallet-guest-reauth:${storageKeys.scope}`;
    this.redirectStore = new RedirectStore(
      params.redirectAuthStorage ?? defaultRedirectAuthStorage(),
      storageKeys.redirectAuth
    );
    const usesDefaultSigner = params.credentialSigner === undefined;
    const mainSigner =
      params.credentialSigner ?? new WebCryptoP256CredentialSigner(storageKeys.webCryptoCredential);
    this.guestSigner =
      params.guestCredentialSigner ??
      (usesDefaultSigner
        ? new WebCryptoP256CredentialSigner(storageKeys.webCryptoGuestCredential)
        : undefined);
    this.sessionStore = new SessionStore({
      storage: params.storage ?? createDefaultStorage(),
      keys: storageKeys,
      scope: {
        projectId: params.projectId,
        walletApiUrl: params.environment.walletApiUrl,
        indexerGatewayUrl: params.environment.indexerGatewayUrl
      },
      acceptsGuestSlot: !!this.guestSigner
    });
    this.api = new WaasApi({
      environment: params.environment,
      projectId: params.projectId,
      publishableKey: () => this.publishableKey,
      signers: { main: mainSigner, guest: this.guestSigner },
      trustedPcr0s: params.trustedPcr0s,
      endorsement: params.endorsement,
      observe: (at, send) => this.sessions.observe(at, send)
    });
    this.sessions = new Sessions(
      this.sessionStore,
      this.redirectStore,
      {
        main: {
          signer: mainSigner,
          defaultRecordId: usesDefaultSigner ? storageKeys.webCryptoCredential : undefined
        },
        guest: this.guestSigner && {
          signer: this.guestSigner,
          defaultRecordId:
            usesDefaultSigner && params.guestCredentialSigner === undefined
              ? storageKeys.webCryptoGuestCredential
              : undefined
        }
      },
      storageKeys.session,
      (at) => this.api.credential(at).getCredential()
    );
    this.sessions.renew = (at) => this.renewGuest(at);
    this.indexerClient = new IndexerClientImpl({
      publishableKey: params.publishableKey,
      environment: params.environment
    });
    this.sessions.restore();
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
    return this.sessions.activeWallet;
  }

  /**
   * Durable metadata for the active wallet session. Defined exactly when `activeWallet` is. The same
   * frozen object until it changes.
   */
  get session(): OMSWalletSession | undefined {
    return this.sessions.session;
  }

  onSessionChange(listener: OMSWalletSessionChangeListener): () => void {
    return this.sessions.events.on(listener);
  }

  /**
   * Initiates email-based OTP authentication by sending a one-time code to the given address.
   *
   * After this resolves, show your OTP entry UI and pass the code to `completeEmailAuth`.
   */
  async startEmailAuth(params: StartEmailAuthParams): Promise<void> {
    return this.sessions.run(WalletOperation.startEmailAuth, async () => {
      const sessionLifetimeSeconds = this.sessionLifetimeSeconds(
        params.sessionLifetimeSeconds,
        WalletOperation.startEmailAuth
      );
      const at = await this.sessions.begin(WalletOperation.startEmailAuth);
      const request: CommitVerifierRequest = {
        identityType: IdentityType.Email,
        authMode: GeneratedAuthMode.OTP,
        metadata: {},
        handle: params.email
      };
      const response = await this.api.auth(at).commitVerifier(request);
      this.sessions.requireCurrent(at, WalletOperation.startEmailAuth);
      at.emailCode = {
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
    return this.sessions.run(WalletOperation.completeEmailAuth, async () => {
      const completionParams: EmailAuthCompletionParams = {
        code: params.code,
        walletType: params.walletType ?? WalletType.Ethereum,
        walletSelection: params.walletSelection ?? 'automatic'
      };
      const at = this.sessions.current;
      const attempt = at instanceof Idle ? at.emailCode : undefined;
      if (!(at instanceof Idle) || !attempt) {
        throw new OMSWalletSessionError({
          operation: WalletOperation.completeEmailAuth,
          message: 'No email sign-in in progress. Call startEmailAuth first.'
        });
      }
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
        this.completeEmailAuthAttempt(at, attempt, completionParams).catch((error) => {
          const sdkError = toOMSWalletError(error, WalletOperation.completeEmailAuth);
          if (at.emailCode === attempt && attempt.completion?.promise === promise) {
            // An unverifiable response may mean the answer was already used, so a retry must
            // start sign-in again rather than resubmit this verifier.
            if (
              sdkError.code === 'OMS_AUTH_COMMITMENT_CONSUMED' ||
              sdkError.code === 'OMS_ATTESTATION_VERIFICATION_FAILED'
            ) {
              at.emailCode = undefined;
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
    return this.sessions.run(WalletOperation.signInWithOidcIdToken, async () => {
      // Invalid input leaves the current session alone.
      const sessionLifetimeSeconds = this.sessionLifetimeSeconds(
        params.sessionLifetimeSeconds,
        WalletOperation.signInWithOidcIdToken
      );
      const idTokenExpiresAt = oidcIdTokenExpiresAtEpochSeconds(params.idToken);
      const at = await this.sessions.begin(WalletOperation.signInWithOidcIdToken);
      const requireCurrentAuth = () =>
        this.sessions.requireCurrent(at, WalletOperation.signInWithOidcIdToken);

      const handle = await oidcIdTokenHandleHash(params.idToken);
      requireCurrentAuth();
      const commitment = await this.api.auth(at).commitVerifier({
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
      const response = await this.api.auth(at).completeAuth(completeRequest);
      requireCurrentAuth();
      return this.completeWalletAuth(
        at,
        response,
        { sentAt, lifetimeSeconds: sessionLifetimeSeconds },
        params.walletType ?? WalletType.Ethereum,
        params.walletSelection ?? 'automatic',
        this.oidcIdTokenSessionAuthFromParams(params, response),
        WalletOperation.signInWithOidcIdToken,
        requireCurrentAuth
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
    return this.sessions.run(WalletOperation.startOidcRedirectAuth, async () => {
      const previousSession = this.session;
      const redirect = this.resolveOidcRedirect(params, 'startOidcRedirectAuth');
      const sessionLifetimeSeconds =
        params.sessionLifetimeSeconds === undefined
          ? undefined
          : this.sessionLifetimeSeconds(
              params.sessionLifetimeSeconds,
              WalletOperation.startOidcRedirectAuth
            );
      const at = await this.sessions.begin(WalletOperation.startOidcRedirectAuth);
      return this.beginOidcRedirect(redirect, WalletOperation.startOidcRedirectAuth, {
        at,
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
    this.redirectStore.requireStorage();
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
      /** The state the redirect was asked for in. */
      at: State;
      walletType: WalletType;
      walletSelection?: WalletSelectionBehavior;
      sessionLifetimeSeconds?: number;
      loginHint: string | undefined;
      linkWalletIds?: string[];
    }
  ): Promise<StartOidcRedirectAuthResult> {
    const { provider, authMode, providerRedirectUri, omsRelayReturnUri } = redirect;
    const { at } = options;
    const signer = this.sessions.signer(at.slot);
    const requireCurrentAuth = () => this.sessions.requireCurrent(at, operation);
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
    const response = await this.api.auth(at).commitVerifier(request);
    requireCurrentAuth();
    const signerCredentialId = await signer.credentialId();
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
      signerKeyType: signer.signingAlgorithm,
      expectedCallbackUri: omsRelayReturnUri ?? providerRedirectUri,
      issuer: provider.issuer,
      projectId: this.projectId
    };
    this.redirectStore.save(pending);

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
    return this.sessions.run(WalletOperation.completeOidcRedirectAuth, async (at) => {
      let consumed: PendingOidcRedirectAuth | undefined;
      const requireCurrentAuth = () =>
        this.sessions.requireCurrent(at, WalletOperation.completeOidcRedirectAuth);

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
        const response = await this.api.auth(at).completeAuth(request);
        requireCurrentAuth();
        const result = await this.completeWalletAuth(
          at,
          response,
          { sentAt, lifetimeSeconds: sessionLifetimeSeconds },
          pending.walletType,
          walletSelection,
          this.oidcRedirectSessionAuthFromPending(pending, response),
          WalletOperation.completeOidcRedirectAuth,
          requireCurrentAuth
        );

        if (walletSelection === 'automatic' && !this.activeWallet) {
          throw new Error('OIDC auth completed without an active wallet');
        }

        return result;
      } finally {
        if (consumed) {
          try {
            this.redirectStore.clearConsumed(consumed);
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

    this.redirectStore.requireStorage();
    if (!callback.state || (!callback.code && !callback.error)) {
      throw new Error('OIDC callback URL is missing code or state');
    }
    const pending = this.redirectStore.load();
    this.validateOidcState(callback.state, pending);
    if (!matchesRedirectUri(callbackUrl, pending.expectedCallbackUri)) return undefined;
    if ((pending.linkWalletIds !== undefined) !== link) return undefined;
    if (pending.consumed) {
      throw new Error('No pending OIDC redirect auth found');
    }
    this.redirectStore.markConsumed(pending);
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
    return this.sessions.run(WalletOperation.signInAsGuest, async () => {
      const operation = WalletOperation.signInAsGuest;
      this.requireGuestSigner(operation);
      const walletType = params.walletType ?? WalletType.Ethereum;
      const at = await this.sessions.begin(operation, 'guest');
      try {
        const record = this.sessionStore.loadGuest();
        const { response, sent } = await this.authenticateGuest(at, operation);
        this.sessions.requireCurrent(at, operation);
        const storedWalletId = record?.walletIds[walletType];
        let wallet: WalletAccount;
        if (storedWalletId) {
          // Never a new wallet in its place: the guest's funds are in this one.
          wallet = await this.requestUseWallet(at, storedWalletId).catch((error: unknown) => {
            // Any other failure says nothing about the key: the app can retry the sign-in.
            throw isWalletNotFoundError(error) ? guestWalletUnreachable(error, operation) : error;
          });
        } else {
          const owned = (await this.listAllWalletsFromAuthResponse(at, response)).find(
            (candidate) => candidate.type === walletType
          );
          wallet = owned
            ? await this.requestUseWallet(at, owned.id)
            : await this.requestCreateWallet(at, walletType);
        }
        this.sessions.requireCurrent(at, operation);
        this.sessionStore.saveGuest({ ...record?.walletIds, [walletType]: wallet.id }, operation);
        const signIn = await this.signInOf(at.slot, response, sent, {
          type: 'guest',
          email: undefined
        });
        this.sessions.install(at, signIn, { kind: 'wallet', wallet }, sent.sentAt, operation);
        return { wallet: { ...wallet } };
      } catch (error) {
        if (this.sessions.current === at) at.slot = 'main';
        throw error;
      }
    });
  }

  async deleteGuestAccount(): Promise<void> {
    return this.sessions.run(WalletOperation.deleteGuestAccount, async (at) => {
      const operation = WalletOperation.deleteGuestAccount;
      // A guest session, or a guest sign-in still running. An account's sign-in is left alone.
      const isGuest =
        at instanceof Session && at.wallet ? at.signIn.auth.type === 'guest' : at.slot === 'guest';
      if (isGuest) await this.sessions.end(at, 'signOut', { operation });
      // An upgraded guest's key signs the linked account's session; it goes when that session ends.
      if (this.sessions.current.slot !== 'guest') await this.guestSigner?.clear?.();
      try {
        this.sessionStore.deleteGuest();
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
    return this.sessions.run(WalletOperation.listAccounts, async () => {
      const at = await this.sessions.require(WalletOperation.listAccounts);
      const walletId = at.wallet!.id;
      const accounts: LinkedAccount[] = [];
      let cursor: string | undefined;
      do {
        const response = await this.api.waas(at).listAccounts({
          walletId,
          ...(cursor ? { page: { cursor } } : {})
        });
        await this.requireSameWallet(at, walletId, WalletOperation.listAccounts);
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
    return this.sessions.run(WalletOperation.startEmailLink, async () => {
      const callWalletId = this.activeWallet?.id;
      const at = await this.sessions.require(WalletOperation.startEmailLink);
      at.emailLink = undefined;
      const walletIds = await this.linkWalletIds(at, callWalletId, WalletOperation.startEmailLink);
      const response = await this.api.auth(at).commitVerifier({
        identityType: IdentityType.Email,
        authMode: GeneratedAuthMode.OTP,
        metadata: {},
        handle: params.email,
        purpose: GeneratedAuthPurpose.Link
      });
      this.sessions.requireCurrent(at, WalletOperation.startEmailLink);
      at.emailLink = {
        verifier: response.verifier,
        challenge: response.challenge,
        walletIds,
        email: params.email
      };
    });
  }

  /** Links the email `startEmailLink` sent the code to. The signed-in identity stays signed in. */
  async completeEmailLink(params: CompleteEmailLinkParams): Promise<void> {
    return this.sessions.run(WalletOperation.completeEmailLink, async (at) => {
      const attempt = at instanceof Session ? at.emailLink : undefined;
      if (!(at instanceof Session) || !attempt) {
        throw new OMSWalletSessionError({
          operation: WalletOperation.completeEmailLink,
          message: 'No email link in progress. Call startEmailLink first.'
        });
      }
      await this.sessions.require(WalletOperation.completeEmailLink);
      const answer = await hashEmailAuthAnswer(attempt.challenge, params.code);
      try {
        await this.linkAccount(
          at,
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
          at.emailLink = undefined;
        }
        throw error;
      }
      if (at.emailLink === attempt) at.emailLink = undefined;
    });
  }

  /** Links the identity of an app-provided OIDC ID token to the active wallet. */
  async linkOidcIdToken(params: LinkOidcIdTokenParams): Promise<void> {
    return this.sessions.run(WalletOperation.linkOidcIdToken, async () => {
      const walletId = this.activeWallet?.id;
      const at = await this.sessions.require(WalletOperation.linkOidcIdToken);
      const walletIds = await this.linkWalletIds(at, walletId, WalletOperation.linkOidcIdToken);
      const commitment = await this.api.auth(at).commitVerifier({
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
      this.sessions.requireCurrent(at, WalletOperation.linkOidcIdToken);
      await this.linkAccount(
        at,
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
    return this.sessions.run(WalletOperation.startOidcRedirectLink, async () => {
      const walletId = this.activeWallet?.id;
      const redirect = this.resolveOidcRedirect(params, 'startOidcRedirectLink');
      const at = await this.sessions.require(WalletOperation.startOidcRedirectLink);
      const linkWalletIds = await this.linkWalletIds(
        at,
        walletId,
        WalletOperation.startOidcRedirectLink
      );
      return this.beginOidcRedirect(redirect, WalletOperation.startOidcRedirectLink, {
        at,
        walletType: at.wallet!.type,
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
    return this.sessions.run(WalletOperation.completeOidcRedirectLink, async () => {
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
        const at = await this.sessions.require(WalletOperation.completeOidcRedirectLink);
        const walletIds = pending.linkWalletIds!;
        if (!walletIds.includes(at.wallet!.id)) {
          throw new OMSWalletSessionError({
            operation: WalletOperation.completeOidcRedirectLink,
            message: 'The active wallet changed since the link started'
          });
        }
        await this.linkAccount(
          at,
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
            this.redirectStore.clearConsumed(consumed);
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
    return this.sessions.run(WalletOperation.unlinkAccount, async () => {
      const walletId = this.activeWallet?.id;
      const identity = toGeneratedIdentity(params.identity);
      const at = await this.sessions.require(WalletOperation.unlinkAccount);
      await this.api.waas(at).unlinkAccount({
        walletId: this.requireCall(at, walletId, WalletOperation.unlinkAccount),
        identity
      });
    });
  }

  /**
   * Browser convenience wrapper that starts an OIDC redirect and navigates to the provider.
   */
  async signInWithOidcRedirect(params: SignInWithOidcRedirectParams): Promise<void> {
    return this.sessions.run(WalletOperation.signInWithOidcRedirect, async () => {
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
    return this.sessions.run(WalletOperation.signOut, (at) =>
      this.sessions.end(at, 'signOut', { operation: WalletOperation.signOut })
    );
  }

  async listWallets(): Promise<Array<WalletAccount>> {
    return this.sessions.run(WalletOperation.listWallets, async () => {
      const at = await this.requireSelectionOrSession(WalletOperation.listWallets);
      return this.listAllWallets(at);
    });
  }

  async useWallet(params: { walletId: string }): Promise<WalletActivationResult> {
    return this.switchWallet(WalletOperation.useWallet, (at) =>
      this.requestUseWallet(at, params.walletId)
    );
  }

  async claimWallet(params: { walletId: string }): Promise<WalletActivationResult> {
    return this.switchWallet(WalletOperation.claimWallet, (at) =>
      this.requestClaimWallet(at, params.walletId)
    );
  }

  async createWallet(
    params: { walletType?: WalletType; reference?: string } = {}
  ): Promise<WalletActivationResult> {
    return this.switchWallet(WalletOperation.createWallet, (at) =>
      this.requestCreateWallet(at, params.walletType ?? WalletType.Ethereum, params.reference)
    );
  }

  async importWallet(params: ImportWalletParams): Promise<WalletActivationResult> {
    const operation = WalletOperation.importWallet;
    return this.importInto(operation, params.type, async (at) => {
      const privateKey = walletImportPlaintext(params);
      const recipientKey = await this.requestRecipientKey(
        at,
        WalletImportCipherSuiteValues.MlKem768X25519Sha256Aes256Gcm,
        operation
      );
      let encryptedKey: Awaited<ReturnType<typeof sealWalletImportPrivateKey>>;
      try {
        encryptedKey = await sealWalletImportPrivateKey(recipientKey.publicKey, privateKey);
      } finally {
        privateKey.fill(0);
      }
      return this.requestImportWallet(at, {
        walletType: params.type,
        reference: params.reference,
        keyMaterial: {
          keyId: recipientKey.keyId,
          cipherSuite: recipientKey.cipherSuite,
          ...encryptedKey
        }
      });
    });
  }

  async getWalletImportRecipientKey(params: {
    cipherSuite: WalletImportCipherSuite;
  }): Promise<WalletImportRecipientKey> {
    const operation = WalletOperation.getWalletImportRecipientKey;
    return this.sessions.run(operation, async () => {
      const at = await this.requireSelectionOrSession(operation);
      return this.requestRecipientKey(at, params.cipherSuite, operation);
    });
  }

  async importEncryptedWallet(
    params: ImportEncryptedWalletParams
  ): Promise<WalletActivationResult> {
    return this.importInto(WalletOperation.importEncryptedWallet, params.walletType, async (at) => {
      validateWalletImportReference(params.reference);
      return this.requestImportWallet(at, params);
    });
  }

  async getIdToken(params: GetIdTokenParams = {}): Promise<string> {
    return this.sessions.run(WalletOperation.getIdToken, async () => {
      const walletId = this.activeWallet?.id;
      const fields = {
        ttlSeconds: params.ttlSeconds,
        customClaims: jsonCopy(params.customClaims)
      };
      const at = await this.sessions.require(WalletOperation.getIdToken);
      const request: GetIDTokenRequest = {
        ...fields,
        walletId: this.requireCall(at, walletId, WalletOperation.getIdToken)
      };
      const response = await this.api.waas(at).getIDToken(request);
      return response.idToken;
    });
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
    if (this.session?.auth.type === 'guest') {
      throw new OMSWalletValidationError({
        operation: WalletOperation.signMessage,
        message: 'A guest session cannot sign OMS Wallet extension messages'
      });
    }
    return this.signEthereumMessage(params);
  }

  private async signEthereumMessage(params: SignMessageParams): Promise<string> {
    return this.sessions.run(WalletOperation.signMessage, async () => {
      // Read before any await: the call acts for the wallet active when it was made, with the
      // arguments it was made with.
      const walletId = this.activeWallet?.id;
      const network = requireNetworkId(params.network).toString();
      const message = params.message;
      const at = await this.requireWalletType(
        WalletType.Ethereum,
        'Ethereum',
        WalletOperation.signMessage
      );
      const request: SignMessageRequest = {
        network,
        walletId: this.requireCall(at, walletId, WalletOperation.signMessage),
        message
      };
      const response = await this.api.waas(at).signMessage(request);
      return response.signature;
    });
  }

  async signSolanaMessage(params: SignSolanaMessageParams): Promise<string> {
    return this.sessions.run(WalletOperation.signSolanaMessage, async () => {
      // Read before any await: the call acts for the wallet active when it was made, with the
      // arguments it was made with.
      const walletId = this.activeWallet?.id;
      const message = params.message;
      const at = await this.requireWalletType(
        WalletType.Solana,
        'Solana',
        WalletOperation.signSolanaMessage
      );
      const request: SignMessageRequest = {
        network: '',
        walletId: this.requireCall(at, walletId, WalletOperation.signSolanaMessage),
        message
      };
      const response = await this.api.waas(at).signMessage(request);
      return response.signature;
    });
  }

  async signTypedData(params: SignTypedDataParams): Promise<string> {
    return this.sessions.run(WalletOperation.signTypedData, async () => {
      // Read before any await: the call acts for the wallet active when it was made, with the
      // arguments it was made with.
      const walletId = this.activeWallet?.id;
      const network = requireNetworkId(params.network).toString();
      const typedData = typedDataJson(params.typedData);
      const at = await this.requireWalletType(
        WalletType.Ethereum,
        'Ethereum',
        WalletOperation.signTypedData
      );
      const request: SignTypedDataRequest = {
        network,
        walletId: this.requireCall(at, walletId, WalletOperation.signTypedData),
        typedData
      };
      const response = await this.api.waas(at).signTypedData(request);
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
    return this.sessions.run(WalletOperation.signTronMessage, async () => {
      // Read before any await: the call acts for the wallet active when it was made, with the
      // arguments it was made with.
      const walletId = this.activeWallet?.id;
      const message = params.message;
      const at = await this.requireWalletType(
        WalletType.Tron,
        'Tron',
        WalletOperation.signTronMessage
      );
      const request: SignMessageRequest = {
        network: '',
        walletId: this.requireCall(at, walletId, WalletOperation.signTronMessage),
        message
      };
      const response = await this.api.waas(at).signMessage(request);
      return response.signature;
    });
  }

  async signTronTypedData(params: SignTronTypedDataParams): Promise<string> {
    return this.sessions.run(WalletOperation.signTronTypedData, async () => {
      // Read before any await: the call acts for the wallet active when it was made, with the
      // arguments it was made with.
      const walletId = this.activeWallet?.id;
      const typedData = typedDataJson(params.typedData);
      const at = await this.requireWalletType(
        WalletType.Tron,
        'Tron',
        WalletOperation.signTronTypedData
      );
      const request: SignTypedDataRequest = {
        network: '',
        walletId: this.requireCall(at, walletId, WalletOperation.signTronTypedData),
        typedData
      };
      const response = await this.api.waas(at).signTypedData(request);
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
    return this.sessions.run(WalletOperation.sendTransaction, async () => {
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
      const at = await this.requireWalletType(
        WalletType.Ethereum,
        'Ethereum',
        WalletOperation.sendTransaction
      );

      const request: PrepareEthereumTransactionRequest = {
        ...fields,
        walletId: this.requireCall(at, call.wallet.id, WalletOperation.sendTransaction)
      };

      const prepared = await this.api.waas(at).prepareEthereumTransaction(request);
      return this.executePreparedTransaction({
        ...call,
        at,
        operation: WalletOperation.sendTransaction,
        prepared,
        network,
        onPrepared
      });
    });
  }

  async sendSolanaTransfer(params: SendSolanaTransferParams): Promise<SendTransactionResponse> {
    return this.sessions.run(WalletOperation.sendSolanaTransfer, async () => {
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
      const at = await this.requireWalletType(WalletType.Solana, 'Solana', operation);

      const request: PrepareSolanaTransferRequest = {
        ...fields,
        walletId: this.requireCall(at, call.wallet.id, operation)
      };

      const prepared = await this.api.waas(at).prepareSolanaTransfer(request);
      return this.executePreparedTransaction({
        ...call,
        at,
        operation,
        prepared,
        network
      });
    });
  }

  async sendTronTransaction(params: SendTronTransactionParams): Promise<SendTransactionResponse> {
    return this.sessions.run(WalletOperation.sendTronTransaction, async () => {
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
      const at = await this.requireWalletType(WalletType.Tron, 'Tron', operation);

      const request: PrepareTronTransactionRequest = {
        ...fields,
        walletId: this.requireCall(at, call.wallet.id, operation)
      };

      const prepared = await this.api.waas(at).prepareTronTransaction(request);
      requireTronMaxBurnFits(prepared, maxBurn);
      return this.executePreparedTransaction({
        ...call,
        at,
        operation,
        prepared,
        network
      });
    });
  }

  async callTronContract(params: CallTronContractParams): Promise<SendTransactionResponse> {
    return this.sessions.run(WalletOperation.callTronContract, async () => {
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
      const at = await this.requireWalletType(WalletType.Tron, 'Tron', operation);
      requireContractMethodName(fields.method);

      const request: PrepareTronContractCallRequest = {
        ...fields,
        walletId: this.requireCall(at, call.wallet.id, operation)
      };

      const prepared = await this.api.waas(at).prepareTronContractCall(request);
      requireTronMaxBurnFits(prepared, maxBurn);
      return this.executePreparedTransaction({
        ...call,
        at,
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
    return this.sessions.run(WalletOperation.callContract, async () => {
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
      const at = await this.requireWalletType(WalletType.Ethereum, 'Ethereum', operation);
      requireContractMethodName(fields.method);

      const request: PrepareEthereumContractCallRequest = {
        ...fields,
        walletId: this.requireCall(at, call.wallet.id, operation)
      };

      const prepared = await this.api.waas(at).prepareEthereumContractCall(request);
      return this.executePreparedTransaction({
        ...call,
        at,
        operation,
        prepared,
        network
      });
    });
  }

  async getTransactionStatus(params: { txnId: string }): Promise<TransactionStatusResponse> {
    return this.sessions.run(WalletOperation.getTransactionStatus, async (at) =>
      fromGeneratedTransactionStatusResponse(
        await this.api
          .waas(at)
          .transactionStatus({ txnId: params.txnId } as TransactionStatusRequest)
      )
    );
  }

  async inspectRemoteCredential(params: {
    credentialId: string;
  }): Promise<RemoteCredentialMetadata> {
    return this.sessions.run(WalletOperation.inspectRemoteCredential, async () => {
      const response = await this.api.public.inspectCredential({
        scope: this.projectId,
        credentialId: params.credentialId
      });
      return fromGeneratedRemoteCredentialMetadata(response.metadata);
    });
  }

  async authorizeRemoteAccess(
    params: AuthorizeRemoteAccessParams
  ): Promise<AuthorizedRemoteAccess> {
    return this.sessions.run(WalletOperation.authorizeRemoteAccess, async () => {
      const callWalletId = this.activeWallet?.id;
      const fields = {
        credentialId: params.credentialId,
        grants: { entries: jsonCopy(params.grants.map(toGeneratedSmartSessionGrant)) },
        expiry: params.expiresAt,
        chainId: requireNetworkId(params.network).toString(),
        sessionId: params.sessionId
      };
      const at = await this.requireWalletType(
        WalletType.Ethereum,
        'Ethereum',
        WalletOperation.authorizeRemoteAccess
      );
      const walletId = this.requireCall(at, callWalletId, WalletOperation.authorizeRemoteAccess);
      const request: AuthorizeRemoteAccessRequest = { ...fields, walletId };
      const response = await this.api.waas(at).authorizeRemoteAccess(request);
      await this.requireSameWallet(at, walletId, WalletOperation.authorizeRemoteAccess);
      return {
        walletId,
        sessionId: response.sessionId,
        expiresAt: response.expiry
      };
    });
  }

  async listAccess(params: ListAccessParams = {}): Promise<AccessGrant[]> {
    return this.sessions.run(WalletOperation.listAccess, async () => {
      const grants: AccessGrant[] = [];
      for await (const page of this.listAccessPagesUnchecked(params, WalletOperation.listAccess)) {
        grants.push(...page.grants);
      }
      return grants;
    });
  }

  async listAccessPage(params: ListAccessPageParams = {}): Promise<AccessGrantPage> {
    return this.sessions.run(WalletOperation.listAccessPage, async () => {
      const at = await this.sessions.require(WalletOperation.listAccessPage);
      return this.requestListAccessPage(
        at,
        at.wallet!.id,
        params,
        params.cursor || undefined,
        WalletOperation.listAccessPage
      );
    });
  }

  async *listAccessPages(params: ListAccessParams = {}): AsyncIterable<AccessGrantPage> {
    const at = this.sessions.current;
    try {
      yield* this.listAccessPagesUnchecked(params, WalletOperation.listAccessPages);
    } catch (error) {
      throw await this.sessions.operationError(error, WalletOperation.listAccessPages, at);
    }
  }

  async getRemoteAccessSession(params: { sessionId: string }): Promise<RemoteAccessSession> {
    return this.sessions.run(WalletOperation.getRemoteAccessSession, async () => {
      const at = await this.sessions.require(WalletOperation.getRemoteAccessSession);
      if (!params.sessionId.trim()) throw new Error('sessionId is required');
      const walletId = at.wallet!.id;
      const response = await this.api.waas(at).getSession({ sessionId: params.sessionId });
      await this.requireSameWallet(at, walletId, WalletOperation.getRemoteAccessSession);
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
    return this.sessions.run(WalletOperation.getRemoteAccessSessionUsage, async () => {
      const at = await this.sessions.require(WalletOperation.getRemoteAccessSessionUsage);
      if (!params.sessionId.trim()) throw new Error('sessionId is required');
      const walletId = at.wallet!.id;
      const response = await this.api.waas(at).getSessionUsage({
        sessionId: params.sessionId,
        network: requireNetworkId(params.network).toString()
      });
      await this.requireSameWallet(at, walletId, WalletOperation.getRemoteAccessSessionUsage);
      return fromGeneratedSmartSessionGrantUsages(response.entries);
    });
  }

  async revokeAccess(params: RevokeAccessParams): Promise<void> {
    return this.sessions.run(WalletOperation.revokeAccess, async () => {
      const walletId = this.activeWallet?.id;
      const { credentialId, sessionId } = params;
      const at = await this.sessions.require(WalletOperation.revokeAccess);
      // A guest wallet's only direct binding is the guest key's own; revoking it loses the wallet.
      if (at.signIn.auth.type === 'guest' && sessionId === undefined) {
        throw new OMSWalletValidationError({
          operation: WalletOperation.revokeAccess,
          message:
            'A guest cannot revoke its own access: the guest wallet would be lost. Use signOut to keep it or deleteGuestAccount to discard it.'
        });
      }
      const request: RevokeAccessRequest = {
        targetCredentialId: credentialId,
        walletId: this.requireCall(at, walletId, WalletOperation.revokeAccess),
        sessionId
      };

      await this.api.waas(at).revokeAccess(request);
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
   * Signs in with the guest key. The key signs in again whenever the credential ends, so a guest
   * always gets the default lifetime.
   */
  private async authenticateGuest(
    at: State,
    operation: WalletOperation
  ): Promise<{
    response: CompleteAuthResponse;
    sent: CompleteAuthSent;
  }> {
    const lifetimeSeconds = DEFAULT_SESSION_LIFETIME_SECONDS;
    const commitment = await this.api.auth(at).commitVerifier({
      identityType: IdentityType.Device,
      authMode: GeneratedAuthMode.Device,
      metadata: {}
    });
    this.sessions.requireCurrent(at, operation);
    const sentAt = Date.now();
    const response = await this.api.auth(at).completeAuth({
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
    at: Session,
    operation: WalletOperation,
    bindOwnedWallets: boolean
  ): Promise<string[]> {
    const activeWalletId = at.wallet!.id;
    const { response, sent } = await this.authenticateGuest(at, operation);
    this.sessions.requireCurrent(at, operation);
    const bound: string[] = [];
    if (bindOwnedWallets) {
      const owned = await this.listAllWalletsFromAuthResponse(at, response);
      this.sessions.requireCurrent(at, operation);
      for (const walletId of new Set(owned.map((wallet) => wallet.id))) {
        if (walletId === activeWalletId) continue;
        try {
          await this.requestUseWallet(at, walletId);
          bound.push(walletId);
        } catch (error) {
          // Linked to another account since. Any other failure fails the link: a wallet left out
          // of it would stay with the guest key alone, which goes when the upgraded session ends.
          if (!isWalletNotFoundError(error)) throw error;
        }
      }
    }
    const signIn = await this.signInOf(at.slot, response, sent, {
      type: 'guest',
      email: undefined
    });
    let walletId: string;
    let wallet: WalletAccount;
    do {
      // The app may switch wallets meanwhile: the one active at the end is bound and kept.
      walletId = at.wallet!.id;
      wallet = await this.requestUseWallet(at, walletId).catch((error: unknown) => {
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
  private renewGuest(at: Session): Promise<boolean> {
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
      const signInAgain = () =>
        withWebLock(this.guestLockName, undefined, async () => {
          if (this.sessions.current !== at) return false;
          // An upgrade that finished first leaves a fresh account session.
          if (at.signIn.auth.type !== 'guest') return true;
          // A key that is gone would sign in as a new guest, who cannot reach this wallet.
          if (!(await this.sessions.holdsKey(at))) return false;
          // Signed out in another tab: follow that instead of signing in again.
          if (!this.sessionStore.read()) {
            await this.sessions.reconcileOnce();
            return false;
          }
          if (this.adoptRenewedGuestSession(at)) return true;
          await this.refreshGuestSession(at, WalletOperation.signInAsGuest, false);
          return true;
        });
      const attempt = this.withGuestKey(signInAgain).catch(() => false);
      at.renewal = attempt;
      void attempt.finally(() => {
        if (at.renewal === attempt) at.renewal = undefined;
      });
    }
    return at.renewal;
  }

  /** Takes the later expiry of a guest sign-in another tab stored for this key. */
  private adoptRenewedGuestSession(at: Session): boolean {
    const stored = this.sessionStore.load()?.record;
    if (
      !stored ||
      this.sessions.current !== at ||
      stored.auth.type !== 'guest' ||
      stored.signerSlot !== 'guest' ||
      stored.wallet.id !== at.wallet?.id ||
      !sameCredential(stored.signerCredentialId, at.signIn.signerCredentialId) ||
      !(Date.parse(stored.expiresAt) > Math.max(Date.now(), Date.parse(at.signIn.expiresAt)))
    ) {
      return false;
    }
    at.readAt = Date.now();
    this.sessions.follow(at, stored);
    return true;
  }

  /**
   * The wallets a link adds the account to: `walletId`, the wallet the link was called for, or for a
   * guest every guest wallet, after signing in again so the link passes the step-up check.
   */
  private async linkWalletIds(
    at: Session,
    walletId: string | undefined,
    operation: WalletOperation
  ): Promise<string[]> {
    const callWalletId = this.requireCall(at, walletId, operation);
    if (at.signIn.auth.type !== 'guest') return [callWalletId];
    return this.withGuestKey(async () => {
      this.sessions.requireCurrent(at, operation);
      if (at.upgrade) await this.settleGuestUpgrade(at, operation);
      if (at.signIn.auth.type !== 'guest') return [this.requireCall(at, walletId, operation)];
      return this.refreshGuestSession(at, operation, true);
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
    at: Session,
    walletIds: string[],
    request: Omit<LinkAndSwitchAccountRequest, 'walletIds' | 'lifetime'>,
    authOf: (response: LinkedSignIn) => OMSWalletSessionAuth,
    operation: WalletOperation
  ): Promise<void> {
    if (at.signIn.auth.type === 'guest') {
      const upgraded = await this.withGuestKey(async () => {
        this.sessions.requireCurrent(at, operation);
        const unsettled = at.upgrade;
        if (unsettled && (await this.settleGuestUpgrade(at, operation))) {
          return unsettled.verifier === request.verifier;
        }
        if (at.signIn.auth.type !== 'guest') return false;
        await this.upgradeGuest(at, walletIds, request, authOf, operation);
        return true;
      });
      if (upgraded) return;
    }
    await this.api.auth(at).linkAccount({ ...request, walletIds });
  }

  /** Moves the guest's wallets, session and key to the verified account. */
  private async upgradeGuest(
    at: Session,
    walletIds: string[],
    request: Omit<LinkAndSwitchAccountRequest, 'walletIds' | 'lifetime'>,
    authOf: (response: LinkedSignIn) => OMSWalletSessionAuth,
    operation: WalletOperation
  ): Promise<void> {
    const lifetimeSeconds = DEFAULT_SESSION_LIFETIME_SECONDS;
    const linkAndSwitch = async (ids: string[]): Promise<void> => {
      const sent = { sentAt: Date.now(), lifetimeSeconds };
      const signal = new AbortController().signal;
      at.upgrade = {
        identityType: request.identityType,
        verifier: request.verifier,
        sent,
        authOf
      };
      let response: CompleteAuthResponse;
      try {
        response = await this.api
          .auth(at)
          .linkAndSwitchAccount(
            { ...request, walletIds: ids, lifetime: lifetimeSeconds },
            undefined,
            signal
          );
      } catch (error) {
        const sdkError = toOMSWalletError(error, operation);
        if (this.sessions.current !== at) throw error;
        if (!wasRequestSent(signal) || !isUpgradeOutcomeUnknown(sdkError)) {
          at.upgrade = undefined;
          throw error;
        }
        // An answer that failed attestation fails the call; the next attempt asks WaaS again.
        if (sdkError.code === 'OMS_ATTESTATION_VERIFICATION_FAILED') throw error;
        if (await this.settleGuestUpgrade(at, operation).catch(() => false)) return;
        throw error;
      }
      this.sessions.requireCurrent(at, operation);
      await this.finishGuestUpgrade(at, response, sent, authOf(response), operation, false);
    };
    try {
      await linkAndSwitch(walletIds);
    } catch (error) {
      // A guest sign-in after the upgrade would take the key back from the account.
      if (this.sessions.current !== at || at.signIn.auth.type !== 'guest') throw error;
      // A guest sign-in since the link started leaves the other wallets unbound (`Unauthorized`).
      const needsSignIn =
        isUnauthorizedError(error) ||
        toOMSWalletError(error, operation).code === 'OMS_STEP_UP_REQUIRED';
      if (!needsSignIn) throw error;
      await linkAndSwitch(await this.refreshGuestSession(at, operation, true));
    }
  }

  /**
   * Asks WaaS whose key signs this session, after an upgrade whose answer was lost, and finishes the
   * upgrade if it is the account's. Resolves whether it is. The requests are attested like the
   * upgrade itself: believing a false answer would end with the guest key deleted.
   */
  private async settleGuestUpgrade(at: Session, operation: WalletOperation): Promise<boolean> {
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
    await this.finishGuestUpgrade(
      at,
      signIn,
      unsettled.sent,
      unsettled.authOf(signIn),
      operation,
      at.wallet!.id === walletId
    );
    return true;
  }

  /** Makes the session the account's. WaaS has switched the key, so nothing here undoes that. */
  private async finishGuestUpgrade(
    at: Session,
    response: Pick<CompleteAuthResponse, 'credential'>,
    sent: CompleteAuthSent,
    auth: OMSWalletSessionAuth,
    operation: WalletOperation,
    walletBound: boolean
  ): Promise<void> {
    const signIn = await this.signInOf(at.slot, response, sent, auth);
    this.sessions.requireCurrent(at, operation);
    // Stored before the wallet is bound, so a page closed now does not restore a guest.
    this.sessions.update(at, { signIn, wallet: at.wallet!, sentAt: sent.sentAt }, operation, null);
    at.upgrade = undefined;
    try {
      this.sessionStore.deleteGuest();
    } catch {
      // The upgrade stands; a stale guest record only points at wallets the key no longer reaches.
    }
    try {
      // The switch leaves the session's wallet bindings dormant.
      if (!walletBound) await this.bindWalletAfterUpgrade(at, operation);
    } finally {
      if (this.sessions.current === at) this.sessions.events.publish({ reason: 'signedIn' });
    }
  }

  private async bindWalletAfterUpgrade(at: Session, operation: WalletOperation): Promise<void> {
    for (let attempt = 0; ; attempt += 1) {
      try {
        await this.requestUseWallet(at, at.wallet!.id);
        return;
      } catch (error) {
        const sdkError = toOMSWalletError(error, operation);
        const waitMs = UPGRADE_BIND_BACKOFF_MS[attempt];
        if (!sdkError.retryable || waitMs === undefined) throw error;
        await this.delay(waitMs);
        this.sessions.requireCurrent(at, operation);
      }
    }
  }

  /**
   * Requests a new wallet of the requested type from WaaS for the authenticated user. Does not
   * activate or persist it.
   */
  private async requestCreateWallet(
    at: State,
    type: WalletType,
    reference?: string
  ): Promise<WalletAccount> {
    const params: CreateWalletRequest = {
      networkFamily: toGeneratedNetworkFamily(type),
      reference
    };
    const response = await this.api
      .waas(at)
      .createWallet(params)
      .catch((error: unknown) => {
        throw walletOutcomeUnconfirmed(error, 'created');
      });
    return fromGeneratedWallet(response.wallet);
  }

  /** Asks for a recipient key; the caller has checked the session, which is checked again after. */
  private async requestRecipientKey(
    at: Session,
    cipherSuite: WalletImportCipherSuite,
    operation: WalletOperation
  ): Promise<WalletImportRecipientKey> {
    const response = await this.api.walletImport(at).getRecipientKey({
      purpose: GeneratedTransportPurpose.WalletImport,
      suite: toGeneratedWalletImportCipherSuite(cipherSuite)
    });
    await this.requireSelectionOrSession(operation);
    if (!response.keyId.trim() || !response.publicKey.trim()) {
      throw new Error('Wallet import recipient-key response is incomplete');
    }
    return {
      keyId: response.keyId,
      cipherSuite,
      publicKey: requireBase64(response.publicKey, 'recipient publicKey')
    };
  }

  private async requestImportWallet(
    at: State,
    params: ImportEncryptedWalletParams
  ): Promise<WalletAccount> {
    const client = this.api.walletImport(at);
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

  /**
   * Requests an existing wallet by its server-side ID from WaaS. Does not activate or persist it.
   */
  private async requestUseWallet(at: State, walletId: string): Promise<WalletAccount> {
    const params: UseWalletRequest = { walletId };
    const response = await this.api.waas(at).useWallet(params);
    return fromGeneratedWallet(response.wallet);
  }

  /**
   * Claims a preallocated wallet for the authenticated user. WaaS grants the session credential
   * access to it. Does not activate or persist it.
   */
  private async requestClaimWallet(at: State, walletId: string): Promise<WalletAccount> {
    const params: ClaimWalletRequest = { walletId };
    const response = await this.api
      .waas(at)
      .claimWallet(params)
      .catch((error: unknown) => {
        throw walletOutcomeUnconfirmed(error, 'claimed');
      });
    return fromGeneratedWallet(response.wallet);
  }

  /** Makes `wallet` the session's active wallet; its sign-in, expiry and last read stay. */
  private activate(
    at: Session,
    wallet: WalletAccount,
    operation: WalletOperation
  ): WalletActivationResult {
    this.sessions.update(at, { wallet }, operation);
    return { wallet: { ...wallet } };
  }

  /** Switches the active session to the wallet `request` returns. */
  private switchWallet(
    operation: WalletOperation,
    request: (at: Session) => Promise<WalletAccount>
  ): Promise<WalletActivationResult> {
    return this.sessions.run(operation, async () => {
      const at = await this.sessions.require(operation);
      const walletId = at.wallet!.id;
      const wallet = await request(at);
      await this.requireSameWallet(at, walletId, operation);
      return this.activate(at, wallet, operation);
    });
  }

  /** Activates an imported wallet, in the active session or as the choice of a pending selection. */
  private importInto(
    operation: WalletOperation,
    walletType: WalletType,
    request: (at: Session) => Promise<WalletAccount>
  ): Promise<WalletActivationResult> {
    return this.sessions.run(operation, async (at) => {
      if (!(at instanceof Session) || at.holding.kind !== 'offer') {
        const session = await this.sessions.require(operation);
        const walletId = session.wallet!.id;
        const wallet = await request(session);
        await this.requireSameWallet(session, walletId, operation);
        return this.activate(session, wallet, operation);
      }
      const offer = at.holding;
      if (offer.walletType !== walletType) {
        throw new Error(`Pending wallet selection requires a ${offer.walletType} wallet`);
      }
      return this.runOfferAction(at, offer, operation, async () => {
        const wallet = await request(at);
        await this.requireOffer(at, operation);
        return this.activate(at, wallet, operation);
      });
    });
  }

  /** What a sign-in with `response` makes the session. */
  private async signInOf(
    slot: KeySlot,
    response: Pick<CompleteAuthResponse, 'credential'>,
    sent: CompleteAuthSent,
    auth: OMSWalletSessionAuth
  ): Promise<SignIn> {
    const signer = this.sessions.signer(slot);
    const { expiresAt } = response.credential;
    const expiryCeiling = lifetimeCap(expiresAt, sent);
    return {
      expiresAt,
      auth,
      signerCredentialId: await signer.credentialId(),
      signerKeyType: signer.signingAlgorithm,
      ...(expiryCeiling ? { expiryCeiling } : {}),
      ...(slot === 'guest' ? { signerSlot: 'guest' as const } : {})
    };
  }

  private async completeWalletAuth(
    at: State,
    response: CompleteAuthResponse,
    sent: CompleteAuthSent,
    walletType: WalletType,
    walletSelection: WalletSelectionBehavior,
    auth: OMSWalletSessionAuth,
    operation: WalletOperation,
    requireCurrentAuth: () => void
  ): Promise<CompleteWalletAuthResult | PendingWalletSelection> {
    const signIn = await this.signInOf(at.slot, response, sent, auth);
    const wallets = await this.listAllWalletsFromAuthResponse(at, response);
    // CompleteAuth is the only place WaaS reports preallocated wallets; ListWallets omits them.
    const claimableWallets = (response.claimable ?? []).map(fromGeneratedWallet);
    const credential = fromGeneratedAccessGrant(response.credential);
    const candidateWallets = wallets.filter((wallet) => wallet.type === walletType);
    requireCurrentAuth();

    if (walletSelection === 'manual') {
      const offer: Offer = { kind: 'offer', walletType, busy: false };
      const session = this.sessions.install(at, signIn, offer, sent.sentAt, operation);
      return this.pendingSelection(session, offer, {
        wallets: candidateWallets,
        claimableWallets: claimableWallets.filter((wallet) => wallet.type === walletType),
        credential
      });
    }

    // An owned wallet wins; otherwise claim a preallocated wallet before creating a new one.
    const wallet = candidateWallets[0];
    const claimable = wallet
      ? undefined
      : claimableWallets.find((claimableWallet) => claimableWallet.type === walletType);
    const selectedWallet = wallet
      ? await this.requestUseWallet(at, wallet.id)
      : claimable
        ? await this.requestClaimWallet(at, claimable.id)
        : await this.requestCreateWallet(at, walletType);
    requireCurrentAuth();
    this.sessions.install(
      at,
      signIn,
      { kind: 'wallet', wallet: selectedWallet },
      sent.sentAt,
      operation
    );
    const activated = { ...selectedWallet };
    const resultWallets = wallet ? wallets : [...wallets, activated];

    return {
      wallet: activated,
      wallets: resultWallets,
      claimableWallets: claimable
        ? claimableWallets.filter((claimableWallet) => claimableWallet.id !== claimable.id)
        : claimableWallets,
      credential
    };
  }

  private async completeEmailAuthAttempt(
    at: Idle,
    attempt: EmailAttempt,
    params: EmailAuthCompletionParams
  ): Promise<CompleteEmailAuthResult | PendingWalletSelection> {
    const requireAttempt = () => {
      if (this.sessions.current !== at || at.emailCode !== attempt) {
        throw new OMSWalletSessionError({
          operation: WalletOperation.completeEmailAuth,
          message: 'Email auth attempt is no longer active'
        });
      }
    };
    requireAttempt();
    const answer = await hashEmailAuthAnswer(attempt.challenge, params.code);
    requireAttempt();

    const request: CompleteAuthRequest = {
      identityType: IdentityType.Email,
      authMode: GeneratedAuthMode.OTP,
      verifier: attempt.verifier,
      answer,
      lifetime: attempt.sessionLifetimeSeconds
    };
    const sentAt = Date.now();
    const response = await this.api.auth(at).completeAuth(request);
    requireAttempt();
    return this.completeWalletAuth(
      at,
      response,
      { sentAt, lifetimeSeconds: attempt.sessionLifetimeSeconds },
      params.walletType,
      params.walletSelection,
      this.emailSessionAuthFromResponse(response, attempt.email),
      WalletOperation.completeEmailAuth,
      requireAttempt
    );
  }

  private async *listAccessPagesUnchecked(
    params: ListAccessParams,
    operation: WalletOperation
  ): AsyncIterable<AccessGrantPage> {
    const at = await this.sessions.require(operation);
    const walletId = at.wallet!.id;

    let cursor: string | undefined;
    do {
      const page = await this.requestListAccessPage(at, walletId, params, cursor, operation);
      cursor = page.page?.cursor;
      yield page;
    } while (cursor);
  }

  private async requestListAccessPage(
    at: Session,
    walletId: string,
    params: ListAccessParams,
    cursor: string | undefined,
    operation: WalletOperation
  ): Promise<AccessGrantPage> {
    await this.requireSameWallet(at, walletId, operation);
    const request: ListAccessRequest = {
      walletId,
      page: this.buildListAccessPage(params.pageSize, cursor),
      type: this.toGeneratedCredentialType(params.type)
    };
    const response = await this.api.waas(at).listAccess(request);
    await this.requireSameWallet(at, walletId, operation);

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

  private async listAllWallets(at: State, startCursor?: string): Promise<Array<WalletAccount>> {
    const wallets: Array<WalletAccount> = [];
    let cursor = startCursor;
    do {
      const request: ListWalletsRequest = cursor ? { page: { cursor } } : {};
      const response = await this.api.waas(at).listWallets(request);
      wallets.push(...response.wallets.map(fromGeneratedWallet));
      cursor = response.page?.cursor || undefined;
    } while (cursor);
    return wallets;
  }

  private async listAllWalletsFromAuthResponse(
    at: State,
    response: CompleteAuthResponse
  ): Promise<Array<WalletAccount>> {
    const wallets = response.wallets.map(fromGeneratedWallet);
    const cursor = response.page?.cursor || undefined;
    return cursor ? wallets.concat(await this.listAllWallets(at, cursor)) : wallets;
  }

  private toGeneratedCredentialType(type: ListAccessParams['type']): CredentialType | undefined {
    if (type === undefined) {
      return undefined;
    }
    return type === 'direct' ? CredentialType.Direct : CredentialType.Remote;
  }

  /** `walletId`, the wallet the call was made for, if its session and that wallet are still active. */
  private requireCall(
    at: Session,
    walletId: string | undefined,
    operation: WalletOperation
  ): string {
    const wallet = at.wallet;
    if (this.sessions.current !== at || !wallet || wallet.id !== walletId) {
      throw new OMSWalletSessionError({ operation, message: 'Active wallet session changed' });
    }
    return wallet.id;
  }

  /** `requireCall` after a request: the session is checked for expiry and its key first. */
  private async requireSameWallet(
    at: Session,
    walletId: string,
    operation: WalletOperation
  ): Promise<void> {
    await this.sessions.require(operation);
    this.requireCall(at, walletId, operation);
  }

  private async requireSelectionOrSession(operation: WalletOperation): Promise<Session> {
    const at = this.sessions.current;
    if (at instanceof Session && at.holding.kind === 'offer') {
      await this.requireOffer(at, operation);
      return at;
    }
    return this.sessions.require(operation);
  }

  private pendingSelection(
    session: Session,
    offer: Offer,
    options: {
      wallets: Array<WalletAccount>;
      claimableWallets: Array<WalletAccount>;
      credential: WalletCredential;
    }
  ): PendingWalletSelection {
    const choose = async (operation: WalletOperation, request: () => Promise<WalletAccount>) => {
      const wallet = await request();
      await this.requireOffer(session, operation);
      return this.activate(session, wallet, operation);
    };
    return new PendingWalletSelectionImpl(
      offer.walletType,
      options.wallets.map((wallet) => ({ ...wallet })),
      options.claimableWallets.map((wallet) => ({ ...wallet })),
      { ...options.credential },
      (walletId) =>
        choose(WalletOperation.pendingWalletSelectionSelectWallet, () =>
          this.requestUseWallet(session, walletId)
        ),
      (reference) =>
        choose(WalletOperation.pendingWalletSelectionCreateAndSelectWallet, () =>
          this.requestCreateWallet(session, offer.walletType, reference)
        ),
      (walletId) =>
        choose(WalletOperation.pendingWalletSelectionClaimAndSelectWallet, () =>
          this.requestClaimWallet(session, walletId)
        ),
      (operation, action) => this.runOfferAction(session, offer, operation, action)
    );
  }

  /** Runs one action of a pending selection; a second one is refused while it runs. */
  private async runOfferAction<T>(
    at: Session,
    offer: Offer,
    operation: WalletOperation,
    action: () => Promise<T>
  ): Promise<T> {
    if (offer.busy) {
      throw new OMSWalletSelectionError({
        code: 'OMS_WALLET_SELECTION_IN_FLIGHT',
        operation,
        message: 'Pending wallet selection already has an action in flight'
      });
    }
    offer.busy = true;
    try {
      await this.requireOffer(at, operation);
      return await action().catch((error: unknown) => {
        throw this.sessions.walletError(error, operation, at);
      });
    } finally {
      offer.busy = false;
    }
  }

  /** Stops an action of a pending selection that is stale, expired, or lost its key. */
  private async requireOffer(at: Session, operation: WalletOperation): Promise<void> {
    const stale = () =>
      new OMSWalletSelectionError({
        code: 'OMS_WALLET_SELECTION_STALE',
        operation,
        message: 'Pending wallet selection is no longer active'
      });
    const isOpen = () => this.sessions.current === at && at.holding.kind === 'offer';
    if (!isOpen()) throw stale();
    if (isExpired(at.signIn)) {
      await this.sessions.expire(at);
      throw new OMSWalletSessionError({
        code: 'OMS_SESSION_EXPIRED',
        operation,
        message: 'Wallet session expired'
      });
    }

    const state = await keyState(this.sessions.signer(at.slot), at.signIn);
    if (state === 'absent') {
      this.sessions.dropOffer(at);
      throw new OMSWalletSessionError({ operation, message: 'No active credential' });
    }
    if (state === 'other' || !isOpen()) throw stale();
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
    const state = await keyState(this.sessions.signer(this.sessions.current.slot), pending);
    if (state === 'absent') {
      throw new OMSWalletSessionError({
        operation,
        message: 'No active credential'
      });
    }
    if (state === 'other') {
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
      wallet: { id: this.activeWallet?.id ?? '', address: this.activeWallet?.address },
      selectFeeOption,
      waitForStatus,
      statusPolling: params.statusPolling && Object.freeze({ ...params.statusPolling })
    };
  }

  private async executePreparedTransaction(params: {
    /** The session the transaction was prepared in: the only one that sends and looks it up. */
    at: Session;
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
    const feeOption = await selectFeeOption(this.indexerClient, {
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

    const { at } = params;
    this.requireCall(at, params.wallet.id, params.operation);
    const executed = await executeWithResends({
      txnId: params.prepared.txnId,
      operation: WalletOperation.execute,
      send: (signal) => this.api.waas(at).execute(request, undefined, signal),
      delay: (ms) => this.delay(ms),
      // A resend must not run under a session that ended or replaced the one that sent first,
      // nor for a wallet that is no longer the active one.
      mayResend: () => this.sessions.current === at && at.wallet?.id === params.wallet.id,
      firstAttemptError: (error, sdkError) =>
        // WaaS rejected the session credential before running Execute.
        isCredentialEndedError(sdkError) && at.rejected ? error : undefined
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
        params.statusPolling,
        at
      );
    } catch (error) {
      const sdkError = this.sessions.walletError(error, WalletOperation.transactionStatus, at);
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

  private async waitForTransactionStatus(
    txnId: string,
    fallbackStatus: ExecuteResponse['status'],
    options: TransactionStatusPollingOptions = {},
    at: Session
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
        await this.api.waas(at).transactionStatus({ txnId } as TransactionStatusRequest)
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

  /** The session of a call that needs an active wallet of `type`. */
  private async requireWalletType(
    type: WalletType,
    label: string,
    operation: WalletOperation,
    options?: { credential?: boolean }
  ): Promise<Session> {
    const at = await this.sessions.require(operation, options);
    if (this.activeWallet?.type !== type) {
      throw new Error(`An active ${label} wallet is required`);
    }
    return at;
  }

  private verifyMessage(
    operation: WalletOperation,
    walletType: WalletType,
    label: string,
    params: { network?: Network; walletAddress?: string; message: string; signature: string }
  ): Promise<boolean> {
    return this.sessions.run(operation, async () => {
      const request: IsValidMessageSignatureRequest = {
        ...(await this.signatureVerificationSubject(operation, walletType, label, params)),
        message: params.message,
        signature: params.signature
      };
      const response = await this.api.public.isValidMessageSignature(request);
      return response.isValid;
    });
  }

  private verifyTypedData(
    operation: WalletOperation,
    walletType: WalletType,
    label: string,
    params: { network?: Network; walletAddress?: string; typedData: unknown; signature: string }
  ): Promise<boolean> {
    return this.sessions.run(operation, async () => {
      const request: IsValidTypedDataSignatureRequest = {
        ...(await this.signatureVerificationSubject(operation, walletType, label, params)),
        typedData: typedDataJson(params.typedData),
        signature: params.signature
      };
      const response = await this.api.public.isValidTypedDataSignature(request);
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
    await this.requireWalletType(type, label, operation, { credential: false });
    return this.activeWallet!.address;
  }

  private delay(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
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
