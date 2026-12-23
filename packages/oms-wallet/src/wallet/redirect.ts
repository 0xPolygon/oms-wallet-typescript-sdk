import type { OMSWalletEnvironment } from '../environment.js';
import type { OidcProviderConfig, ResolvedOidcProviderConfig } from '../oidc.js';
import type {
  CompleteOidcRedirectLinkParams,
  StartOidcRedirectLinkParams
} from '../types/accounts.js';
import type { OidcAuthMode } from '../types/waas.js';
import type {
  CompleteOidcRedirectAuthParams,
  CompleteOidcRedirectAuthResult,
  PendingWalletSelection,
  SignInWithOidcRedirectParams,
  StartOidcRedirectAuthParams,
  StartOidcRedirectAuthResult,
  WalletSelectionBehavior
} from '../wallet.js';
import type { WaasApi } from './api.js';
import type { Auth } from './auth.js';
import type { Guest } from './guest.js';
import type { PendingOidcRedirectAuth, RedirectStore } from './redirectStore.js';
import type { Sessions } from './sessions.js';
import type { State } from './state.js';

import { OMSWalletSessionError, runCallback } from '../errors.js';
import { AuthPurpose as GeneratedAuthPurpose } from '../generated/waas.gen.js';
import { isOmsRelayOidcProvider, resolveOidcProviderConfig } from '../oidc.js';
import { WalletOperation } from '../operations.js';
import { AuthMode, WalletType } from '../types/waas.js';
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
import {
  builtInProvider,
  commit,
  providerNames,
  redirectMethod,
  sessionLifetime
} from './proofs.js';
import { keyState } from './state.js';

interface ResolvedRedirect {
  provider: ResolvedOidcProviderConfig;
  authMode: OidcAuthMode;
  providerRedirectUri: string;
  omsRelayReturnUri: string | undefined;
  authorizeParams: Readonly<Record<string, string>> | undefined;
}

/**
 * The OIDC authorization-code redirect: starting it saves the pending redirect, and the callback
 * page redeems it once, to sign in or to link an account.
 */
export class OidcRedirects {
  constructor(
    private readonly api: WaasApi,
    private readonly sessions: Sessions,
    private readonly auth: Auth,
    private readonly guest: Guest,
    private readonly store: RedirectStore,
    private readonly environment: OMSWalletEnvironment,
    private readonly projectId: string
  ) {}

  startSignIn(params: StartOidcRedirectAuthParams): Promise<StartOidcRedirectAuthResult> {
    const operation = WalletOperation.startOidcRedirectAuth;
    return this.sessions.run(operation, async () => {
      const previousSession = this.sessions.session;
      const redirect = this.resolve(params, 'startOidcRedirectAuth');
      const sessionLifetimeSeconds =
        params.sessionLifetimeSeconds === undefined
          ? undefined
          : sessionLifetime(params.sessionLifetimeSeconds, operation);
      const at = await this.sessions.begin(operation);
      return this.begin(redirect, operation, {
        at,
        walletType: params.walletType ?? WalletType.Ethereum,
        walletSelection: params.walletSelection,
        sessionLifetimeSeconds,
        loginHint: params.loginHint ?? previousSession?.auth.email
      });
    });
  }

  /** Starts the redirect and navigates the browser to the provider. */
  signIn(params: SignInWithOidcRedirectParams): Promise<void> {
    const operation = WalletOperation.signInWithOidcRedirect;
    return this.sessions.run(operation, async () => {
      // Checked here as well so that the error names this operation.
      requireParamsForProvider(params);
      const providerParams = isOmsRelayOidcProvider(params.provider)
        ? {
            provider: params.provider,
            omsRelayReturnUri:
              params.omsRelayReturnUri ??
              redirectUriFromCurrentUrl(
                params.currentUrl ?? browserCurrentUrl('signInWithOidcRedirect', 'currentUrl')
              )
          }
        : { provider: params.provider, authorizeParams: params.authorizeParams };
      // Found before the start, which ends the current session.
      const assignUrl = params.assignUrl ?? browserAssignUrl();
      const result = await this.startSignIn({
        ...providerParams,
        walletType: params.walletType,
        walletSelection: params.walletSelection,
        sessionLifetimeSeconds: params.sessionLifetimeSeconds,
        loginHint: params.loginHint
      });
      await runCallback(operation, () => assignUrl(result.authorizationUrl));
    });
  }

  completeSignIn(
    params: CompleteOidcRedirectAuthParams
  ): Promise<CompleteOidcRedirectAuthResult | PendingWalletSelection | void> {
    const operation = WalletOperation.completeOidcRedirectAuth;
    return this.sessions.run(operation, (at) => {
      const requireCurrent = () => this.sessions.requireCurrent(at, operation);
      return this.redeem(
        params,
        operation,
        'completeOidcRedirectAuth',
        false,
        async (pending, code) => {
          const walletSelection = params.walletSelection ?? pending.walletSelection ?? 'automatic';
          const lifetimeSeconds = sessionLifetime(
            params.sessionLifetimeSeconds ?? pending.sessionLifetimeSeconds,
            operation
          );
          requireCurrent();
          const result = await this.auth.signIn(
            at,
            redirectMethod(pending),
            { verifier: pending.verifier, answer: code },
            { walletType: pending.walletType, walletSelection, lifetimeSeconds },
            operation,
            requireCurrent
          );
          if (walletSelection === 'automatic' && !this.sessions.activeWallet) {
            throw new Error('OIDC auth completed without an active wallet');
          }
          return result;
        }
      );
    });
  }

  startLink(params: StartOidcRedirectLinkParams): Promise<StartOidcRedirectAuthResult> {
    const operation = WalletOperation.startOidcRedirectLink;
    return this.sessions.run(operation, async () => {
      const walletId = this.sessions.activeWallet?.id;
      const redirect = this.resolve(params, 'startOidcRedirectLink');
      const at = await this.sessions.require(operation);
      const linkWalletIds = await this.guest.linkWalletIds(at, walletId, operation);
      return this.begin(redirect, operation, {
        at,
        walletType: at.wallet!.type,
        loginHint: params.loginHint,
        linkWalletIds
      });
    });
  }

  async completeLink(params: CompleteOidcRedirectLinkParams): Promise<boolean> {
    const operation = WalletOperation.completeOidcRedirectLink;
    return this.sessions.run(operation, async () => {
      const linked = await this.redeem(
        params,
        operation,
        'completeOidcRedirectLink',
        true,
        async (pending, code) => {
          const at = await this.sessions.require(operation);
          const walletIds = pending.linkWalletIds!;
          const proof = { verifier: pending.verifier, answer: code };
          await this.auth.link(at, redirectMethod(pending), proof, walletIds, operation);
          return true;
        }
      );
      return linked ?? false;
    });
  }

  private resolve(params: StartOidcRedirectLinkParams, method: string): ResolvedRedirect {
    this.store.requireStorage();
    const providerValue = params.provider;
    const provider = resolveOidcProviderConfig(providerValue);
    const isOmsRelayProvider = isOmsRelayOidcProvider(providerValue);
    const providerRedirectUri = isOmsRelayProvider
      ? `${this.environment.walletApiUrl.replace(/\/+$/, '')}/auth/waas/callback/${providerValue.provider}`
      : providerValue.providerRedirectUri;
    if (!providerRedirectUri) {
      throw new Error('OIDC provider requires providerRedirectUri');
    }
    requireParamsForProvider(params);
    const omsRelayReturnUri =
      params.omsRelayReturnUri ??
      (isOmsRelayProvider
        ? redirectUriFromCurrentUrl(browserCurrentUrl(method, 'omsRelayReturnUri'))
        : undefined);
    return {
      provider,
      authMode: provider.authMode ?? AuthMode.AuthCodePKCE,
      providerRedirectUri,
      omsRelayReturnUri,
      authorizeParams: isOmsRelayProvider
        ? provider.authorizeParams
        : { ...provider.authorizeParams, ...params.authorizeParams }
    };
  }

  /** Commits the verifier, saves the pending redirect and returns the provider URL. */
  private async begin(
    redirect: ResolvedRedirect,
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
    const { at, linkWalletIds } = options;
    const signer = this.sessions.signer(at.slot);
    const requireCurrent = () => this.sessions.requireCurrent(at, operation);
    requireCurrent();
    const isOAuth2 = provider.identityType === 'oauth2';
    const method = redirectMethod({
      identityType: isOAuth2 ? 'oauth2' : undefined,
      authMode,
      issuer: provider.issuer
    });
    const { verifier, challenge } = await commit(this.api, at, method, {
      metadata: {
        iss: provider.issuer,
        aud: provider.clientId,
        redirect_uri: providerRedirectUri
      },
      ...(linkWalletIds ? { purpose: GeneratedAuthPurpose.Link } : {})
    });
    requireCurrent();
    const signerCredentialId = await signer.credentialId();
    requireCurrent();
    const nonce = generateOidcNonce();
    const state = encodeOidcState({
      nonce,
      scope: this.projectId,
      ...(omsRelayReturnUri ? { redirect_uri: omsRelayReturnUri } : {})
    });

    this.store.save({
      verifier,
      nonce,
      authMode,
      ...(isOAuth2 ? { identityType: 'oauth2' as const } : {}),
      ...(linkWalletIds ? { linkWalletIds } : {}),
      ...providerNames(provider.issuer, provider),
      walletType: options.walletType,
      walletSelection: options.walletSelection,
      sessionLifetimeSeconds: options.sessionLifetimeSeconds,
      signerCredentialId,
      signerKeyType: signer.signingAlgorithm,
      expectedCallbackUri: omsRelayReturnUri ?? providerRedirectUri,
      issuer: provider.issuer,
      projectId: this.projectId
    });

    // Only Google takes a login hint.
    const hinted = builtInProvider(provider.issuer)?.provider === 'google';
    const authorizationUrl = buildOidcAuthorizationUrl({
      authorizationUrl: provider.authorizationUrl,
      clientId: provider.clientId,
      redirectUri: providerRedirectUri,
      scopes: [...(provider.scopes ?? [])],
      state,
      challenge,
      usePkce: authMode === AuthMode.AuthCodePKCE,
      authorizeParams: redirect.authorizeParams,
      loginHint: hinted ? options.loginHint : undefined
    });
    requireCurrent();

    return { authorizationUrl };
  }

  /**
   * Redeems the provider callback for the pending redirect: undefined, without calling `action`,
   * when the URL is not its callback or the redirect is of the other purpose. The pending redirect is
   * marked consumed before anything that can fail, so it is never redeemed twice, and removed after.
   */
  private async redeem<T>(
    params: CompleteOidcRedirectLinkParams,
    operation: WalletOperation,
    method: string,
    link: boolean,
    action: (pending: PendingOidcRedirectAuth, code: string) => Promise<T>
  ): Promise<T | undefined> {
    const callbackUrl = params.callbackUrl ?? browserCurrentUrl(method, 'callbackUrl');
    const callback = parseOidcCallbackUrl(callbackUrl);
    const hasCallbackParams = !!(callback.code || callback.state || callback.error);
    if (!hasCallbackParams && params.callbackUrl === undefined) return undefined;

    this.store.requireStorage();
    if (!callback.state || (!callback.code && !callback.error)) {
      throw new Error('OIDC callback URL is missing code or state');
    }
    const pending = this.store.load();
    validateState(callback.state, pending);
    if (!matchesRedirectUri(callbackUrl, pending.expectedCallbackUri)) return undefined;
    if ((pending.linkWalletIds !== undefined) !== link) return undefined;
    if (pending.consumed) {
      throw new Error('No pending OIDC redirect auth found');
    }
    this.store.markConsumed(pending);
    try {
      if (params.cleanUrl ?? params.callbackUrl === undefined) {
        const { replaceUrl } = params;
        await replaceCallbackUrl(
          callbackUrl,
          replaceUrl && ((url) => runCallback(operation, () => replaceUrl(url)))
        );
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
      await this.requireSigner(pending, operation);
      return await action(pending, callback.code);
    } finally {
      try {
        this.store.clearConsumed(pending);
      } catch {
        // The result, or the failure, takes precedence over best-effort cleanup.
      }
    }
  }

  /** The key that will sign the answer must be the one the redirect started with. */
  private async requireSigner(
    pending: PendingOidcRedirectAuth,
    operation: WalletOperation
  ): Promise<void> {
    const signer = this.sessions.signer(this.sessions.current.slot);
    const state = await keyState(signer, pending);
    if (state === 'absent') {
      throw new OMSWalletSessionError({ operation, message: 'No active credential' });
    }
    if (state === 'other') {
      throw new OMSWalletSessionError({ operation, message: 'OIDC redirect auth signer mismatch' });
    }
  }
}

/** Refuses parameters that do not apply to the chosen kind of OIDC provider. */
function requireParamsForProvider(params: {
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

function validateState(encodedState: string, pending: PendingOidcRedirectAuth): void {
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

async function replaceCallbackUrl(
  callbackUrl: string,
  replaceUrl?: (url: string) => void | Promise<void>
): Promise<void> {
  const cleanUrl = cleanOidcCallbackUrl(callbackUrl);
  if (replaceUrl) {
    await replaceUrl(cleanUrl);
    return;
  }

  if (typeof window === 'undefined' || !window.history?.replaceState) {
    throw new Error('cleanUrl requires replaceUrl or browser history support');
  }

  window.history.replaceState({}, '', cleanUrl);
}

function browserCurrentUrl(operation: string, requiredParam: string): string {
  if (typeof window === 'undefined') {
    throw new Error(`${operation} requires ${requiredParam} outside a browser`);
  }
  return window.location.href;
}

function browserAssignUrl(): (url: string) => void {
  if (typeof window === 'undefined') {
    throw new Error('signInWithOidcRedirect requires assignUrl outside a browser');
  }
  return (url: string) => window.location.assign(url);
}
