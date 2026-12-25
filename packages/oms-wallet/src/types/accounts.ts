import type { CustomOidcProviderConfig, OmsRelayOidcProvider } from '../oidc.js';

/**
 * An identity the wallet service authenticates: an email, an OIDC or OAuth 2.0 subject, or a device
 * key.
 */
export interface OMSWalletIdentity {
  /** `email`, `oidc`, `oauth2`, `device`, or another type a newer wallet service reports. */
  readonly type: string;
  /** The issuer of an `oidc` or `oauth2` identity. */
  readonly issuer?: string;
  readonly subject: string;
}

/** An identity linked to a wallet. Every linked identity has full owner rights on it. */
export interface LinkedAccount {
  readonly identity: OMSWalletIdentity;
  readonly walletId: string;
  readonly email?: string;
  /**
   * When the identity was linked; the wallet service reports the zero time for accounts older than
   * the field.
   */
  readonly linkedAt: string;
  /** Whether this is the signed-in identity. */
  readonly isCaller: boolean;
}

export interface StartEmailLinkParams {
  email: string;
}

export interface CompleteEmailLinkParams {
  code: string;
}

export interface LinkOidcIdTokenParams {
  idToken: string;
  issuer: string;
  audience: string;
}

export type StartOidcRedirectLinkParams = { loginHint?: string } & (
  | { provider: OmsRelayOidcProvider; omsRelayReturnUri?: string; authorizeParams?: never }
  | {
      provider: CustomOidcProviderConfig;
      omsRelayReturnUri?: never;
      authorizeParams?: Record<string, string>;
    }
);

export interface CompleteOidcRedirectLinkParams {
  callbackUrl?: string;
  cleanUrl?: boolean;
  replaceUrl?: (url: string) => void;
}

export interface UnlinkAccountParams {
  identity: OMSWalletIdentity;
}
