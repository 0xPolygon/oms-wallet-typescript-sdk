import type { CredentialSigner } from '../credentialSigner.js';
import type { CommitVerifierRequest, CompleteAuthResponse } from '../generated/waas.gen.js';
import type { WalletOperation } from '../operations.js';
import type { OidcAuthMode } from '../types/waas.js';
import type { OMSWalletSessionAuth } from '../wallet.js';
import type { WaasApi } from './api.js';
import type { CompleteAuthSent, KeySlot, LinkedSignIn, SignIn, State } from './state.js';

import { AuthMode as GeneratedAuthMode, IdentityType } from '../generated/waas.gen.js';
import { OmsRelayOidcProviders, resolveOidcProviderConfig } from '../oidc.js';
import { invalidResponseError } from '../utils/invalidResponse.js';
import { toGeneratedAuthMode } from '../utils/waasTypes.js';
import { DEFAULT_SESSION_LIFETIME_SECONDS, MAX_SESSION_LIFETIME_SECONDS } from '../wallet.js';
import { lifetimeCap } from './state.js';

/**
 * What differs between the ways of signing in or linking an account. Each commits a verifier with
 * WaaS, then sends the answer that proves the identity.
 */
export interface Method {
  readonly identityType: IdentityType;
  readonly authMode: GeneratedAuthMode;
  /** What the session records about who signed in; throws for a response the method refuses. */
  describe(who: LinkedSignIn): OMSWalletSessionAuth;
}

export function emailMethod(email: string): Method {
  return {
    identityType: IdentityType.Email,
    authMode: GeneratedAuthMode.OTP,
    describe: (who) => ({ type: 'email', email: who.email ?? email })
  };
}

export function idTokenMethod(given: {
  issuer: string;
  provider?: string;
  providerLabel?: string;
}): Method {
  return {
    identityType: IdentityType.OIDC,
    authMode: GeneratedAuthMode.IDToken,
    describe: (who) => {
      const issuer = who.identity.iss || given.issuer;
      return {
        type: 'oidc',
        flow: 'id-token',
        issuer,
        ...providerNames(issuer, given),
        email: who.email
      };
    }
  };
}

/** `given` is the provider the redirect was started with, or the pending redirect it saved. */
export function redirectMethod(given: {
  identityType?: 'oauth2';
  authMode: OidcAuthMode;
  issuer: string;
  provider?: string;
  providerLabel?: string;
}): Method {
  const isOAuth2 = given.identityType === 'oauth2';
  return {
    identityType: isOAuth2 ? IdentityType.OAuth2 : IdentityType.OIDC,
    authMode: toGeneratedAuthMode(given.authMode),
    describe: (who) => {
      const issuer = who.identity.iss || given.issuer;
      if (isOAuth2) {
        const { provider, providerLabel } = given;
        return { type: 'oauth2', issuer, provider, providerLabel, email: who.email };
      }
      return {
        type: 'oidc',
        flow: 'redirect',
        issuer,
        ...providerNames(issuer, given),
        email: who.email
      };
    }
  };
}

export const guestMethod: Method = {
  identityType: IdentityType.Device,
  authMode: GeneratedAuthMode.Device,
  describe: (who) => {
    if (who.identity?.type !== IdentityType.Device) {
      throw invalidResponseError('Guest sign-in returned a non-device identity');
    }
    return { type: 'guest', email: undefined };
  }
};

/** The provider's names as given, or the SDK's own for its Google and Apple issuers. */
export function providerNames(
  issuer: string,
  given: { provider?: string; providerLabel?: string }
): { provider: string | undefined; providerLabel: string | undefined } {
  const builtIn = builtInProvider(issuer);
  return {
    provider: given.provider ?? builtIn?.provider,
    providerLabel: given.providerLabel ?? builtIn?.providerLabel
  };
}

/** The SDK's own Google or Apple configuration, when `issuer` is theirs. */
export function builtInProvider(issuer: string) {
  return Object.values(OmsRelayOidcProviders)
    .map(resolveOidcProviderConfig)
    .find((config) => config.issuer === issuer);
}

/** Commits a verifier with WaaS for `method`. */
export function commit(
  api: WaasApi,
  at: State,
  { identityType, authMode }: Pick<Method, 'identityType' | 'authMode'>,
  request: Pick<CommitVerifierRequest, 'metadata' | 'handle' | 'purpose'>
) {
  return api.auth(at).commitVerifier({ identityType, authMode, ...request });
}

/** Sends the answer to a committed verifier, which signs the request's key in. */
export async function prove(
  api: WaasApi,
  signer: CredentialSigner,
  at: State,
  method: Method,
  { verifier, answer }: { verifier: string; answer: string },
  lifetimeSeconds: number
): Promise<{ response: CompleteAuthResponse; sent: CompleteAuthSent; auth: OMSWalletSessionAuth }> {
  const signerCredentialId = await signer.credentialId();
  const sentAt = Date.now();
  const response = await api.auth(at).completeAuth({
    identityType: method.identityType,
    authMode: method.authMode,
    verifier,
    answer,
    lifetime: lifetimeSeconds
  });
  const sent = { sentAt, lifetimeSeconds, signerCredentialId };
  return { response, sent, auth: method.describe(response) };
}

/** What a sign-in with `response`, signed by `signer`, makes the session. */
export function signInOf(
  signer: CredentialSigner,
  slot: KeySlot,
  response: Pick<CompleteAuthResponse, 'credential'>,
  sent: CompleteAuthSent,
  auth: OMSWalletSessionAuth
): SignIn {
  const { expiresAt } = response.credential;
  const expiryCeiling = lifetimeCap(expiresAt, sent);
  return {
    expiresAt,
    auth,
    signerCredentialId: sent.signerCredentialId,
    signerKeyType: signer.signingAlgorithm,
    ...(expiryCeiling ? { expiryCeiling } : {}),
    ...(slot === 'guest' ? { signerSlot: 'guest' as const } : {})
  };
}

/** The session lifetime a sign-in asks for, checked before it changes anything. */
export function sessionLifetime(value: number | undefined, operation: WalletOperation): number {
  const lifetime = value ?? DEFAULT_SESSION_LIFETIME_SECONDS;
  if (!Number.isInteger(lifetime) || lifetime < 1 || lifetime > MAX_SESSION_LIFETIME_SECONDS) {
    throw new Error(
      `${operation} requires sessionLifetimeSeconds to be an integer between 1 and ${MAX_SESSION_LIFETIME_SECONDS}`
    );
  }
  return lifetime;
}

/**
 * Whether an answer's failure may have used up its verifier, so a retry must start again: the
 * verifier was already used, or the response is unverifiable and may have used it.
 */
export function isVerifierSpent(code: string): boolean {
  return code === 'OMS_AUTH_COMMITMENT_CONSUMED' || code === 'OMS_ATTESTATION_VERIFICATION_FAILED';
}
