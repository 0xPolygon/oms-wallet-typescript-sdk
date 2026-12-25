import type {
  CompleteEmailLinkParams,
  LinkOidcIdTokenParams,
  StartEmailLinkParams
} from '../types/accounts.js';
import type { WalletType as WalletFamily } from '../types/waas.js';
import type {
  CompleteEmailAuthParams,
  CompleteEmailAuthResult,
  CompleteWalletAuthResult,
  PendingWalletSelection,
  SignInWithOidcIdTokenParams,
  StartEmailAuthParams,
  WalletSelectionBehavior
} from '../wallet.js';
import type { WaasApi } from './api.js';
import type { Guest } from './guest.js';
import type { Method } from './proofs.js';
import type { Sessions } from './sessions.js';
import type { EmailAttempt, EmailAuthCompletionParams, State } from './state.js';
import type { Offer, Wallets } from './wallets.js';

import { OMSWalletSessionError, toOMSWalletError } from '../errors.js';
import { AuthPurpose as GeneratedAuthPurpose } from '../generated/waas.gen.js';
import { WalletOperation } from '../operations.js';
import { WalletType } from '../types/waas.js';
import { hashEmailAuthAnswer } from '../utils/emailAuthAnswer.js';
import { oidcIdTokenExpiresAtEpochSeconds, oidcIdTokenHandleHash } from '../utils/oidcIdToken.js';
import { fromGeneratedAccessGrant, fromGeneratedWallet } from '../utils/walletResponse.js';
import {
  commit,
  emailMethod,
  idTokenMethod,
  isVerifierSpent,
  prove,
  sessionLifetime,
  signInOf
} from './proofs.js';
import { Idle, Session } from './state.js';

/** What a sign-in asks for besides the identity. */
export interface SignInOptions {
  walletType: WalletFamily;
  walletSelection: WalletSelectionBehavior;
  lifetimeSeconds: number;
  /** Called once WaaS has accepted the proof, which cannot be sent again. */
  onProven?: () => void;
}

/**
 * The sign-in and account-link flows: commit a verifier, then answer it. A sign-in ends in a
 * session with a wallet, or a pending selection; a link adds the identity to the active wallet.
 */
export class Auth {
  constructor(
    private readonly api: WaasApi,
    private readonly sessions: Sessions,
    private readonly wallets: Wallets,
    private readonly guest: Guest
  ) {}

  startEmail(params: StartEmailAuthParams): Promise<void> {
    const operation = WalletOperation.startEmailAuth;
    return this.sessions.run(operation, async () => {
      const sessionLifetimeSeconds = sessionLifetime(params.sessionLifetimeSeconds, operation);
      const at = await this.sessions.begin(operation);
      const method = emailMethod(params.email);
      const { verifier, challenge } = await commit(this.api, at, method, {
        metadata: {},
        handle: params.email
      });
      this.sessions.requireCurrent(at, operation);
      at.emailCode = { method, verifier, challenge, sessionLifetimeSeconds };
    });
  }

  /** Concurrent completions with the same parameters share one request. */
  completeEmail(
    params: CompleteEmailAuthParams
  ): Promise<CompleteEmailAuthResult | PendingWalletSelection> {
    const operation = WalletOperation.completeEmailAuth;
    return this.sessions.run(operation, async () => {
      const completionParams: EmailAuthCompletionParams = {
        code: params.code,
        walletType: params.walletType ?? WalletType.Ethereum,
        walletSelection: params.walletSelection ?? 'automatic'
      };
      const at = this.sessions.current;
      const attempt = at instanceof Idle ? at.emailCode : undefined;
      if (!(at instanceof Idle) || !attempt) {
        throw new OMSWalletSessionError({
          operation,
          message: 'No email sign-in in progress. Call startEmailAuth first.'
        });
      }
      const completion = attempt.completion;
      if (completion) {
        if (!isSameCompletion(completion.params, completionParams)) {
          throw new OMSWalletSessionError({
            operation,
            message: 'Email auth completion is already in flight'
          });
        }
        return completion.promise;
      }

      const promise: Promise<CompleteEmailAuthResult | PendingWalletSelection> =
        this.answerEmailCode(at, attempt, completionParams).catch((error) => {
          const sdkError = toOMSWalletError(error, operation);
          if (at.emailCode === attempt && attempt.completion?.promise === promise) {
            if (attempt.spent || isVerifierSpent(sdkError.code)) at.emailCode = undefined;
            else attempt.completion = undefined;
          }
          throw sdkError;
        });
      attempt.completion = { params: completionParams, promise };
      return promise;
    });
  }

  signInWithIdToken(
    params: SignInWithOidcIdTokenParams
  ): Promise<CompleteWalletAuthResult | PendingWalletSelection> {
    const operation = WalletOperation.signInWithOidcIdToken;
    return this.sessions.run(operation, async () => {
      // Invalid input leaves the current session alone.
      const lifetimeSeconds = sessionLifetime(params.sessionLifetimeSeconds, operation);
      const idTokenExpiresAt = oidcIdTokenExpiresAtEpochSeconds(params.idToken);
      const at = await this.sessions.begin(operation);
      const requireCurrent = () => this.sessions.requireCurrent(at, operation);

      const handle = await oidcIdTokenHandleHash(params.idToken);
      requireCurrent();
      const method = idTokenMethod(params);
      const { verifier } = await commit(this.api, at, method, {
        metadata: {
          iss: params.issuer,
          aud: params.audience,
          exp: idTokenExpiresAt.toString()
        },
        handle
      });
      requireCurrent();
      return this.signIn(
        at,
        method,
        { verifier, answer: params.idToken },
        {
          walletType: params.walletType ?? WalletType.Ethereum,
          walletSelection: params.walletSelection ?? 'automatic',
          lifetimeSeconds
        },
        operation,
        requireCurrent
      );
    });
  }

  /** Answers a sign-in's verifier, then activates a wallet or offers the ones to choose from. */
  async signIn(
    at: State,
    method: Method,
    proof: { verifier: string; answer: string },
    { walletType, walletSelection, lifetimeSeconds, onProven }: SignInOptions,
    operation: WalletOperation,
    requireCurrent: () => void
  ): Promise<CompleteWalletAuthResult | PendingWalletSelection> {
    const { response, sent, auth } = await prove(
      this.api,
      this.sessions.signer(at.slot),
      at,
      method,
      proof,
      lifetimeSeconds
    );
    onProven?.();
    requireCurrent();
    const signIn = signInOf(this.sessions.signer(at.slot), at.slot, response, sent, auth);
    const wallets = await this.wallets.listFrom(at, response);
    // CompleteAuth is the only place WaaS reports preallocated wallets; ListWallets omits them.
    const claimableWallets = (response.claimable ?? []).map(fromGeneratedWallet);
    const credential = fromGeneratedAccessGrant(response.credential);
    const candidateWallets = wallets.filter((wallet) => wallet.type === walletType);
    requireCurrent();

    if (walletSelection === 'manual') {
      const offer: Offer = { kind: 'offer', walletType, busy: false };
      const session = this.sessions.install(at, signIn, offer, sent.sentAt, operation);
      return this.wallets.selection(session, offer, {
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
      ? await this.wallets.use(at, wallet.id)
      : claimable
        ? await this.wallets.claim(at, claimable.id)
        : await this.wallets.create(at, walletType);
    requireCurrent();
    const holding = { kind: 'wallet' as const, wallet: selectedWallet };
    this.sessions.install(at, signIn, holding, sent.sentAt, operation);
    const activated = { ...selectedWallet };

    return {
      wallet: activated,
      wallets: wallet ? wallets : [...wallets, activated],
      claimableWallets: claimable
        ? claimableWallets.filter((claimableWallet) => claimableWallet.id !== claimable.id)
        : claimableWallets,
      credential
    };
  }

  startEmailLink(params: StartEmailLinkParams): Promise<void> {
    const operation = WalletOperation.startEmailLink;
    return this.sessions.run(operation, async () => {
      const walletId = this.sessions.activeWallet?.id;
      const at = await this.sessions.require(operation);
      at.emailLink = undefined;
      const walletIds = await this.guest.linkWalletIds(at, walletId, operation);
      const method = emailMethod(params.email);
      const { verifier, challenge } = await commit(this.api, at, method, {
        metadata: {},
        handle: params.email,
        purpose: GeneratedAuthPurpose.Link
      });
      this.sessions.requireCurrent(at, operation);
      at.emailLink = { method, verifier, challenge, walletIds };
    });
  }

  completeEmailLink(params: CompleteEmailLinkParams): Promise<void> {
    const operation = WalletOperation.completeEmailLink;
    return this.sessions.run(operation, async (at) => {
      const attempt = at instanceof Session ? at.emailLink : undefined;
      if (!(at instanceof Session) || !attempt) {
        throw new OMSWalletSessionError({
          operation,
          message: 'No email link in progress. Call startEmailLink first.'
        });
      }
      await this.sessions.require(operation);
      const answer = await hashEmailAuthAnswer(attempt.challenge, params.code);
      try {
        const proof = { verifier: attempt.verifier, answer };
        await this.link(at, attempt.method, proof, attempt.walletIds, operation);
      } catch (error) {
        if (isVerifierSpent(toOMSWalletError(error, operation).code)) at.emailLink = undefined;
        throw error;
      }
      if (at.emailLink === attempt) at.emailLink = undefined;
    });
  }

  linkIdToken(params: LinkOidcIdTokenParams): Promise<void> {
    const operation = WalletOperation.linkOidcIdToken;
    return this.sessions.run(operation, async () => {
      const walletId = this.sessions.activeWallet?.id;
      const at = await this.sessions.require(operation);
      const walletIds = await this.guest.linkWalletIds(at, walletId, operation);
      const method = idTokenMethod(params);
      const { verifier } = await commit(this.api, at, method, {
        metadata: {
          iss: params.issuer,
          aud: params.audience,
          exp: oidcIdTokenExpiresAtEpochSeconds(params.idToken).toString()
        },
        handle: await oidcIdTokenHandleHash(params.idToken),
        purpose: GeneratedAuthPurpose.Link
      });
      this.sessions.requireCurrent(at, operation);
      const proof = { verifier, answer: params.idToken };
      await this.link(at, method, proof, walletIds, operation);
    });
  }

  /**
   * Adds the proven identity to `walletIds`, the wallets the link was started for. A guest's session
   * switches to it instead, with every wallet the guest has by now.
   */
  async link(
    at: Session,
    method: Method,
    proof: { verifier: string; answer: string },
    walletIds: string[],
    operation: WalletOperation
  ): Promise<void> {
    if (await this.guest.upgrade(at, method, proof, operation)) return;
    if (!walletIds.includes(at.wallet!.id)) {
      throw new OMSWalletSessionError({
        operation,
        message: 'The active wallet changed since the link started'
      });
    }
    const { identityType, authMode } = method;
    await this.api.auth(at).linkAccount({ identityType, authMode, ...proof, walletIds });
  }

  private async answerEmailCode(
    at: Idle,
    attempt: EmailAttempt,
    params: EmailAuthCompletionParams
  ): Promise<CompleteEmailAuthResult | PendingWalletSelection> {
    const operation = WalletOperation.completeEmailAuth;
    const requireAttempt = () => {
      if (this.sessions.current !== at || at.emailCode !== attempt) {
        throw new OMSWalletSessionError({
          operation,
          message: 'Email auth attempt is no longer active'
        });
      }
    };
    requireAttempt();
    const answer = await hashEmailAuthAnswer(attempt.challenge, params.code);
    requireAttempt();
    return this.signIn(
      at,
      attempt.method,
      { verifier: attempt.verifier, answer },
      {
        walletType: params.walletType,
        walletSelection: params.walletSelection,
        lifetimeSeconds: attempt.sessionLifetimeSeconds,
        onProven: () => {
          attempt.spent = true;
        }
      },
      operation,
      requireAttempt
    );
  }
}

function isSameCompletion(
  left: EmailAuthCompletionParams,
  right: EmailAuthCompletionParams
): boolean {
  return (
    left.code === right.code &&
    left.walletType === right.walletType &&
    left.walletSelection === right.walletSelection
  );
}
