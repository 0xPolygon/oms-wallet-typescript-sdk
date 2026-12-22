import { z } from 'zod';

import type { ApiAccess, ApiAccessSource } from './apiAccess.js';
import type { AttestationOptions, ResolvedEnvironment } from './environment.js';
import type { Credential } from './protocol.js';

import { resolveAttestationPolicy } from './environment.js';
import { UpstreamError, WalletError, secretKeyHint } from './errors.js';
import { boundedText } from './http.js';
import {
  ATTESTATION_BOUND_HEADER,
  ATTESTATION_DOCUMENT_HEADER,
  ATTESTATION_NONCE_HEADER,
  randomAttestationNonce,
  verifyAttestationDocument
} from './internal/protocol/attestation.js';
import { signatureHeader } from './protocol.js';

export { boundedText } from './http.js';

/** Internal RPC seam. The public factory always builds an attested `WaasTransport`. */
export interface RpcTransport {
  /** API access for the next request; throws before anything is sent. */
  authorize(): Promise<ApiAccess>;
  /** Sends one request, with `access` from `authorize()`, or calls `authorize()` itself when omitted. */
  request(
    method: string,
    body: Record<string, unknown>,
    credential?: Credential,
    access?: ApiAccess
  ): Promise<unknown>;
}

/** Every WaaS response is verified. There is deliberately no skip-attestation switch. */
export class WaasTransport implements RpcTransport {
  private readonly pcrs: ReadonlySet<string>;
  constructor(
    private readonly access: ApiAccessSource,
    private readonly environment: ResolvedEnvironment,
    attestation: AttestationOptions = {},
    private readonly fetcher: typeof fetch = fetch
  ) {
    this.pcrs = resolveAttestationPolicy(environment, attestation);
  }
  authorize(): Promise<ApiAccess> {
    return this.access.authorize();
  }
  async request(
    method: string,
    params: Record<string, unknown>,
    credential?: Credential,
    access?: ApiAccess
  ): Promise<unknown> {
    if (!/^[A-Za-z]+$/.test(method)) throw new WalletError('INVALID_METHOD', 'Invalid RPC method.');
    // Public routes are not authenticated at the gateway, so they need no token.
    const granted = credential ? (access ?? (await this.access.authorize())) : undefined;
    const path = `/v1/${credential ? 'Waas' : 'WaasPublic'}/${method}`;
    const body = JSON.stringify(params);
    const nonce = randomAttestationNonce();
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      [ATTESTATION_NONCE_HEADER]: nonce
    };
    if (credential && granted) {
      headers.Authorization = `Bearer ${granted.token}`;
      headers[ATTESTATION_BOUND_HEADER] = await signatureHeader(
        credential,
        path,
        granted.projectId,
        body
      );
    }
    const fetcher = this.fetcher;
    const unavailable = (cause: unknown, detail = '.') =>
      new WalletError(
        'UPSTREAM_UNAVAILABLE',
        `WaaS ${method} request did not complete${detail}`,
        502,
        { cause }
      );
    let response: Response;
    try {
      response = await fetcher(this.environment.origin + path, {
        method: 'POST',
        body,
        headers,
        redirect: 'manual',
        signal: AbortSignal.timeout(20_000)
      });
    } catch (error) {
      // Anything the fetch call throws is a transport failure, even a WalletError: only a verified
      // WaaS response may produce an UpstreamError, which settlement treats as attested evidence.
      throw unavailable(error);
    }
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel().catch(() => undefined);
      throw new WalletError('UPSTREAM_REDIRECT', 'WaaS redirects are not permitted.', 502);
    }
    const encodedDocument = response.headers.get(ATTESTATION_DOCUMENT_HEADER);
    if (!encodedDocument && response.status === 401 && granted) {
      // An unattested 401 is the gateway refusing the token. It proves nothing about the request,
      // so it stays a transport failure; the next request exchanges the key again.
      this.access.reject(granted.token);
      await response.body?.cancel().catch(() => undefined);
      throw unavailable(
        new Error('The OMS API gateway refused the access token.'),
        ` (HTTP 401). ${secretKeyHint}`
      );
    }
    let responseBody: string;
    try {
      responseBody = await boundedText(response);
    } catch (error) {
      // Only the SDK's own size and UTF-8 checks pass through; stream failures are wrapped.
      if (
        error instanceof WalletError &&
        !(error instanceof UpstreamError) &&
        (error.code === 'RESPONSE_TOO_LARGE' || error.code === 'INVALID_RESPONSE')
      )
        throw error;
      throw unavailable(error);
    }
    try {
      if (!encodedDocument || encodedDocument.length > 64_000)
        throw new Error('Missing or oversized attestation');
      await verifyAttestationDocument({
        encodedDocument,
        method: 'POST',
        path,
        boundHeader: headers[ATTESTATION_BOUND_HEADER] ?? '',
        requestBody: body,
        responseBody,
        nonce,
        trustedPcr0s: this.pcrs,
        // Only `Sequence/2` binds the signature header, so only it proves the enclave answered the
        // credential that signed the request. Every trusted enclave release emits it.
        minimumVersion: 2
      });
    } catch {
      // Only the status of an unverified response is reported, never its body.
      let detail = '';
      if (!encodedDocument && !response.ok) {
        const next =
          response.status === 401 || response.status === 403
            ? secretKeyHint
            : 'The request failed before it reached the wallet service.';
        detail = ` (HTTP ${response.status}). ${next}`;
      }
      throw new WalletError(
        'ATTESTATION_FAILED',
        `WaaS response could not be verified against the configured enclave trust policy${detail || '.'}`,
        502
      );
    }
    let result: unknown;
    try {
      result = JSON.parse(responseBody);
    } catch {
      throw new WalletError(
        'INVALID_RESPONSE',
        response.status >= 500
          ? `Unreadable response from the wallet service (HTTP ${response.status}). If this repeats, check the secret key.`
          : 'WaaS returned invalid JSON.',
        502
      );
    }
    if (!response.ok) {
      const error = z
        .object({ code: z.number(), cause: z.string().optional().catch(undefined) })
        .safeParse(result);
      throw new UpstreamError(error.success ? error.data.code : response.status, method, {
        reason: error.data?.cause,
        httpStatus: response.status
      });
    }
    return result;
  }
}
