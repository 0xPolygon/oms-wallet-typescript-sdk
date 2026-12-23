import type { OMSWalletOperation } from './operations.js';

import {
  isCredentialGoneCode,
  isCredentialRefusalCode,
  WaasErrorCode
} from './internal/protocol/waasErrors.js';
import { wasRequestSent } from './signedFetch.js';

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

/** The WaaS codes that have their own SDK code whatever the operation. */
const waasCodeErrors: Partial<
  Record<number, { code: OMSWalletRequestErrorCode; retryable: boolean }>
> = {
  [WaasErrorCode.CommitmentConsumed]: { code: 'OMS_AUTH_COMMITMENT_CONSUMED', retryable: false },
  [WaasErrorCode.StepUpRequired]: { code: 'OMS_STEP_UP_REQUIRED', retryable: false },
  [WaasErrorCode.GuardRejected]: { code: 'OMS_GUARD_REJECTED', retryable: false },
  [WaasErrorCode.GuardUnavailable]: { code: 'OMS_GUARD_UNAVAILABLE', retryable: true }
};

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

/** The message prefix of a signer failure: all that is left of it once `fetch` reports it. */
const signerFailurePrefix = 'Credential signer failed: ';
const signerFailureName = 'OMSWalletSignerError';

/** What a non-2xx answer without an attestation document says: its status only, never its body. */
function unattestedResponseMessage(status: number): string {
  const hint = status === 401 || status === 403 ? ` ${publishableKeyHint}` : '';
  return `The wallet service request failed (HTTP ${status}).${hint}`;
}

/** Reads the status back from that message. */
const unattestedResponsePattern =
  /^(?:fetch\(\): )?The wallet service request failed \(HTTP (\d{3})\)/;

/** The failure of a request answered with a non-2xx status by what may not be WaaS. */
export function unattestedResponseError(status: number): Error {
  return new Error(unattestedResponseMessage(status));
}

/** The status of `unattestedResponseError`, also once `fetch` reports it as its cause. */
function unattestedStatus(error: unknown): number | undefined {
  const { message, cause } = (error ?? {}) as { message?: unknown; cause?: unknown };
  for (const text of [message, cause]) {
    const status = typeof text === 'string' && unattestedResponsePattern.exec(text)?.[1];
    if (status) return Number(status);
  }
  return undefined;
}

/** What a credential signer threw, as the failure to read, create or use a key that it is. */
export function signerFailure(cause: unknown): Error {
  const failure = new Error(`${signerFailurePrefix}${errorMessage(cause)}`, { cause });
  failure.name = signerFailureName;
  return failure;
}

/** What a callback of the app's threw is the app's: never read as a WaaS or storage failure. */
export async function runCallback<T>(
  operation: OMSWalletOperation,
  callback: () => T | Promise<T>
): Promise<T> {
  try {
    return await callback();
  } catch (cause) {
    throw new OMSWalletValidationError({ operation, message: errorMessage(cause), cause });
  }
}

/**
 * Whether WaaS may have acted on a request that failed with `error`: no answer, a 5xx, or an answer
 * that is unreadable or not proven to be WaaS's. Anything else is a refusal, also a 4xx that is not
 * WaaS's, which refused the request on its way.
 */
export function isOutcomeUnknown(error: OMSWalletError): boolean {
  if (error.code === 'OMS_ATTESTATION_VERIFICATION_FAILED') return true;
  const unattested = unattestedStatus(error.cause);
  if (unattested !== undefined) return !(unattested >= 400 && unattested < 500);
  const waasCode = error.upstreamError?.service === 'waas' ? Number(error.upstreamError.code) : NaN;
  return !(waasCode >= 0) || (error.status ?? 0) >= 500;
}

/**
 * Runs a request that creates a wallet or grants access to one, so must not be repeated blindly. Once
 * it may have left, any failure but a refusal by WaaS fails as `OMS_WALLET_OUTCOME_UNCONFIRMED` with
 * `message`, which says how to find out. `PreconditionFailed` (7206) is no refusal: WaaS stores a
 * wallet before it grants access to it, and that grant can fail with 7206. An answer that fails
 * attestation keeps `OMS_ATTESTATION_VERIFICATION_FAILED`. `send` passes the signal
 * to the request, and reads the answer.
 */
export async function unconfirmedUnlessRefused<T>(
  operation: OMSWalletOperation,
  message: string,
  send: (signal: AbortSignal) => Promise<T>
): Promise<T> {
  const { signal } = new AbortController();
  try {
    return await send(signal);
  } catch (error) {
    const failure = toOMSWalletError(error, operation);
    const mayHaveHappened =
      wasRequestSent(signal) &&
      failure.code !== 'OMS_ATTESTATION_VERIFICATION_FAILED' &&
      (generatedCodeFromError(error) === WaasErrorCode.PreconditionFailed ||
        isOutcomeUnknown(failure));
    if (!mayHaveHappened) throw error;
    const unconfirmed = new Error(message, { cause: error });
    unconfirmed.name = walletOutcomeUnconfirmedErrorName;
    throw unconfirmed;
  }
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

  const signerMessage = signerFailureMessage(error);
  if (signerMessage !== undefined) {
    return new OMSWalletStorageError({ operation, cause: error, message: signerMessage });
  }

  const unattested = unattestedStatus(error);
  if (unattested !== undefined) {
    return new OMSWalletRequestError({
      operation,
      status: unattested,
      retryable: unattested === 429 || unattested >= 500,
      cause: error,
      message: unattestedResponseMessage(unattested)
    });
  }

  const message = requestMessage(error, upstreamError);
  // What an error keeps of the upstream failure, unless its branch says otherwise.
  const failure = { operation, upstreamError, cause: error, message };

  if (name === 'AddressAlreadyImported' || generatedCode === WaasErrorCode.AddressAlreadyImported) {
    return new OMSWalletRequestError({
      ...failure,
      code: 'OMS_WALLET_ADDRESS_ALREADY_IMPORTED',
      status: 409,
      retryable: false
    });
  }

  if (name === walletOutcomeUnconfirmedErrorName) {
    const { cause } = error as Error;
    const unattested = unattestedStatus(cause);
    const upstream =
      unattested === undefined ? upstreamErrorFromError(cause, upstreamService) : undefined;
    return new OMSWalletRequestError({
      code: 'OMS_WALLET_OUTCOME_UNCONFIRMED',
      operation,
      status: unattested ?? upstream?.status,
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
      ...failure,
      code: incorrect ? 'OMS_CODE_INCORRECT' : 'OMS_CODE_EXPIRED',
      status,
      retryable: false,
      message: incorrect
        ? 'The code is incorrect. Check it and try again.'
        : `This code can no longer be used. Call ${emailStart} to send a new one.`
    });
  }

  if (
    (operation === 'wallet.importWallet' || operation === 'wallet.importEncryptedWallet') &&
    (name === 'InvalidRequest' || generatedCode === WaasErrorCode.InvalidRequest)
  ) {
    return new OMSWalletValidationError(failure);
  }

  const waasCode = name === 'CommitmentConsumed' ? WaasErrorCode.CommitmentConsumed : generatedCode;
  const ownCode = waasCode === undefined ? undefined : waasCodeErrors[waasCode];
  if (ownCode) {
    return new OMSWalletRequestError({ ...failure, ...ownCode, status });
  }

  if (name === 'WebrpcBadResponse' && !isHttpStatus(status)) {
    return new OMSWalletResponseError({ ...failure, status });
  }

  if (isHttpStatus(status) && name?.startsWith('Webrpc') && name !== 'WebrpcRequestFailed') {
    return new OMSWalletRequestError({
      ...failure,
      code: 'OMS_HTTP_ERROR',
      status,
      retryable: status >= 500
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
    ...failure,
    status,
    // `PreconditionFailed` after the SDK's own resends: a nonce or account conflict that a later
    // attempt can clear.
    retryable:
      name === 'WebrpcRequestFailed' ||
      status === undefined ||
      status >= 500 ||
      generatedCode === WaasErrorCode.PreconditionFailed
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
  return !isOMSWalletError(error) && generatedCodeFromError(error) === WaasErrorCode.Unauthorized;
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function signerFailureMessage(error: unknown): string | undefined {
  if (error instanceof Error && error.name === signerFailureName) return error.message;
  const cause = (error as { cause?: unknown } | undefined)?.cause;
  const prefix = `fetch(): ${signerFailurePrefix}`;
  return typeof cause === 'string' && cause.startsWith(prefix)
    ? cause.slice('fetch(): '.length)
    : undefined;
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
