import type { OMSWalletOperation } from './operations.js';

import {
  isCredentialGoneCode,
  isCredentialRefusalCode,
  WaasErrorCode
} from './internal/protocol/waasErrors.js';

export const attestationVerificationErrorPrefix = 'WaaS attestation verification failed: ';

export type OMSWalletErrorCode =
  | 'OMS_HTTP_ERROR'
  | 'OMS_INVALID_RESPONSE'
  | 'OMS_REQUEST_FAILED'
  | 'OMS_AUTH_COMMITMENT_CONSUMED'
  | 'OMS_WALLET_ADDRESS_ALREADY_IMPORTED'
  | 'OMS_WALLET_OUTCOME_UNCONFIRMED'
  | 'OMS_STEP_UP_REQUIRED'
  | 'OMS_GUARD_REJECTED'
  | 'OMS_GUARD_UNAVAILABLE'
  | 'OMS_ATTESTATION_VERIFICATION_FAILED'
  | 'OMS_SESSION_MISSING'
  | 'OMS_SESSION_EXPIRED'
  | 'OMS_GUEST_WALLET_UNREACHABLE'
  | 'OMS_WALLET_SELECTION_STALE'
  | 'OMS_WALLET_SELECTION_UNAVAILABLE'
  | 'OMS_WALLET_SELECTION_IN_FLIGHT'
  | 'OMS_TRANSACTION_EXECUTION_UNCONFIRMED'
  | 'OMS_TRANSACTION_STATUS_LOOKUP_FAILED'
  | 'OMS_CODE_INCORRECT'
  | 'OMS_CODE_EXPIRED'
  | 'OMS_SIGN_IN_CANCELLED'
  | 'OMS_VALIDATION_ERROR'
  | 'OMS_FEE_OPTION_NOT_SELECTED'
  | 'OMS_STORAGE_ERROR';

export interface OMSWalletUpstreamError {
  service: 'waas' | 'indexer';
  name?: string;
  /** Upstream error code. Numeric WebRPC codes are stringified, for example `'7313'`. */
  code?: string;
  message?: string;
  /** The service's reason for this error, when it gives one, for example why a request was invalid. */
  cause?: string;
  status?: number;
}

export interface OMSWalletErrorParams<Code extends OMSWalletErrorCode = OMSWalletErrorCode> {
  code: Code;
  message: string;
  operation?: string;
  status?: number;
  txnId?: string;
  retryable?: boolean;
  upstreamError?: OMSWalletUpstreamError;
  cause?: unknown;
}

export abstract class OMSWalletError extends Error {
  readonly code: OMSWalletErrorCode;
  readonly operation?: string;
  readonly status?: number;
  readonly txnId?: string;
  readonly retryable?: boolean;
  readonly upstreamError?: OMSWalletUpstreamError;

  protected constructor(params: OMSWalletErrorParams) {
    super(params.message);
    this.name = 'OMSWalletError';
    this.code = params.code;
    this.operation = params.operation;
    this.status = params.status;
    this.txnId = params.txnId;
    this.retryable = params.retryable;
    this.upstreamError = params.upstreamError;
    if (params.cause !== undefined) {
      this.cause = params.cause;
    }
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

type OMSWalletSessionErrorCode =
  | 'OMS_SESSION_MISSING'
  | 'OMS_SESSION_EXPIRED'
  | 'OMS_GUEST_WALLET_UNREACHABLE'
  | 'OMS_SIGN_IN_CANCELLED';
type OMSWalletRequestErrorCode =
  | 'OMS_HTTP_ERROR'
  | 'OMS_REQUEST_FAILED'
  | 'OMS_AUTH_COMMITMENT_CONSUMED'
  | 'OMS_WALLET_ADDRESS_ALREADY_IMPORTED'
  | 'OMS_WALLET_OUTCOME_UNCONFIRMED'
  | 'OMS_STEP_UP_REQUIRED'
  | 'OMS_GUARD_REJECTED'
  | 'OMS_GUARD_UNAVAILABLE'
  | 'OMS_CODE_INCORRECT'
  | 'OMS_CODE_EXPIRED';
type OMSWalletResponseErrorCode = 'OMS_INVALID_RESPONSE' | 'OMS_ATTESTATION_VERIFICATION_FAILED';
type OMSWalletTransactionErrorCode =
  'OMS_TRANSACTION_EXECUTION_UNCONFIRMED' | 'OMS_TRANSACTION_STATUS_LOOKUP_FAILED';
type OMSWalletSelectionErrorCode =
  | 'OMS_WALLET_SELECTION_STALE'
  | 'OMS_WALLET_SELECTION_UNAVAILABLE'
  | 'OMS_WALLET_SELECTION_IN_FLIGHT';
type OMSWalletValidationErrorCode = 'OMS_VALIDATION_ERROR' | 'OMS_FEE_OPTION_NOT_SELECTED';
type OMSWalletStorageErrorCode = 'OMS_STORAGE_ERROR';

export class OMSWalletSessionError extends OMSWalletError {
  constructor(
    params: Omit<OMSWalletErrorParams<OMSWalletSessionErrorCode>, 'code'> & {
      code?: OMSWalletSessionErrorCode;
    }
  ) {
    super({ ...params, code: params.code ?? 'OMS_SESSION_MISSING' });
    this.name = 'OMSWalletSessionError';
  }
}

export class OMSWalletRequestError extends OMSWalletError {
  constructor(
    params: Omit<OMSWalletErrorParams<OMSWalletRequestErrorCode>, 'code'> & {
      code?: OMSWalletRequestErrorCode;
    }
  ) {
    super({ ...params, code: params.code ?? 'OMS_REQUEST_FAILED' });
    this.name = 'OMSWalletRequestError';
  }
}

export class OMSWalletResponseError extends OMSWalletError {
  constructor(
    params: Omit<OMSWalletErrorParams<OMSWalletResponseErrorCode>, 'code'> & {
      code?: OMSWalletResponseErrorCode;
    }
  ) {
    super({ ...params, code: params.code ?? 'OMS_INVALID_RESPONSE' });
    this.name = 'OMSWalletResponseError';
  }
}

export class OMSWalletTransactionError extends OMSWalletError {
  constructor(
    params: Omit<OMSWalletErrorParams<OMSWalletTransactionErrorCode>, 'code'> & {
      code?: OMSWalletTransactionErrorCode;
    }
  ) {
    super({ ...params, code: params.code ?? 'OMS_TRANSACTION_STATUS_LOOKUP_FAILED' });
    this.name = 'OMSWalletTransactionError';
  }
}

export class OMSWalletSelectionError extends OMSWalletError {
  constructor(params: OMSWalletErrorParams<OMSWalletSelectionErrorCode>) {
    super(params);
    this.name = 'OMSWalletSelectionError';
  }
}

export class OMSWalletValidationError extends OMSWalletError {
  constructor(
    params: Omit<OMSWalletErrorParams<OMSWalletValidationErrorCode>, 'code'> & {
      code?: OMSWalletValidationErrorCode;
    }
  ) {
    super({ ...params, code: params.code ?? 'OMS_VALIDATION_ERROR' });
    this.name = 'OMSWalletValidationError';
  }
}

export class OMSWalletStorageError extends OMSWalletError {
  constructor(
    params: Omit<OMSWalletErrorParams<OMSWalletStorageErrorCode>, 'code'> & {
      code?: OMSWalletStorageErrorCode;
    }
  ) {
    super({ ...params, code: params.code ?? 'OMS_STORAGE_ERROR' });
    this.name = 'OMSWalletStorageError';
  }
}

/** Appended where the publishable key, or the page's origin, may be what was refused. */
export const publishableKeyHint =
  'Check the publishable key and, for web apps, that this origin is in its allowed origins in the OMS Dashboard.';

/** The message of an active-session failure. */
export const noSessionMessage =
  'No active wallet session. Sign in first with startEmailAuth or signInAsGuest.';

/**
 * `message` with `publishableKeyHint` when a request was answered 401 for anything but the
 * credential or session.
 */
export function withKeyHint(message: string, status?: number, code?: number): string {
  if (status !== 401 || (code !== undefined && isCredentialRefusalCode(code))) return message;
  return `${message.replace(/\.$/, '')}. ${publishableKeyHint}`;
}

export function unreadableResponseMessage(status: number | undefined): string {
  return `Unreadable response from the wallet service (HTTP ${status}). If this repeats, check the publishable key.`;
}

/**
 * The message of a failed request: the service's generic message with its reason, when it gave one,
 * and what to check.
 */
function requestMessage(error: unknown, upstreamError: OMSWalletUpstreamError | undefined): string {
  const status = statusFromError(error);
  if (error instanceof Error && error.name === 'WebrpcBadResponse' && (status ?? 0) >= 500) {
    return unreadableResponseMessage(status);
  }
  const reason = upstreamError?.cause;
  return withKeyHint(
    reason ? `${errorMessage(error)}: ${reason}` : errorMessage(error),
    status,
    generatedCodeFromError(error)
  );
}

const walletOutcomeUnconfirmedErrorName = 'WalletOutcomeUnconfirmed';

/**
 * Rethrows a `PreconditionFailed` (7206) answer to `CreateWallet`, `ClaimWallet` or `ImportWallet`
 * as an unconfirmed outcome: WaaS stores the wallet before it grants the caller access, and that
 * grant can fail with 7206, so the wallet may exist.
 */
export function walletOutcomeUnconfirmed(error: unknown, action: string): unknown {
  if (isOMSWalletError(error) || generatedCodeFromError(error) !== 7206) return error;
  const unconfirmed = new Error(
    `WaaS may have ${action} the wallet; list the account's wallets before trying again`,
    { cause: error }
  );
  unconfirmed.name = walletOutcomeUnconfirmedErrorName;
  return unconfirmed;
}

export function isOMSWalletError(error: unknown): error is OMSWalletError {
  return error instanceof OMSWalletError;
}

export function toOMSWalletError(
  error: unknown,
  operation: OMSWalletOperation,
  upstreamService: OMSWalletUpstreamError['service'] = 'waas'
): OMSWalletError {
  if (isOMSWalletError(error)) {
    return error;
  }

  const status = statusFromError(error);
  const name = error instanceof Error ? error.name : undefined;
  const generatedCode = generatedCodeFromError(error);
  const upstreamError = upstreamErrorFromError(error, upstreamService);
  const attestationErrorMessage = attestationVerificationMessage(error);

  if (name === 'OMSWalletInvalidResponseError') {
    return new OMSWalletResponseError({
      operation,
      cause: error,
      message: errorMessage(error)
    });
  }

  if (attestationErrorMessage !== undefined) {
    return new OMSWalletResponseError({
      code: 'OMS_ATTESTATION_VERIFICATION_FAILED',
      operation,
      retryable: false,
      cause: error,
      message: attestationErrorMessage
    });
  }

  const message = requestMessage(error, upstreamError);

  if (name === 'AddressAlreadyImported' || generatedCode === 7313) {
    return new OMSWalletRequestError({
      code: 'OMS_WALLET_ADDRESS_ALREADY_IMPORTED',
      operation,
      status: 409,
      retryable: false,
      upstreamError,
      cause: error,
      message
    });
  }

  if (name === walletOutcomeUnconfirmedErrorName) {
    const upstream = upstreamErrorFromError((error as Error).cause, upstreamService);
    return new OMSWalletRequestError({
      code: 'OMS_WALLET_OUTCOME_UNCONFIRMED',
      operation,
      status: upstream?.status,
      retryable: false,
      upstreamError: upstream,
      cause: error,
      message: errorMessage(error)
    });
  }

  const emailStart =
    operation === 'wallet.completeEmailAuth'
      ? 'startEmailAuth'
      : operation === 'wallet.completeEmailLink'
        ? 'startEmailLink'
        : undefined;
  const incorrect = generatedCode === WaasErrorCode.AnswerIncorrect;
  if (
    emailStart &&
    (incorrect ||
      generatedCode === WaasErrorCode.ChallengeExpired ||
      generatedCode === WaasErrorCode.TooManyAttempts)
  ) {
    return new OMSWalletRequestError({
      code: incorrect ? 'OMS_CODE_INCORRECT' : 'OMS_CODE_EXPIRED',
      operation,
      status,
      retryable: false,
      upstreamError,
      cause: error,
      message: incorrect
        ? 'The code is incorrect. Check it and try again.'
        : `This code can no longer be used. Call ${emailStart} to send a new one.`
    });
  }

  if (generatedCode === 7209) {
    return new OMSWalletRequestError({
      code: 'OMS_STEP_UP_REQUIRED',
      operation,
      status,
      retryable: false,
      upstreamError,
      cause: error,
      message
    });
  }

  if (generatedCode === 7315 || generatedCode === 7316) {
    return new OMSWalletRequestError({
      code: generatedCode === 7315 ? 'OMS_GUARD_REJECTED' : 'OMS_GUARD_UNAVAILABLE',
      operation,
      status,
      retryable: generatedCode === 7316,
      upstreamError,
      cause: error,
      message
    });
  }

  if (
    (operation === 'wallet.importWallet' || operation === 'wallet.importEncryptedWallet') &&
    (name === 'InvalidRequest' || generatedCode === 7200)
  ) {
    return new OMSWalletValidationError({
      operation,
      upstreamError,
      cause: error,
      message
    });
  }

  if (name === 'CommitmentConsumed' || generatedCode === 7008) {
    return new OMSWalletRequestError({
      code: 'OMS_AUTH_COMMITMENT_CONSUMED',
      operation,
      status,
      retryable: false,
      upstreamError,
      cause: error,
      message
    });
  }

  if (name === 'WebrpcBadResponse') {
    if (isHttpStatus(status)) {
      return new OMSWalletRequestError({
        code: 'OMS_HTTP_ERROR',
        operation,
        status,
        retryable: status >= 500,
        upstreamError,
        cause: error,
        message
      });
    }

    return new OMSWalletResponseError({
      operation,
      status,
      upstreamError,
      cause: error,
      message
    });
  }

  if (isHttpStatus(status) && name?.startsWith('Webrpc') && name !== 'WebrpcRequestFailed') {
    return new OMSWalletRequestError({
      code: 'OMS_HTTP_ERROR',
      operation,
      status,
      retryable: status >= 500,
      upstreamError,
      cause: error,
      message
    });
  }

  if (!name?.startsWith('Webrpc') && status === undefined) {
    return new OMSWalletValidationError({
      operation,
      cause: error,
      message
    });
  }

  return new OMSWalletRequestError({
    operation,
    status,
    // 7206 after the SDK's own resends: a nonce or account conflict that a later attempt can clear.
    retryable:
      name === 'WebrpcRequestFailed' ||
      status === undefined ||
      status >= 500 ||
      generatedCode === 7206,
    upstreamError,
    cause: error,
    message
  });
}

/**
 * Whether WaaS rejected the calling credential as gone: `KeyNotFound` (7202) or `KeyExpired` (7203).
 * Checks a raw generated error and an SDK error that carries it as `upstreamError`.
 */
export function isCredentialEndedError(error: unknown): boolean {
  if (isOMSWalletError(error)) {
    return (
      error.upstreamError?.service === 'waas' &&
      isCredentialGoneCode(Number(error.upstreamError.code))
    );
  }
  const code = generatedCodeFromError(error);
  return code !== undefined && isCredentialGoneCode(code);
}

/**
 * Whether a raw generated WaaS error is `Unauthorized` (7207). Matched by code only: the API gateway
 * also returns errors named `Unauthorized` (code 1000).
 */
export function isUnauthorizedError(error: unknown): boolean {
  return !isOMSWalletError(error) && generatedCodeFromError(error) === 7207;
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function attestationVerificationMessage(error: unknown): string | undefined {
  if (error instanceof Error && error.name === 'OMSWalletAttestationVerificationError') {
    return error.message.replace(attestationVerificationErrorPrefix, '');
  }
  const cause = (error as { cause?: unknown } | undefined)?.cause;
  if (typeof cause !== 'string') return undefined;
  const prefixIndex = cause.indexOf(attestationVerificationErrorPrefix);
  return prefixIndex === -1
    ? undefined
    : cause.slice(prefixIndex + attestationVerificationErrorPrefix.length);
}

function statusFromError(error: unknown): number | undefined {
  const status = (error as { status?: unknown } | undefined)?.status;
  const code = generatedCodeFromError(error);
  const name = error instanceof Error ? error.name : undefined;
  if (name === 'WebrpcRequestFailed' && code === -1 && status === 400) {
    return undefined;
  }
  return typeof status === 'number' ? status : undefined;
}

function generatedCodeFromError(error: unknown): number | undefined {
  const code = (error as { code?: unknown } | undefined)?.code;
  return typeof code === 'number' ? code : undefined;
}

function isHttpStatus(status: number | undefined): status is number {
  return status !== undefined && status >= 400;
}

function upstreamErrorFromError(
  error: unknown,
  service: OMSWalletUpstreamError['service']
): OMSWalletUpstreamError | undefined {
  const name = error instanceof Error ? error.name : undefined;
  const code = generatedCodeFromError(error);
  const status = statusFromError(error);

  if (!name?.startsWith('Webrpc') && code === undefined && status === undefined) {
    return undefined;
  }

  return {
    service,
    name,
    code: code === undefined ? undefined : String(code),
    message: errorMessage(error),
    cause: code !== undefined && code >= 0 ? upstreamCause(error) : undefined,
    status
  };
}

/**
 * The reason a service error carries in `cause` alongside its generic message. Only errors the
 * service sent (code 0 and up) qualify: the client's own transport errors (negative codes) put
 * local details there, such as the raw body of a response it could not parse.
 */
function upstreamCause(error: unknown): string | undefined {
  const cause = (error as { cause?: unknown } | undefined)?.cause;
  return typeof cause === 'string' && cause.length > 0 ? cause : undefined;
}
