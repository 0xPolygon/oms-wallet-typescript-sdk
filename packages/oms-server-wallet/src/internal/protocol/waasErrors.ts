// DO NOT EDIT. Copied from packages/oms-wallet-protocol/src/waasErrors.ts by
// `pnpm --filter oms-wallet-protocol sync`; edit the source there and run it again.

/** WebRPC error codes WaaS returns that the SDKs act on. */
export const WaasErrorCode = Object.freeze({
  AnswerIncorrect: 7003,
  ChallengeExpired: 7004,
  TooManyAttempts: 7005,
  CommitmentConsumed: 7008,
  DataIntegrityError: 7103,
  InvalidRequest: 7200,
  InvalidSignature: 7201,
  KeyNotFound: 7202,
  KeyExpired: 7203,
  UsageLimitExceeded: 7205,
  PreconditionFailed: 7206,
  Unauthorized: 7207,
  StepUpRequired: 7209,
  WalletNotFound: 7300,
  AccountNotFound: 7301,
  UnsupportedNetwork: 7304,
  UnsupportedTransactionMode: 7305,
  TransactionFailed: 7306,
  WalletProviderError: 7307,
  TransactionNotFound: 7308,
  TransactionExpired: 7309,
  InvalidFeeOption: 7310,
  TransactionBroadcastFailed: 7311,
  AddressAlreadyImported: 7313,
  TransactionSimulationFailed: 7314,
  GuardRejected: 7315,
  GuardUnavailable: 7316
} as const);

/** Whether WaaS rejected the calling credential as gone: `KeyNotFound` or `KeyExpired`. */
export function isCredentialGoneCode(code: number): boolean {
  return code === WaasErrorCode.KeyNotFound || code === WaasErrorCode.KeyExpired;
}

/** Whether WaaS found no wallet, or no account of the caller on it: `WalletNotFound` or `AccountNotFound`. */
export function isWalletNotFoundCode(code: number): boolean {
  return code === WaasErrorCode.WalletNotFound || code === WaasErrorCode.AccountNotFound;
}

/**
 * Whether WaaS refused the credential or session itself (7201-7207, `StepUpRequired`), not the key
 * that routed the request.
 */
export function isCredentialRefusalCode(code: number): boolean {
  return (
    (code >= WaasErrorCode.InvalidSignature && code <= WaasErrorCode.Unauthorized) ||
    code === WaasErrorCode.StepUpRequired
  );
}
