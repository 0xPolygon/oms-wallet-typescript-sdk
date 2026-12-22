export const Constants = {
  sessionStorageKey: 'omsWallet_session',
  guestStorageKey: 'omsWallet_guest',
  redirectAuthStorageKey: 'omsWallet_oidc_redirect_auth'
} as const;

/**
 * The storage keys of one project's session on one wallet API origin. Scoping them keeps the
 * sessions of several projects, or environments, on one origin apart.
 */
export function sessionStorageKeys(projectId: string, walletApiUrl: string) {
  const scope = `${projectId}@${new URL(walletApiUrl).origin}`;
  return {
    /** The session scope these keys belong to. */
    scope,
    session: `${Constants.sessionStorageKey}:${scope}`,
    redirectAuth: `${Constants.redirectAuthStorageKey}:${scope}`,
    /** The guest's wallet IDs; the guest key itself is the signer's. */
    guest: `${Constants.guestStorageKey}:${scope}`,
    /** The IndexedDB record of the default WebCrypto signing key. */
    webCryptoCredential: `webcrypto-p256:${scope}`,
    /** The IndexedDB record of the default guest key, which sign-in and sign-out leave alone. */
    webCryptoGuestCredential: `webcrypto-p256-guest:${scope}`
  };
}

export type SessionStorageKeys = ReturnType<typeof sessionStorageKeys>;
