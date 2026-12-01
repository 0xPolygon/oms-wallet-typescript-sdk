import { z } from 'zod';

import type { ResolvedEnvironment } from './environment.js';

import { WalletError } from './errors.js';
import { boundedText } from './http.js';

/** A bearer token for the OMS API gateway and the project it was issued for. */
export interface ApiAccess {
  readonly projectId: string;
  readonly token: string;
}

/** Where WaaS and indexer requests get their API access. */
export interface ApiAccessSource {
  /** A token with time left to use; throws before any request is sent. */
  authorize(): Promise<ApiAccess>;
  /** Forget a token the gateway refused, so the next request exchanges the key again. */
  reject(token: string): void;
}

const tokenResponseSchema = z.object({
  // RFC 6750 b64token, so the token can never break or be echoed by header validation.
  accessToken: z
    .string()
    .max(8192)
    .regex(/^[A-Za-z0-9\-._~+/]+=*$/),
  tokenType: z.string().refine((value) => value.toLowerCase() === 'bearer'),
  expiresIn: z.number().int().positive().max(86_400)
});

// The project ID goes into every request signature, so nothing else may reach it.
const projectSchema = z.object({
  projectId: z.string().regex(/^prj_[A-Za-z0-9]+$/),
  projectMode: z.enum(['sandbox', 'live'])
});

// A token is renewed once a quarter of its lifetime is left (at least 10 s, at most half of it).
function renewalMargin(lifetimeMs: number): number {
  return Math.min(Math.max(lifetimeMs / 4, 10_000), lifetimeMs / 2);
}

// A failed renewal still serves the current token while this much of it is left, and is retried
// after this long rather than on every request.
const MIN_USABLE_MS = 30_000;
const RENEWAL_BACKOFF_MS = 10_000;

/**
 * Exchanges the secret key at `POST /v0.13/auth/token` and caches the bearer token for every request
 * one factory makes. Concurrent callers share one exchange. Expiry is measured on the local clock
 * from when the exchange was sent, so a skewed server clock cannot extend it.
 */
export class SecretKeyAccess implements ApiAccessSource {
  private current?: {
    readonly access: ApiAccess;
    readonly renewAt: number;
    readonly expiresAt: number;
  };
  private pending?: Promise<ApiAccess>;

  constructor(
    private readonly apiKey: string,
    private readonly apiSecret: string,
    private readonly environment: ResolvedEnvironment,
    private readonly fetcher: typeof fetch = fetch,
    private readonly now: () => number = () => Date.now()
  ) {}

  authorize(): Promise<ApiAccess> {
    const current = this.current;
    if (current && this.now() < current.renewAt) return Promise.resolve(current.access);
    this.pending ??= this.exchange()
      .catch((error: unknown) => {
        // Only an outage falls back; a refused key fails at once.
        const fallback = this.current;
        const now = this.now();
        if (
          error instanceof WalletError &&
          error.code === 'UPSTREAM_UNAVAILABLE' &&
          fallback &&
          now < fallback.expiresAt - MIN_USABLE_MS
        ) {
          this.current = { ...fallback, renewAt: now + RENEWAL_BACKOFF_MS };
          return fallback.access;
        }
        throw error;
      })
      .finally(() => {
        this.pending = undefined;
      });
    return this.pending;
  }

  reject(token: string): void {
    if (this.current?.access.token === token) this.current = undefined;
  }

  private async exchange(): Promise<ApiAccess> {
    const sentAt = this.now();
    const unavailable = (message: string, cause?: unknown) =>
      new WalletError('UPSTREAM_UNAVAILABLE', message, 502, cause === undefined ? {} : { cause });
    // Called detached: Workers' native fetch throws when invoked as a method of another object.
    const fetcher = this.fetcher;
    let response: Response;
    try {
      response = await fetcher(`${this.environment.origin}/v0.13/auth/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ apiKey: this.apiKey, apiSecret: this.apiSecret }),
        redirect: 'manual',
        signal: AbortSignal.timeout(20_000)
      });
    } catch (error) {
      throw unavailable('The OMS API token request did not complete.', error);
    }
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel().catch(() => undefined);
      throw new WalletError('UPSTREAM_REDIRECT', 'OMS API redirects are not permitted.', 502);
    }
    let text: string;
    try {
      text = await boundedText(response, 64_000);
    } catch (error) {
      if (
        error instanceof WalletError &&
        (error.code === 'RESPONSE_TOO_LARGE' || error.code === 'INVALID_RESPONSE')
      )
        throw error;
      throw unavailable('The OMS API token request did not complete.', error);
    }
    if (response.status === 400 || response.status === 401 || response.status === 403)
      throw new WalletError(
        'CONFIGURATION',
        'The OMS API refused the secret key. Check apiKey and apiSecret, and that the key is active.',
        503
      );
    if (!response.ok)
      throw unavailable(`The OMS API token request failed with HTTP ${response.status}.`);
    let body: unknown;
    let token: z.infer<typeof tokenResponseSchema>;
    try {
      body = JSON.parse(text);
      token = tokenResponseSchema.parse(body);
    } catch {
      // Nothing reached WaaS, so an unusable token is an outage like any other.
      throw unavailable('The OMS API returned an unusable token.');
    }
    // A token that names no usable project will not change on retry: that is the key's setup.
    const project = projectSchema.safeParse(body);
    if (!project.success)
      throw new WalletError(
        'CONFIGURATION',
        'The OMS API token names no usable project or mode for this secret key.',
        503
      );
    const parsed = { ...token, ...project.data };
    const expectedMode = this.environment.mode === 'sdbx' ? 'sandbox' : 'live';
    if (parsed.projectMode !== expectedMode)
      throw new WalletError(
        'CONFIGURATION',
        `The secret key is for a ${expectedMode} route, but the OMS API issued a ${parsed.projectMode} token.`,
        503
      );
    const lifetime = parsed.expiresIn * 1000;
    const expiresAt = sentAt + lifetime;
    const access = { projectId: parsed.projectId, token: parsed.accessToken };
    this.current = { access, expiresAt, renewAt: expiresAt - renewalMargin(lifetime) };
    return access;
  }
}
