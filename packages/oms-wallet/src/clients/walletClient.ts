import type { ContractFunctionName, Abi, Address, EncodeFunctionDataParameters } from 'viem';

import { encodeFunctionData } from 'viem';

import type { CredentialSigner } from '../credentialSigner.js';
import type {
  ListAccessRequest,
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
  PrepareResponse
} from '../generated/waas.gen.js';
import type { Network, SolanaNetwork, TronNetwork } from '../networks.js';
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
  SmartSessionGrantUsage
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
import type { AbiArg, TransactionStatusResponse, WalletImportCipherSuite } from '../types/waas.js';
import type {
  AutomaticWalletSelectionParams,
  CompleteEmailAuthParams,
  CompleteEmailAuthResult,
  CompleteOidcIdTokenAuthResult,
  CompleteOidcRedirectAuthParams,
  CompleteOidcRedirectAuthResult,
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
  WalletImportRecipientKey
} from '../wallet.js';
import type { Session } from '../wallet/state.js';

import { WebCryptoP256CredentialSigner } from '../credentialSigner.js';
import {
  isCredentialEndedError,
  OMSWalletValidationError,
  OMSWalletTransactionError
} from '../errors.js';
import { CredentialType } from '../generated/waas.gen.js';
import { WalletOperation } from '../operations.js';
import { RESERVED_MESSAGE_PREFIX, isReservedMessage } from '../reservedMessages.js';
import { createDefaultStorage } from '../storageManager.js';
import { TransactionMode, TransactionStatus, WalletType } from '../types/waas.js';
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
import {
  requireEvmWalletAddress,
  requireNetworkId,
  requireWeiValue
} from '../utils/requireInput.js';
import {
  fromGeneratedTransactionStatus,
  fromGeneratedTransactionStatusResponse,
  toGeneratedFeeOptionSelection,
  toGeneratedNetworkFamily,
  toGeneratedTransactionMode
} from '../utils/waasTypes.js';
import {
  fromGeneratedAccessGrant,
  fromGeneratedRemoteCredentialMetadata
} from '../utils/walletResponse.js';
import { WaasApi } from '../wallet/api.js';
import { Auth } from '../wallet/auth.js';
import { WalletCalls } from '../wallet/calls.js';
import { selectFeeOption } from '../wallet/fees.js';
import { Guest } from '../wallet/guest.js';
import { OidcRedirects } from '../wallet/redirect.js';
import { RedirectStore, defaultRedirectAuthStorage } from '../wallet/redirectStore.js';
import { Sessions } from '../wallet/sessions.js';
import { SessionStore } from '../wallet/sessionStore.js';
import { Wallets } from '../wallet/wallets.js';
import { IndexerClientImpl } from './indexerClient.js';

interface PolledTransactionStatus {
  response: TransactionStatusResponse;
  resolution: 'resolved' | 'timed-out';
}

export class WalletClientImpl implements WalletClient {
  private readonly api: WaasApi;
  private readonly sessions: Sessions;
  private readonly calls: WalletCalls;
  private readonly wallets: Wallets;
  private readonly guest: Guest;
  private readonly auth: Auth;
  private readonly redirects: OidcRedirects;
  private readonly indexerClient: IndexerClientImpl;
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
    this.projectId = params.projectId;
    this.publishableKey = params.publishableKey;
    const storageKeys = sessionStorageKeys(params.projectId, params.environment.walletApiUrl);
    const redirectStore = new RedirectStore(
      params.redirectAuthStorage ?? defaultRedirectAuthStorage(),
      storageKeys.redirectAuth
    );
    const usesDefaultSigner = params.credentialSigner === undefined;
    const mainSigner =
      params.credentialSigner ?? new WebCryptoP256CredentialSigner(storageKeys.webCryptoCredential);
    const guestSigner =
      params.guestCredentialSigner ??
      (usesDefaultSigner
        ? new WebCryptoP256CredentialSigner(storageKeys.webCryptoGuestCredential)
        : undefined);
    const sessionStore = new SessionStore({
      storage: params.storage ?? createDefaultStorage(),
      keys: storageKeys,
      scope: {
        projectId: params.projectId,
        walletApiUrl: params.environment.walletApiUrl,
        indexerGatewayUrl: params.environment.indexerGatewayUrl
      },
      acceptsGuestSlot: !!guestSigner
    });
    this.api = new WaasApi({
      environment: params.environment,
      projectId: params.projectId,
      publishableKey: () => this.publishableKey,
      signers: { main: mainSigner, guest: guestSigner },
      trustedPcr0s: params.trustedPcr0s,
      endorsement: params.endorsement,
      observe: (at, send) => this.sessions.observe(at, send)
    });
    this.sessions = new Sessions(
      sessionStore,
      redirectStore,
      {
        main: {
          signer: mainSigner,
          defaultRecordId: usesDefaultSigner ? storageKeys.webCryptoCredential : undefined
        },
        guest: guestSigner && {
          signer: guestSigner,
          defaultRecordId:
            usesDefaultSigner && params.guestCredentialSigner === undefined
              ? storageKeys.webCryptoGuestCredential
              : undefined
        }
      },
      storageKeys.session,
      (at) => this.api.credential(at).getCredential()
    );
    this.calls = new WalletCalls(this.sessions);
    this.wallets = new Wallets(this.api, this.sessions, this.calls);
    this.guest = new Guest(
      this.api,
      this.sessions,
      this.wallets,
      this.calls,
      sessionStore,
      guestSigner,
      `oms-wallet-guest-reauth:${storageKeys.scope}`
    );
    this.sessions.renew = (at) => this.guest.renew(at);
    this.auth = new Auth(this.api, this.sessions, this.wallets, this.guest);
    this.redirects = new OidcRedirects(
      this.api,
      this.sessions,
      this.auth,
      this.guest,
      redirectStore,
      params.environment,
      params.projectId
    );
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
    return this.auth.startEmail(params);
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
    return this.auth.completeEmail(params);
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
    return this.auth.signInWithIdToken(params);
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
    return this.redirects.startSignIn(params);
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
    return this.redirects.completeSignIn(params);
  }

  async signInAsGuest(params: SignInAsGuestParams = {}): Promise<WalletActivationResult> {
    return this.guest.signIn(params);
  }

  async deleteGuestAccount(): Promise<void> {
    return this.guest.delete();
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
        await this.calls.requireStill(at, walletId, WalletOperation.listAccounts);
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
    return this.auth.startEmailLink(params);
  }

  /** Links the email `startEmailLink` sent the code to. The signed-in identity stays signed in. */
  async completeEmailLink(params: CompleteEmailLinkParams): Promise<void> {
    return this.auth.completeEmailLink(params);
  }

  /** Links the identity of an app-provided OIDC ID token to the active wallet. */
  async linkOidcIdToken(params: LinkOidcIdTokenParams): Promise<void> {
    return this.auth.linkIdToken(params);
  }

  /**
   * Starts a redirect that links the provider account to the active wallet; finish it on the
   * callback page with `completeOidcRedirectLink`. `completeOidcRedirectAuth` ignores it.
   */
  async startOidcRedirectLink(
    params: StartOidcRedirectLinkParams
  ): Promise<StartOidcRedirectAuthResult> {
    return this.redirects.startLink(params);
  }

  /**
   * Completes a redirect `startOidcRedirectLink` started. Resolves `false` when the URL is not
   * that redirect's callback.
   */
  async completeOidcRedirectLink(params: CompleteOidcRedirectLinkParams = {}): Promise<boolean> {
    return this.redirects.completeLink(params);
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
        walletId: this.calls.requireCurrent(at, walletId, WalletOperation.unlinkAccount),
        identity
      });
    });
  }

  /**
   * Browser convenience wrapper that starts an OIDC redirect and navigates to the provider.
   */
  async signInWithOidcRedirect(params: SignInWithOidcRedirectParams): Promise<void> {
    return this.redirects.signIn(params);
  }

  async signOut(): Promise<void> {
    return this.sessions.run(WalletOperation.signOut, (at) =>
      this.sessions.end(at, 'signOut', { operation: WalletOperation.signOut })
    );
  }

  async listWallets(): Promise<Array<WalletAccount>> {
    return this.wallets.list();
  }

  async useWallet(params: { walletId: string }): Promise<WalletActivationResult> {
    return this.wallets.switchTo(WalletOperation.useWallet, (at) =>
      this.wallets.use(at, params.walletId)
    );
  }

  async claimWallet(params: { walletId: string }): Promise<WalletActivationResult> {
    return this.wallets.switchTo(WalletOperation.claimWallet, (at) =>
      this.wallets.claim(at, params.walletId)
    );
  }

  async createWallet(
    params: { walletType?: WalletType; reference?: string } = {}
  ): Promise<WalletActivationResult> {
    return this.wallets.switchTo(WalletOperation.createWallet, (at) =>
      this.wallets.create(at, params.walletType ?? WalletType.Ethereum, params.reference)
    );
  }

  async importWallet(params: ImportWalletParams): Promise<WalletActivationResult> {
    return this.wallets.importPrivateKey(params);
  }

  async getWalletImportRecipientKey(params: {
    cipherSuite: WalletImportCipherSuite;
  }): Promise<WalletImportRecipientKey> {
    return this.wallets.recipientKey(params.cipherSuite);
  }

  async importEncryptedWallet(
    params: ImportEncryptedWalletParams
  ): Promise<WalletActivationResult> {
    return this.wallets.importEncrypted(params);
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
        walletId: this.calls.requireCurrent(at, walletId, WalletOperation.getIdToken)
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
        walletId: this.calls.requireCurrent(at, walletId, WalletOperation.signMessage),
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
        walletId: this.calls.requireCurrent(at, walletId, WalletOperation.signSolanaMessage),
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
        walletId: this.calls.requireCurrent(at, walletId, WalletOperation.signTypedData),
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
        walletId: this.calls.requireCurrent(at, walletId, WalletOperation.signTronMessage),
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
        walletId: this.calls.requireCurrent(at, walletId, WalletOperation.signTronTypedData),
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
        walletId: this.calls.requireCurrent(at, call.wallet.id, WalletOperation.sendTransaction)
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
        walletId: this.calls.requireCurrent(at, call.wallet.id, operation)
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
        walletId: this.calls.requireCurrent(at, call.wallet.id, operation)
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
        walletId: this.calls.requireCurrent(at, call.wallet.id, operation)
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
        walletId: this.calls.requireCurrent(at, call.wallet.id, operation)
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
      const walletId = this.calls.requireCurrent(
        at,
        callWalletId,
        WalletOperation.authorizeRemoteAccess
      );
      const request: AuthorizeRemoteAccessRequest = { ...fields, walletId };
      const response = await this.api.waas(at).authorizeRemoteAccess(request);
      await this.calls.requireStill(at, walletId, WalletOperation.authorizeRemoteAccess);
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
      await this.calls.requireStill(at, walletId, WalletOperation.getRemoteAccessSession);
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
      await this.calls.requireStill(at, walletId, WalletOperation.getRemoteAccessSessionUsage);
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
        walletId: this.calls.requireCurrent(at, walletId, WalletOperation.revokeAccess),
        sessionId
      };

      await this.api.waas(at).revokeAccess(request);
    });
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
    await this.calls.requireStill(at, walletId, operation);
    const request: ListAccessRequest = {
      walletId,
      page: this.buildListAccessPage(params.pageSize, cursor),
      type: this.toGeneratedCredentialType(params.type)
    };
    const response = await this.api.waas(at).listAccess(request);
    await this.calls.requireStill(at, walletId, operation);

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

  private toGeneratedCredentialType(type: ListAccessParams['type']): CredentialType | undefined {
    if (type === undefined) {
      return undefined;
    }
    return type === 'direct' ? CredentialType.Direct : CredentialType.Remote;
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
    this.calls.requireCurrent(at, params.wallet.id, params.operation);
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
