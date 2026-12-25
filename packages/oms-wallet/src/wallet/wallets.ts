import type {
  ClaimWalletRequest,
  CompleteAuthResponse,
  CreateWalletRequest,
  HPKEPayload,
  ListWalletsRequest,
  UseWalletRequest
} from '../generated/waas.gen.js';
import type { WalletCredential } from '../types/accessGrant.js';
import type { WalletImportCipherSuite, WalletType } from '../types/waas.js';
import type {
  ImportEncryptedWalletParams,
  ImportWalletParams,
  PendingWalletSelection,
  WalletAccount,
  WalletActivationResult,
  WalletImportRecipientKey
} from '../wallet.js';
import type { WaasApi } from './api.js';
import type { WalletCalls } from './calls.js';
import type { Sessions } from './sessions.js';
import type { Holding, State } from './state.js';

import {
  OMSWalletSelectionError,
  OMSWalletSessionError,
  unconfirmedUnlessRefused
} from '../errors.js';
import {
  KeyFormat as GeneratedKeyFormat,
  TransportPurpose as GeneratedTransportPurpose
} from '../generated/waas.gen.js';
import { WalletOperation } from '../operations.js';
import { inTurn } from '../signedFetch.js';
import { WalletImportCipherSuite as WalletImportCipherSuiteValues } from '../types/waas.js';
import { invalidResponseError, requireList } from '../utils/invalidResponse.js';
import {
  toGeneratedNetworkFamily,
  toGeneratedWalletImportCipherSuite
} from '../utils/waasTypes.js';
import { fromGeneratedWallet } from '../utils/walletResponse.js';
import {
  requireBase64,
  sealWalletImportPrivateKey,
  validateWalletImportReference,
  walletImportPlaintext
} from '../walletImport.js';
import { Session, isExpired, keyState } from './state.js';

/** How to find out whether a wallet request that may have reached WaaS took effect. */
function walletMayExist(done: 'created' | 'claimed' | 'imported'): string {
  return `WaaS may have ${done} the wallet. Before trying again, list the wallets with listWallets, or sign in again if this was a sign-in.`;
}

/** A pending manual wallet selection, held by its session. */
export type Offer = Extract<Holding, { kind: 'offer' }>;

/** Requests wallets from WaaS and makes them the session's active wallet. */
export class Wallets {
  constructor(
    private readonly api: WaasApi,
    private readonly sessions: Sessions,
    private readonly calls: WalletCalls,
    private readonly guestLockName: string
  ) {}

  /** Requests an existing wallet by its server-side ID. Does not activate it. */
  async use(at: State, walletId: string): Promise<WalletAccount> {
    const params: UseWalletRequest = { walletId };
    const response = await this.api.auth(at).useWallet(params);
    return fromGeneratedWallet(response.wallet);
  }

  /**
   * Claims a preallocated wallet for the authenticated user. WaaS grants the session credential
   * access to it. Does not activate it.
   */
  async claim(at: State, walletId: string): Promise<WalletAccount> {
    const params: ClaimWalletRequest = { walletId };
    return this.inGuestTurn(at, () =>
      unconfirmedUnlessRefused(
        WalletOperation.claimWallet,
        walletMayExist('claimed'),
        async (signal) => {
          const response = await this.api.auth(at).claimWallet(params, undefined, signal);
          return fromGeneratedWallet(response.wallet);
        }
      )
    );
  }

  /** Requests a new wallet of `type` for the authenticated user. Does not activate it. */
  async create(at: State, type: WalletType, reference?: string): Promise<WalletAccount> {
    const params: CreateWalletRequest = {
      networkFamily: toGeneratedNetworkFamily(type),
      reference
    };
    return this.inGuestTurn(at, () =>
      unconfirmedUnlessRefused(
        WalletOperation.createWallet,
        walletMayExist('created'),
        async (signal) => {
          const response = await this.api.auth(at).createWallet(params, undefined, signal);
          return fromGeneratedWallet(response.wallet);
        }
      )
    );
  }

  /** The wallets of a sign-in response and of every page after it. */
  async listFrom(at: State, response: CompleteAuthResponse): Promise<Array<WalletAccount>> {
    const wallets = requireList(response.wallets, 'wallets').map(fromGeneratedWallet);
    const cursor = response.page?.cursor || undefined;
    return cursor ? wallets.concat(await this.listPages(at, cursor)) : wallets;
  }

  async list(): Promise<Array<WalletAccount>> {
    return this.sessions.run(WalletOperation.listWallets, async () => {
      const at = await this.requireSelectionOrSession(WalletOperation.listWallets);
      return this.listPages(at);
    });
  }

  /** Switches the active session to the wallet `request` returns. */
  async switchTo(
    operation: WalletOperation,
    request: (at: Session) => Promise<WalletAccount>
  ): Promise<WalletActivationResult> {
    return this.sessions.run(operation, async () => {
      const at = await this.sessions.require(operation);
      const walletId = at.wallet!.id;
      const wallet = await request(at);
      await this.calls.requireStill(at, walletId, operation);
      return this.activate(at, wallet, operation);
    });
  }

  async importPrivateKey(params: ImportWalletParams): Promise<WalletActivationResult> {
    const operation = WalletOperation.importWallet;
    return this.importInto(operation, params.type, async (at) => {
      const privateKey = walletImportPlaintext(params);
      let recipientKey: WalletImportRecipientKey;
      let encryptedKey: Awaited<ReturnType<typeof sealWalletImportPrivateKey>>;
      try {
        recipientKey = await this.requestRecipientKey(
          at,
          WalletImportCipherSuiteValues.MlKem768X25519Sha256Aes256Gcm,
          operation
        );
        encryptedKey = await sealWalletImportPrivateKey(recipientKey.publicKey, privateKey);
      } finally {
        privateKey.fill(0);
      }
      return this.requestImport(at, {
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

  async importEncrypted(params: ImportEncryptedWalletParams): Promise<WalletActivationResult> {
    return this.importInto(WalletOperation.importEncryptedWallet, params.walletType, async (at) => {
      validateWalletImportReference(params.reference);
      return this.requestImport(at, params);
    });
  }

  async recipientKey(cipherSuite: WalletImportCipherSuite): Promise<WalletImportRecipientKey> {
    const operation = WalletOperation.getWalletImportRecipientKey;
    return this.sessions.run(operation, async () => {
      const at = await this.requireSelectionOrSession(operation);
      return this.requestRecipientKey(at, cipherSuite, operation);
    });
  }

  /** The handle of the manual selection that `session` holds. */
  selection(
    session: Session,
    offer: Offer,
    options: {
      wallets: Array<WalletAccount>;
      claimableWallets: Array<WalletAccount>;
      credential: WalletCredential;
    }
  ): PendingWalletSelection {
    const { walletType } = offer;
    const wallets = options.wallets.map((wallet) => ({ ...wallet }));
    const claimableWallets = options.claimableWallets.map((wallet) => ({ ...wallet }));
    const listed = new Set(wallets.map((wallet) => wallet.id));
    const claimable = new Set(claimableWallets.map((wallet) => wallet.id));
    const choose = (operation: WalletOperation, request: () => Promise<WalletAccount>) =>
      this.runOfferAction(session, offer, operation, async () => {
        const wallet = await request();
        await this.requireOffer(session, operation);
        return this.activate(session, wallet, operation);
      });
    const requireOneOf = (
      walletIds: Set<string>,
      walletId: string,
      operation: WalletOperation,
      message: string
    ) => {
      if (!walletIds.has(walletId)) {
        throw new OMSWalletSelectionError({
          code: 'OMS_WALLET_SELECTION_UNAVAILABLE',
          operation,
          message
        });
      }
    };
    return {
      walletType,
      wallets,
      claimableWallets,
      credential: { ...options.credential },
      selectWallet: (params) => {
        const operation = WalletOperation.pendingWalletSelectionSelectWallet;
        return choose(operation, async () => {
          const message = 'Selected wallet is not one of the available options';
          requireOneOf(listed, params.walletId, operation, message);
          return this.use(session, params.walletId);
        });
      },
      createAndSelectWallet: (params = {}) =>
        choose(WalletOperation.pendingWalletSelectionCreateAndSelectWallet, () =>
          this.create(session, walletType, params.reference)
        ),
      claimAndSelectWallet: (params) => {
        const operation = WalletOperation.pendingWalletSelectionClaimAndSelectWallet;
        return choose(operation, async () => {
          const message = 'Selected wallet is not one of the claimable wallets';
          requireOneOf(claimable, params.walletId, operation, message);
          return this.claim(session, params.walletId);
        });
      }
    };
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

  /** Activates an imported wallet, in the active session or as the choice of a pending selection. */
  private importInto(
    operation: WalletOperation,
    walletType: WalletType,
    request: (at: Session) => Promise<WalletAccount>
  ): Promise<WalletActivationResult> {
    const current = this.sessions.current;
    if (!(current instanceof Session) || current.holding.kind !== 'offer') {
      return this.switchTo(operation, request);
    }
    const offer = current.holding;
    return this.sessions.run(operation, async () => {
      if (offer.walletType !== walletType) {
        throw new Error(`Pending wallet selection requires a ${offer.walletType} wallet`);
      }
      return this.runOfferAction(current, offer, operation, async () => {
        const wallet = await request(current);
        await this.requireOffer(current, operation);
        return this.activate(current, wallet, operation);
      });
    });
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

  private async requestImport(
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
    const request = {
      networkFamily: toGeneratedNetworkFamily(params.walletType),
      format: GeneratedKeyFormat.PrivateKey,
      keyMaterial,
      reference: params.reference
    };
    return this.inGuestTurn(at, () =>
      unconfirmedUnlessRefused(
        WalletOperation.importWallet,
        walletMayExist('imported'),
        async (signal) => {
          const response = await client.importWallet(request, undefined, signal);
          const wallet = fromGeneratedWallet(response.wallet);
          if (wallet.type !== params.walletType) {
            throw invalidResponseError('ImportWallet response names a wallet of another type');
          }
          return wallet;
        }
      )
    );
  }

  /**
   * A guest's upgrade moves the wallets it lists, so a guest gets a new wallet only in turn with it.
   * A guest sign-in already holds the turn, and its state is no session yet.
   */
  private inGuestTurn<T>(at: State, request: () => Promise<T>): Promise<T> {
    const isGuest = at instanceof Session && at.signIn.auth.type === 'guest';
    return isGuest ? inTurn(this.guestLockName, undefined, request) : request();
  }

  private async listPages(at: State, startCursor?: string): Promise<Array<WalletAccount>> {
    const wallets: Array<WalletAccount> = [];
    let cursor = startCursor;
    do {
      const request: ListWalletsRequest = cursor ? { page: { cursor } } : {};
      const response = await this.api.auth(at).listWallets(request);
      wallets.push(...requireList(response.wallets, 'wallets').map(fromGeneratedWallet));
      cursor = response.page?.cursor || undefined;
    } while (cursor);
    return wallets;
  }

  private async requireSelectionOrSession(operation: WalletOperation): Promise<Session> {
    const at = this.sessions.current;
    if (at instanceof Session && at.holding.kind === 'offer') {
      await this.requireOffer(at, operation);
      return at;
    }
    return this.sessions.require(operation);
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
}
