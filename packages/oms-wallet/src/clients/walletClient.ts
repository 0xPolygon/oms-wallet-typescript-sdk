import type { ContractFunctionName, Abi } from 'viem';

import type { CredentialSigner } from '../credentialSigner.js';
import type { OMSWalletEnvironment } from '../environment.js';
import type { Network } from '../networks.js';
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
  CallTronContractParams
} from '../types/transactionTypes.js';
import type { TransactionStatusResponse, WalletImportCipherSuite } from '../types/waas.js';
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

import { guardSigner, WebCryptoP256CredentialSigner } from '../credentialSigner.js';
import { WalletOperation } from '../operations.js';
import { createDefaultStorage } from '../storageManager.js';
import { WalletType } from '../types/waas.js';
import { sessionStorageKeys } from '../utils/storageKeys.js';
import { Access } from '../wallet/access.js';
import { WaasApi } from '../wallet/api.js';
import { Auth } from '../wallet/auth.js';
import { WalletCalls } from '../wallet/calls.js';
import { Guest } from '../wallet/guest.js';
import { OidcRedirects } from '../wallet/redirect.js';
import { RedirectStore, defaultRedirectAuthStorage } from '../wallet/redirectStore.js';
import { Sessions } from '../wallet/sessions.js';
import { SessionStore } from '../wallet/sessionStore.js';
import { Signing } from '../wallet/signing.js';
import { Transactions } from '../wallet/transactions.js';
import { Wallets } from '../wallet/wallets.js';
import { IndexerClientImpl } from './indexerClient.js';

export class WalletClientImpl implements WalletClient {
  private readonly sessions: Sessions;
  private readonly wallets: Wallets;
  private readonly guest: Guest;
  private readonly auth: Auth;
  private readonly redirects: OidcRedirects;
  private readonly signing: Signing;
  private readonly transactions: Transactions;
  private readonly access: Access;
  private readonly indexerClient: IndexerClientImpl;
  /** The key sent with each request; a rotated key of the same project replaces it. */
  private publishableKey: string;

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
     * PCR0s for the attested requests. `null` sends those requests unattested and is
     * for tests that stub WaaS; `OMSWallet` always passes the environment's measurements.
     */
    trustedPcr0s: ReadonlyArray<string> | null;
    /** What trusts the enclave's PCR0 on sign-in and wallet import; `pinned` when omitted. */
    endorsement?: ConstructorParameters<typeof WaasApi>[0]['endorsement'];
    /** Reads fee balances; `OMSWallet` passes the indexer it exposes. */
    indexer?: IndexerClientImpl;
  }) {
    this.publishableKey = params.publishableKey;
    const storageKeys = sessionStorageKeys(params.projectId, params.environment.walletApiUrl);
    const redirectStore = new RedirectStore(
      params.redirectAuthStorage ?? defaultRedirectAuthStorage(),
      storageKeys.redirectAuth
    );
    const usesDefaultSigner = params.credentialSigner === undefined;
    const mainSigner = guardSigner(
      params.credentialSigner ?? new WebCryptoP256CredentialSigner(storageKeys.webCryptoCredential)
    );
    const rawGuestSigner =
      params.guestCredentialSigner ??
      (usesDefaultSigner
        ? new WebCryptoP256CredentialSigner(storageKeys.webCryptoGuestCredential)
        : undefined);
    const guestSigner = rawGuestSigner && guardSigner(rawGuestSigner);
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
    const api = new WaasApi({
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
      (at) => api.credential(at).getCredential()
    );
    const calls = new WalletCalls(api, this.sessions);
    // Held by guest sign-ins, guest links and a guest's new wallets, in this tab and others.
    const guestLockName = `oms-wallet-guest-reauth:${storageKeys.scope}`;
    this.wallets = new Wallets(api, this.sessions, calls, guestLockName);
    this.guest = new Guest(
      api,
      this.sessions,
      this.wallets,
      calls,
      sessionStore,
      guestSigner,
      guestLockName
    );
    this.sessions.renew = (at) => this.guest.renew(at);
    this.auth = new Auth(api, this.sessions, this.wallets, this.guest);
    this.redirects = new OidcRedirects(
      api,
      this.sessions,
      this.auth,
      this.guest,
      redirectStore,
      params.environment,
      params.projectId
    );
    this.indexerClient =
      params.indexer ??
      new IndexerClientImpl({
        publishableKey: params.publishableKey,
        environment: params.environment
      });
    this.signing = new Signing(api, this.sessions, calls);
    this.transactions = new Transactions(api, this.sessions, calls, this.indexerClient);
    this.access = new Access(api, this.sessions, calls, params.projectId);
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
   * Store or navigate to the returned `authorizationUrl`, then call `completeOidcRedirectAuth`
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
    return this.access.listAccounts();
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
    return this.access.unlinkAccount(params);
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
    return this.access.getIdToken(params);
  }

  async signMessage(input: SignMessageParams): Promise<string> {
    return this.signing.signMessage(input);
  }

  /**
   * Signs a message reserved for OMS Wallet extensions. Not part of `WalletClient`: extensions reach
   * it through the context `OMSWallet.extend` passes them.
   */
  async signReservedMessage(input: SignMessageParams): Promise<string> {
    return this.signing.signReservedMessage(input);
  }

  async signSolanaMessage(params: SignSolanaMessageParams): Promise<string> {
    return this.signing.message(WalletOperation.signSolanaMessage, WalletType.Solana, params);
  }

  async signTypedData(params: SignTypedDataParams): Promise<string> {
    return this.signing.typedData(WalletOperation.signTypedData, WalletType.Ethereum, params);
  }

  async isValidMessageSignature(params: IsValidMessageSignatureParams): Promise<boolean> {
    const operation = WalletOperation.isValidMessageSignature;
    return this.signing.verifyMessage(operation, WalletType.Ethereum, params);
  }

  async isValidSolanaMessageSignature(
    params: IsValidSolanaMessageSignatureParams
  ): Promise<boolean> {
    const operation = WalletOperation.isValidSolanaMessageSignature;
    return this.signing.verifyMessage(operation, WalletType.Solana, params);
  }

  async isValidTypedDataSignature(params: IsValidTypedDataSignatureParams): Promise<boolean> {
    const operation = WalletOperation.isValidTypedDataSignature;
    return this.signing.verifyTypedData(operation, WalletType.Ethereum, params);
  }

  async signTronMessage(params: SignTronMessageParams): Promise<string> {
    return this.signing.message(WalletOperation.signTronMessage, WalletType.Tron, params);
  }

  async signTronTypedData(params: SignTronTypedDataParams): Promise<string> {
    return this.signing.typedData(WalletOperation.signTronTypedData, WalletType.Tron, params);
  }

  async isValidTronMessageSignature(params: IsValidTronMessageSignatureParams): Promise<boolean> {
    const operation = WalletOperation.isValidTronMessageSignature;
    return this.signing.verifyMessage(operation, WalletType.Tron, params);
  }

  async isValidTronTypedDataSignature(
    params: IsValidTronTypedDataSignatureParams
  ): Promise<boolean> {
    const operation = WalletOperation.isValidTronTypedDataSignature;
    return this.signing.verifyTypedData(operation, WalletType.Tron, params);
  }

  async sendTransaction(params: SendNativeTransactionParams): Promise<SendTransactionResponse>;
  async sendTransaction(params: SendDataTransactionParams): Promise<SendTransactionResponse>;
  async sendTransaction<
    const abi extends Abi | readonly unknown[],
    functionName extends ContractFunctionName<abi> | undefined = ContractFunctionName<abi>
  >(params: SendContractTransactionParams<abi, functionName>): Promise<SendTransactionResponse>;
  async sendTransaction(params: SendTransactionParams): Promise<SendTransactionResponse> {
    return this.transactions.sendTransaction(params);
  }

  async sendSolanaTransfer(params: SendSolanaTransferParams): Promise<SendTransactionResponse> {
    return this.transactions.sendSolanaTransfer(params);
  }

  async sendTronTransaction(params: SendTronTransactionParams): Promise<SendTransactionResponse> {
    return this.transactions.sendTronTransaction(params);
  }

  async callTronContract(params: CallTronContractParams): Promise<SendTransactionResponse> {
    return this.transactions.callTronContract(params);
  }

  async callContract(
    params: Parameters<WalletClient['callContract']>[0]
  ): Promise<SendTransactionResponse> {
    return this.transactions.callContract(params);
  }

  async getTransactionStatus(params: { txnId: string }): Promise<TransactionStatusResponse> {
    return this.transactions.getStatus(params);
  }

  async inspectRemoteCredential(params: {
    credentialId: string;
  }): Promise<RemoteCredentialMetadata> {
    return this.access.inspectRemoteCredential(params);
  }

  async authorizeRemoteAccess(
    params: AuthorizeRemoteAccessParams
  ): Promise<AuthorizedRemoteAccess> {
    return this.access.authorizeRemoteAccess(params);
  }

  async listAccess(params: ListAccessParams = {}): Promise<AccessGrant[]> {
    return this.access.listAccess(params);
  }

  async listAccessPage(params: ListAccessPageParams = {}): Promise<AccessGrantPage> {
    return this.access.listAccessPage(params);
  }

  listAccessPages(params: ListAccessParams = {}): AsyncIterable<AccessGrantPage> {
    return this.access.listAccessPages(params);
  }

  async getRemoteAccessSession(params: { sessionId: string }): Promise<RemoteAccessSession> {
    return this.access.getRemoteAccessSession(params);
  }

  async getRemoteAccessSessionUsage(params: {
    sessionId: string;
    network: Network;
  }): Promise<SmartSessionGrantUsage[]> {
    return this.access.getRemoteAccessSessionUsage(params);
  }

  async revokeAccess(params: RevokeAccessParams): Promise<void> {
    return this.access.revokeAccess(params);
  }
}
