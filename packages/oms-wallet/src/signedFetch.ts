import type { CredentialSigner } from './credentialSigner.js';

import {
  WALLET_SIGNATURE_HEADER,
  walletRequestPreimage,
  walletSignatureHeader
} from './internal/protocol/requestSigning.js';
import { WaasErrorCode } from './internal/protocol/waasErrors.js';

type Fetch = (input: RequestInfo, init?: RequestInit) => Promise<Response>;

/**
 * Resends after WaaS answers `PreconditionFailed` (7206): a nonce not higher than the last one, which
 * concurrent requests can cause, or an account or binding that changed while the request ran. Both
 * end the request before it takes effect, except on the methods in `notResentOnPreconditionFailed`.
 */
const MAX_NONCE_RETRIES = 2;

/** Milliseconds before the first resend; each later one waits twice as long. */
const RESEND_BACKOFF_MS = 100;

/**
 * Methods whose 7206 can follow a committed effect: WaaS stores the new wallet before it grants the
 * caller access, and that grant can fail with 7206. Resending would create a second wallet, or report
 * an imported key as already imported.
 */
const notResentOnPreconditionFailed: ReadonlySet<string> = new Set([
  '/CreateWallet',
  '/ClaimWallet',
  '/ImportWallet'
]);

/**
 * How long a signed or indexer request may take, including, for a signed one, its wait for its
 * turn and its signing. Neither `fetch` nor a custom signer has a deadline of its
 * own.
 */
const REQUEST_TIMEOUT_MS = 30_000;

/** `RequestInit` as the signing layers pass it to each other; neither added field is sent. */
export interface SigningRequestInit extends RequestInit {
  /** Aborts when the session the request was made for ends. */
  sessionEnded?: AbortSignal;
  /** The credential the request waited its turn for: it is signed with this one or not sent. */
  queuedCredentialId?: string;
}

const WITHDRAWN_REQUEST_MESSAGE = 'The wallet session ended before the request was sent';

/** Whether `error` says a request was not sent because its session or key was gone by its turn. */
export function isWithdrawnRequest(error: unknown): boolean {
  const { message, cause } = (error ?? {}) as { message?: unknown; cause?: unknown };
  // The generated client wraps what `fetch` throws, keeping only its message.
  return message === WITHDRAWN_REQUEST_MESSAGE || cause === `fetch(): ${WITHDRAWN_REQUEST_MESSAGE}`;
}

function requireOpenSession(sessionEnded: AbortSignal | undefined): void {
  if (sessionEnded?.aborted) throw new Error(WITHDRAWN_REQUEST_MESSAGE);
}

/** `fetch` error causes (Node) that leave no connection for the request to travel on. */
const unreachedCauses: ReadonlySet<unknown> = new Set([
  'ENOTFOUND',
  'EAI_AGAIN',
  'ECONNREFUSED',
  'ENETUNREACH'
]);

/** Signals of requests that reached `fetch`: a request whose signal is not here was never sent. */
const sentRequestSignals = new WeakSet<AbortSignal>();

/**
 * Whether the request made with `signal` may have reached WaaS: it was passed to `fetch`, and the
 * platform does not say that it never left.
 */
export function wasRequestSent(signal: AbortSignal): boolean {
  return sentRequestSignals.has(signal);
}

async function buildWalletSignatureHeader(
  endpoint: string,
  signer: CredentialSigner,
  payload: string,
  projectId: string,
  { sessionEnded, queuedCredentialId }: SigningRequestInit
): Promise<string> {
  requireOpenSession(sessionEnded);
  // Asking a signer whose key is gone for its ID would create the next one.
  if (queuedCredentialId !== undefined && signer.hasCredential && !(await signer.hasCredential())) {
    throw new Error(WITHDRAWN_REQUEST_MESSAGE);
  }
  const credentialId = await signer.credentialId();
  if (queuedCredentialId !== undefined && credentialId.toLowerCase() !== queuedCredentialId) {
    throw new Error(WITHDRAWN_REQUEST_MESSAGE);
  }
  requireOpenSession(sessionEnded);
  const nonce = await signer.nextNonce();
  requireOpenSession(sessionEnded);
  const preimage = walletRequestPreimage(`/v1/Waas${endpoint}`, nonce, projectId, payload);
  const signature = await signer.sign(preimage);
  requireOpenSession(sessionEnded);
  // Another tab can replace a shared key while concurrent requests are signed, so the signature may
  // come from a key the header's credential ID does not name. Such a request is never sent.
  if ((await signer.credentialId()) !== credentialId) {
    throw new Error('Credential signer key changed while signing the request');
  }
  return walletSignatureHeader({
    algorithm: signer.signingAlgorithm,
    scope: projectId,
    credential: credentialId,
    nonce,
    signature
  });
}

/** Whether WaaS answered `PreconditionFailed` (7206). */
async function isPreconditionFailedResponse(response: Response): Promise<boolean> {
  if (response.status !== 412) return false;
  try {
    const body = (await response.clone().json()) as { code?: unknown };
    return body?.code === WaasErrorCode.PreconditionFailed;
  } catch {
    return false;
  }
}

/**
 * The `redirect` of every WaaS request: a signed request is never sent on to another address.
 * Cloudflare Workers reject 'error'; 'manual' does not follow either.
 */
export function redirectPolicy(): RequestRedirect {
  try {
    new Request('https://redirect.invalid', { redirect: 'error' });
    return 'error';
  } catch {
    return 'manual';
  }
}

/**
 * Signs WaaS requests with `signer` and sends them with `send` (the global `fetch` by default).
 * `publishableKey` is read for each request, so a client can move to a rotated key of the same
 * project.
 */
export function createSignedFetch(
  publishableKey: string | (() => string),
  signer: CredentialSigner,
  projectId: string,
  send: Fetch = (input, init) => globalThis.fetch(input, init)
): Fetch {
  return async (input: RequestInfo, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : (input as Request).url;
    const segments = new URL(url).pathname.split('/');
    const endpoint = '/' + segments[segments.length - 1];

    const { sessionEnded, queuedCredentialId, ...request } = (init ?? {}) as SigningRequestInit;
    const body = typeof request.body === 'string' ? request.body : '';
    const sign = () =>
      buildWalletSignatureHeader(endpoint, signer, body, projectId, {
        sessionEnded,
        queuedCredentialId
      });

    const headers: Record<string, string> = {};
    if (init?.headers instanceof Headers) {
      init.headers.forEach((value, key) => {
        headers[key] = value;
      });
    } else if (Array.isArray(init?.headers)) {
      Object.assign(headers, Object.fromEntries(init.headers));
    } else if (init?.headers) {
      Object.assign(headers, init.headers);
    }
    headers['Api-Key'] = typeof publishableKey === 'function' ? publishableKey() : publishableKey;

    let signatureHeader = await sign();
    for (let retry = 0; ; retry += 1) {
      // A request that timed out while it was signed is never sent, however late the signer finishes.
      if (request.signal?.aborted) {
        throw new Error('WaaS request was aborted before it was sent', {
          cause: request.signal.reason
        });
      }
      if (request.signal) sentRequestSignals.add(request.signal);
      const offline = globalThis.navigator?.onLine === false;
      const response = await send(input, {
        ...request,
        redirect: redirectPolicy(),
        headers: { ...headers, [WALLET_SIGNATURE_HEADER]: signatureHeader }
      }).catch((error: unknown) => {
        const { cause } = (error ?? {}) as { cause?: { code?: unknown } };
        if (request.signal && (offline || unreachedCauses.has(cause?.code))) {
          sentRequestSignals.delete(request.signal);
        }
        throw error;
      });
      if (
        retry >= MAX_NONCE_RETRIES ||
        notResentOnPreconditionFailed.has(endpoint) ||
        !(await isPreconditionFailedResponse(response))
      ) {
        return response;
      }
      await untilAborted(
        new Promise<void>((resolve) => setTimeout(resolve, RESEND_BACKOFF_MS * 2 ** retry)),
        request.signal ?? undefined
      );
      try {
        // Each attempt is signed again, so a resent request carries a fresh, higher nonce.
        signatureHeader = await sign();
      } catch (error) {
        // The session or key is gone, so nothing is resent and WaaS's answer stands.
        if (isWithdrawnRequest(error)) return response;
        throw error;
      }
    }
  };
}

/**
 * Bounds a request, from its wait for its turn to the end of its response body, by
 * `REQUEST_TIMEOUT_MS`; `service` names it in the timeout error. The body is read inside the
 * deadline, because a response can arrive and its body stall, and handed on buffered. The request
 * runs under its own signal, which aborts at the deadline: the signed fetch then sends nothing, and
 * an aborted `fetch` ends a request in flight. A caller's signal aborts it too, and is marked sent
 * when the request was.
 */
export function createDeadlineFetch(fetch: Fetch, service = 'WaaS'): Fetch {
  return (input: RequestInfo, init?: RequestInit): Promise<Response> => {
    const controller = new AbortController();
    const callerSignal = init?.signal ?? undefined;
    const abortWithCaller = () => controller.abort(callerSignal?.reason);
    if (callerSignal?.aborted) abortWithCaller();
    else callerSignal?.addEventListener('abort', abortWithCaller, { once: true });
    const timer = setTimeout(
      () =>
        controller.abort(new Error(`${service} request timed out after ${REQUEST_TIMEOUT_MS} ms`)),
      REQUEST_TIMEOUT_MS
    );
    (timer as { unref?: () => void }).unref?.();
    const aborted = new Promise<never>((_, reject) => {
      const rejectWithReason = () => reject(controller.signal.reason);
      if (controller.signal.aborted) rejectWithReason();
      else controller.signal.addEventListener('abort', rejectWithReason, { once: true });
    });
    aborted.catch(() => {});
    const request = fetch(input, { ...init, signal: controller.signal }).then(async (response) => {
      const body = await response.arrayBuffer();
      return new Response(body.byteLength > 0 ? body : null, {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers
      });
    });
    // A signer can finish after the deadline; the request then fails without being sent.
    request.catch(() => {});
    return Promise.race([request, aborted]).finally(() => {
      clearTimeout(timer);
      callerSignal?.removeEventListener('abort', abortWithCaller);
      if (callerSignal && wasRequestSent(controller.signal)) sentRequestSignals.add(callerSignal);
    });
  };
}

/**
 * Sends the requests signed with one credential one at a time, in order: across every client in this
 * process (the queues are shared, by credential), and across browser contexts of one origin (tabs,
 * frames, workers) under a Web Lock named after the credential, where the browser has Web Locks. WaaS accepts a credential's nonce only when it is
 * higher than the last one it stored, with an atomic conditional write, so requests sent one at a time from one nonce source are never rejected for
 * their nonce. Requests signed with different credentials cannot reject each other's nonces, so they
 * do not wait for each other. Requests from elsewhere (another process, an older SDK) can still
 * interleave, so the signed fetch keeps resending rejected nonces.
 *
 * A request leaves the queue when it settles, or when its signal aborts before it was sent: it can
 * no longer reach WaaS then, even if its signer finishes later. A request whose session ended or
 * whose key was replaced while it waited is not sent.
 */
export function createSerialFetch(fetch: Fetch, signer: CredentialSigner): Fetch {
  return async (input: RequestInfo, init?: RequestInit): Promise<Response> => {
    const signal = init?.signal ?? undefined;
    requireOpenSession((init as SigningRequestInit | undefined)?.sessionEnded);
    const credentialId = (await untilAborted(signer.credentialId(), signal)).toLowerCase();
    const queued: SigningRequestInit = { ...init, queuedCredentialId: credentialId };
    const lockName = `oms-wallet-signed-requests:${credentialId}`;
    return inTurn(lockName, signal, () => fetch(input, queued), credentialId);
  };
}

/**
 * Runs `task` once no earlier task of the same `queue` is running: in this process, whose clients
 * share the queues, and across browser contexts of one origin under the Web Lock `lockName`, where
 * the browser has Web Locks. A task leaves the queue when it settles, or when `signal` aborts before
 * its request was sent.
 */
export function inTurn<T>(
  lockName: string,
  signal: AbortSignal | undefined,
  task: () => Promise<T>,
  queue = lockName
): Promise<T> {
  const queues = sharedQueues();
  const previous = queues.get(queue) ?? Promise.resolve();
  const result = untilAborted(previous, signal).then(() => withWebLock(lockName, signal, task));
  // A task that gives up early still keeps those behind it waiting for those ahead.
  const turn = previous.then(() => settledOrNeverSent(result, signal));
  queues.set(queue, turn);
  void turn.then(() => {
    if (queues.get(queue) === turn) queues.delete(queue);
  });
  return result;
}

/** Resolves once `result` settles, or once `signal` aborts before its request was sent. */
function settledOrNeverSent(
  result: Promise<unknown>,
  signal: AbortSignal | undefined
): Promise<void> {
  return new Promise<void>((resolve) => {
    result.then(
      () => resolve(),
      () => resolve()
    );
    const resolveIfNotSent = () => {
      if (signal && !wasRequestSent(signal)) resolve();
    };
    if (signal?.aborted) resolveIfNotSent();
    else signal?.addEventListener('abort', resolveIfNotSent, { once: true });
  });
}

/** On `globalThis`, so every client, and every copy of this SDK version, shares the queues. */
const signedRequestQueuesKey = Symbol.for('@polygonlabs/oms-wallet/signed-request-queues/v1');

/** The tail of each queue; signed requests queue by lowercase credential ID. */
function sharedQueues(): Map<string, Promise<void>> {
  const holder = globalThis as { [signedRequestQueuesKey]?: Map<string, Promise<void>> };
  holder[signedRequestQueuesKey] ??= new Map();
  return holder[signedRequestQueuesKey];
}

/** The parts of the Web Locks API `createSerialFetch` uses. */
interface WebLocks {
  request(
    name: string,
    options: { signal?: AbortSignal },
    callback: () => Promise<void>
  ): Promise<void>;
}

/** Runs `run` holding the Web Lock `name`, or just runs it where Web Locks are unavailable. */
async function withWebLock<T>(
  name: string,
  signal: AbortSignal | undefined,
  run: () => Promise<T>
): Promise<T> {
  const locks = (globalThis as { navigator?: { locks?: WebLocks } }).navigator?.locks;
  if (!locks?.request) return run();
  let result!: Promise<T>;
  await locks.request(name, signal ? { signal } : {}, async () => {
    result = run();
    await settledOrNeverSent(result, signal);
  });
  return result;
}

/** Resolves or rejects with `promise`, or rejects with the abort reason once `signal` aborts. */
export function untilAborted<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return promise;
  return new Promise<T>((resolve, reject) => {
    const rejectWithReason = () => reject(signal.reason);
    if (signal.aborted) return rejectWithReason();
    signal.addEventListener('abort', rejectWithReason, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', rejectWithReason);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', rejectWithReason);
        reject(error);
      }
    );
  });
}
