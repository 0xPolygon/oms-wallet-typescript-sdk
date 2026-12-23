import type { CredentialSigner } from '../credentialSigner.js';
import type { OMSWalletEnvironment } from '../environment.js';
import type { Fetch } from '../generated/waas.gen.js';
import type { SigningRequestInit } from '../signedFetch.js';
import type { KeySlot, State } from './state.js';

import { createAttestedFetch } from '../attestedFetch.js';
import { unattestedResponseError } from '../errors.js';
import { Waas, WaasPublic } from '../generated/waas.gen.js';
import {
  createDeadlineFetch,
  createSerialFetch,
  createSignedFetch,
  redirectPolicy
} from '../signedFetch.js';

/**
 * `fetch` for requests sent unattested. `AuthorizeRemoteAccess` is the one write among them: a
 * non-2xx answer to it that is not a WaaS error fails with its HTTP status, which the generated
 * client would not keep.
 */
const unattestedFetch: Fetch = async (input, init) => {
  const response = await globalThis.fetch(input, init);
  if (
    !response.ok &&
    String(input).endsWith('/AuthorizeRemoteAccess') &&
    !(await isWaasError(response))
  ) {
    throw unattestedResponseError(response.status);
  }
  return response;
};

async function isWaasError(response: Response): Promise<boolean> {
  try {
    const body = (await response.clone().json()) as { code?: unknown; status?: unknown };
    return typeof body?.code === 'number' && body.status === response.status;
  } catch {
    return false;
  }
}

/** One key's signed requests: as they are, and attested when the environment has trusted PCR0s. */
interface SignedFetches {
  signed: Fetch;
  attested: Fetch | undefined;
}

/**
 * The WaaS clients. A signed client is made for one state: its requests sign with that state's key
 * and are not sent once it is left.
 */
export class WaasApi {
  /** Public requests, which need no signature. */
  readonly public: WaasPublic;
  private readonly walletApiUrl: string;
  private readonly fetches: Record<KeySlot, SignedFetches | undefined>;
  private readonly observe: (at: State, send: Fetch) => Fetch;

  constructor(params: {
    environment: OMSWalletEnvironment;
    projectId: string;
    publishableKey: () => string;
    signers: Record<KeySlot, CredentialSigner | undefined>;
    /**
     * PCR0s for the attested requests. `null` sends those requests unattested and is for tests
     * that stub WaaS.
     */
    trustedPcr0s: ReadonlyArray<string> | null;
    endorsement?: NonNullable<Parameters<typeof createAttestedFetch>[2]>['endorsement'];
    /** Watches the answers to a session's requests. */
    observe: (at: State, send: Fetch) => Fetch;
  }) {
    this.walletApiUrl = params.environment.walletApiUrl;
    this.observe = params.observe;
    // Requests signed with one credential reach WaaS one at a time.
    const signed = (signer: CredentialSigner, send?: Fetch) =>
      createSerialFetch(
        createSignedFetch(params.publishableKey, signer, params.projectId, send),
        signer
      );
    const fetchesFor = (signer: CredentialSigner): SignedFetches => ({
      signed: signed(signer, unattestedFetch),
      // Attested requests verify each response where the request is sent, after signing, so a
      // `Sequence/2` attestation is checked against the signature header WaaS received.
      attested:
        params.trustedPcr0s === null
          ? undefined
          : signed(
              signer,
              createAttestedFetch(
                (input, init) => globalThis.fetch(input, init),
                params.trustedPcr0s,
                // Only `Sequence/2` binds the signature header, so only it proves the enclave
                // answered the credential that signed the request. A relay that re-signs
                // with its own credential fails here, before a code, token or key is sent.
                { minimumVersion: 2, endorsement: params.endorsement }
              )
            )
    });
    this.fetches = {
      main: params.signers.main && fetchesFor(params.signers.main),
      guest: params.signers.guest && fetchesFor(params.signers.guest)
    };
    this.public = new WaasPublic(this.walletApiUrl, async (input, init) =>
      globalThis.fetch(input, {
        ...init,
        redirect: redirectPolicy(),
        headers: {
          ...(init?.headers as Record<string, string> | undefined),
          'Api-Key': params.publishableKey()
        }
      })
    );
  }

  /** Session requests. */
  waas(at: State): Waas {
    return this.client(at, this.observe(at, this.fetchesOf(at).signed));
  }

  /** Reads the session credential's expiry: unlike `waas`, a read triggers no further one. */
  credential(at: State): Waas {
    return this.client(at, this.fetchesOf(at).signed);
  }

  /** Sign-in, linking, and listing, selecting, creating and claiming wallets; attested when possible. */
  auth(at: State): Waas {
    const { attested } = this.fetchesOf(at);
    return attested ? this.client(at, this.observe(at, attested)) : this.waas(at);
  }

  /** Wallet import and its recipient-key read, which are only ever sent attested. */
  walletImport(at: State): Waas {
    if (!this.fetchesOf(at).attested) {
      throw new Error('Wallet import is unavailable for this WaaS environment');
    }
    return this.auth(at);
  }

  private fetchesOf(at: State): SignedFetches {
    return (this.fetches[at.slot] ?? this.fetches.main)!;
  }

  private client(at: State, send: Fetch): Waas {
    const bounded = createDeadlineFetch(send);
    return new Waas(this.walletApiUrl, (input, init) => {
      const bound: SigningRequestInit = { ...init, sessionEnded: at.ended.signal };
      return bounded(input, bound);
    });
  }
}
