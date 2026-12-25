import type { OMSWalletError } from '../errors.js';
import type { OMSWalletOperation } from '../operations.js';

import { OMSWalletTransactionError, toOMSWalletError } from '../errors.js';
import { wasRequestSent } from '../signedFetch.js';

/**
 * WaaS codes with which an Execute is refused before anything is submitted, on every network: the
 * credential middleware's refusals (7201, 7202, 7203, 7205, 7206, 7207), and InvalidRequest (7200),
 * TransactionNotFound (7308), InvalidFeeOption (7310), GuardRejected (7315) and GuardUnavailable
 * (7316), which WaaS raises only before it claims the transaction as pending. After the claim WaaS
 * answers only TransactionBroadcastFailed (7311) or, for EVM, TransactionSimulationFailed (7314).
 * TransactionExpired (7309) is left out: WaaS also returns it for a transaction an earlier Execute
 * already claimed.
 */
const EXECUTE_REFUSED_BEFORE_SUBMISSION_CODES: ReadonlySet<string> = new Set([
  '7200',
  '7201',
  '7202',
  '7203',
  '7205',
  '7206',
  '7207',
  '7308',
  '7310',
  '7315',
  '7316'
]);

/** Waits before each resend of an unconfirmed Execute; all fit well inside WaaS's 30-minute window. */
const RESEND_BACKOFF_MS = [1000, 2000, 4000];

/**
 * Sends `Execute` for `txnId` and resends it, with the same `txnId`, while its outcome is unknown: no
 * WaaS answer (transport failure or timeout), TransactionBroadcastFailed (7311), or a 5xx. WaaS never
 * executes one `txnId` twice. A first answer that refuses the transaction before submission, or
 * TransactionSimulationFailed (7314), is thrown as it is; any other end is
 * `OMS_TRANSACTION_EXECUTION_UNCONFIRMED` with `txnId`.
 */
export async function executeWithResends<T>(params: {
  txnId: string;
  operation: OMSWalletOperation;
  /** Sends one Execute. `signal` only records whether the request reached `fetch`. */
  send: (signal: AbortSignal) => Promise<T>;
  delay: (ms: number) => Promise<void>;
  /** Checked before each resend; `false` stops, leaving the outcome unconfirmed. */
  mayResend?: () => boolean;
  /** For a sent first attempt: an error to throw as it is instead of classifying `sdkError`. */
  firstAttemptError?: (error: unknown, sdkError: OMSWalletError) => unknown;
}): Promise<T> {
  let lastUnconfirmed: OMSWalletError | undefined;
  for (let attempt = 0; attempt <= RESEND_BACKOFF_MS.length; attempt += 1) {
    if (attempt > 0) {
      await params.delay(RESEND_BACKOFF_MS[attempt - 1]);
      if (params.mayResend && !params.mayResend()) break;
    }
    const signal = new AbortController().signal;
    try {
      return await params.send(signal);
    } catch (error) {
      const sdkError = toOMSWalletError(error, params.operation);
      const waasCode =
        sdkError.upstreamError?.service === 'waas' ? (sdkError.upstreamError.code ?? '') : '';
      if (attempt === 0) {
        // The first request never left this client, so nothing was submitted.
        if (!wasRequestSent(signal)) throw sdkError;
        const override = params.firstAttemptError?.(error, sdkError);
        if (override !== undefined) throw override;
        // Nothing was submitted; on 7314 WaaS closed the transaction as failed.
        if (waasCode === '7314' || EXECUTE_REFUSED_BEFORE_SUBMISSION_CODES.has(waasCode)) {
          throw sdkError;
        }
      }
      lastUnconfirmed = sdkError;
      // Any other WaaS answer is final for this txnId, and after an earlier send it settles only
      // this request, since that send may still land.
      const waasAnswered = waasCode !== '' && Number(waasCode) >= 0;
      if (waasAnswered && waasCode !== '7311' && (sdkError.status ?? 0) < 500) break;
    }
  }
  const sdkError = lastUnconfirmed!;
  throw new OMSWalletTransactionError({
    code: 'OMS_TRANSACTION_EXECUTION_UNCONFIRMED',
    operation: params.operation,
    txnId: params.txnId,
    status: sdkError.status,
    retryable: false,
    upstreamError: sdkError.upstreamError,
    cause: sdkError,
    message: 'Transaction execution failed before status could be confirmed'
  });
}
