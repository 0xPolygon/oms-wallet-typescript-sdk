import type { AttestationVersion } from './internal/protocol/attestation.js';
import type { AttestationPolicy, EndorsementConfig } from './internal/protocol/endorsement.js';

import { attestationVerificationErrorPrefix, publishableKeyHint } from './errors.js';
import {
  ATTESTATION_BOUND_HEADER,
  ATTESTATION_DOCUMENT_HEADER,
  ATTESTATION_NONCE_HEADER,
  normalizeTrustedPcr0s,
  randomAttestationNonce,
  verifyAttestationDocument
} from './internal/protocol/attestation.js';
import { ATTESTATION_ENDORSEMENT_HEADER } from './internal/protocol/endorsement.js';
import { untilAborted } from './signedFetch.js';

type Fetch = (input: RequestInfo, init?: RequestInit) => Promise<Response>;

class AttestationVerificationError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(`${attestationVerificationErrorPrefix}${message}`, options);
    this.name = 'OMSWalletAttestationVerificationError';
  }
}

/** What an unattested non-2xx response says about itself: its status only, never its body. */
function statusDetail({ ok, status }: Response): string {
  if (ok) return '';
  const next =
    status === 401 || status === 403
      ? publishableKeyHint
      : 'The request failed before it reached the wallet service.';
  return ` (HTTP ${status}). ${next}`;
}

/**
 * Verifies the attestation of every response `fetch` returns. `fetch` must be the one that sends the
 * request as it is: a `Sequence/2` attestation binds the request's signature header, so the
 * header checked is the one sent. Verification stops when the request's signal aborts, so a stalled
 * check cannot hold the signed-request queue past the request's deadline. `minimumVersion` is the
 * oldest `user_data` format accepted.
 *
 * `endorsement` selects what trusts the enclave's PCR0; without it the policy is `pinned`, which
 * requires the PCR0 in `trustedPcr0s` and ignores the response's endorsement header.
 */
export function createAttestedFetch(
  fetch: Fetch,
  trustedPcr0s: ReadonlyArray<string>,
  options: {
    minimumVersion?: AttestationVersion;
    endorsement?: { policy: AttestationPolicy; config: EndorsementConfig | undefined };
  } = {}
): Fetch {
  const trustedMeasurements = normalizeTrustedPcr0s(trustedPcr0s);

  return async (input: RequestInfo, init?: RequestInit): Promise<Response> => {
    const nonce = randomAttestationNonce();
    const headers = new Headers(init?.headers);
    headers.set(ATTESTATION_NONCE_HEADER, nonce);

    const requestHeaders: Record<string, string> = {};
    headers.forEach((value, key) => {
      requestHeaders[key] = value;
    });
    const requestInit = { ...init, headers: requestHeaders };
    const response = await fetch(input, requestInit);
    const signal = init?.signal ?? undefined;
    try {
      const responseBody = await untilAborted(response.clone().text(), signal);
      const attestationDocument = response.headers.get(ATTESTATION_DOCUMENT_HEADER);
      if (!attestationDocument) {
        throw new Error(
          `WaaS response is missing its attestation document${statusDetail(response)}`
        );
      }

      const url = new URL(typeof input === 'string' ? input : input.url);
      await untilAborted(
        verifyAttestationDocument({
          encodedDocument: attestationDocument,
          method: requestInit.method ?? 'GET',
          path: url.pathname,
          boundHeader: headers.get(ATTESTATION_BOUND_HEADER) ?? '',
          requestBody: typeof requestInit.body === 'string' ? requestInit.body : '',
          responseBody,
          nonce,
          trustedPcr0s: trustedMeasurements,
          minimumVersion: options.minimumVersion,
          policy: options.endorsement?.policy,
          endorsementHeader: response.headers.get(ATTESTATION_ENDORSEMENT_HEADER),
          endorsement: options.endorsement?.config
        }),
        signal
      );
    } catch (error) {
      // Aborted while verifying: the request failed, and nothing unverified is returned.
      if (signal?.aborted) throw signal.reason;
      throw new AttestationVerificationError(
        error instanceof Error ? error.message : 'WaaS attestation verification failed',
        { cause: error }
      );
    }

    return response;
  };
}
