import { z } from 'zod';

import type {
  BuiltRecovery,
  PreparedRecovery,
  TrailsContracts,
  TrailsIntent,
  TrailsReceipt
} from './protocol.js';
import type { SwapQuoteRequest } from './quote.js';

import { WalletError } from '../errors.js';
import { boundedText } from '../http.js';
import { canonicalJson } from '../json.js';
import {
  addressSchema,
  builtRecoverySchema,
  chainInfoSchema,
  contractsSchema,
  hashSchema,
  intentSchema,
  receiptSchema,
  recoverySchema,
  statusSchema
} from './protocol.js';

export type TrailsChainInfo = z.infer<typeof chainInfoSchema>;
export type TrailsIntentStatus = z.infer<typeof statusSchema>;

export interface TrailsClientOptions {
  readonly apiKey: string;
  readonly baseUrl?: string;
  readonly origin?: string;
  readonly fetch?: typeof fetch;
  readonly timeoutMs?: number;
}

/** Structured Trails API error excluding upstream messages, response bodies, and secrets. */
export class TrailsError extends WalletError {
  constructor(
    public readonly method: string,
    public readonly httpStatus: number,
    public readonly upstreamCode?: number
  ) {
    super(
      'TRAILS_ERROR',
      `Trails ${method} failed (HTTP ${httpStatus}${upstreamCode === undefined ? '' : `, code ${upstreamCode}`}).`,
      502
    );
    this.name = 'TrailsError';
  }
}

/** Direct API transport. No automatic mutation retries, commits, wallet signing or funding. */
export class TrailsClient {
  readonly baseUrl: string;
  private readonly fetcher: typeof fetch;
  private readonly timeoutMs: number;
  private readonly headers: Record<string, string>;
  constructor(options: TrailsClientOptions) {
    try {
      const url = new URL(options.baseUrl ?? 'https://trails-api.sequence.app');
      if (
        url.protocol !== 'https:' ||
        url.username ||
        url.password ||
        url.search ||
        url.hash ||
        url.pathname !== '/'
      )
        throw new Error();
      if (!options.apiKey.trim() || /[\r\n]/.test(options.apiKey)) throw new Error();
      this.baseUrl = url.origin;
      this.timeoutMs = options.timeoutMs ?? 20_000;
      if (!Number.isInteger(this.timeoutMs) || this.timeoutMs < 1 || this.timeoutMs > 60_000)
        throw new Error();
      this.headers = { 'Content-Type': 'application/json', 'X-Access-Key': options.apiKey };
      if (options.origin) {
        const origin = new URL(options.origin);
        if (!['http:', 'https:'].includes(origin.protocol) || origin.origin !== options.origin)
          throw new Error();
        this.headers.Origin = origin.origin;
      }
      this.fetcher = options.fetch ?? fetch;
    } catch {
      throw new WalletError(
        'CONFIGURATION',
        'Configure a Trails key, HTTPS API origin and valid request settings.',
        503
      );
    }
  }
  private async call<T>(method: string, params: unknown, schema: z.ZodType<T>): Promise<T> {
    const body = canonicalJson(params);
    const timeout = AbortSignal.timeout(this.timeoutMs);
    const unavailable = (cause: unknown) =>
      new WalletError(
        timeout.aborted ? 'TRAILS_TIMEOUT' : 'TRAILS_UNAVAILABLE',
        'Trails request did not complete. Reconcile mutations before retrying.',
        502,
        { cause }
      );
    let response: Response;
    try {
      // Native Workers fetch rejects a client instance as its `this` receiver.
      const fetcher = this.fetcher;
      response = await fetcher(`${this.baseUrl}/rpc/Trails/${method}`, {
        method: 'POST',
        headers: this.headers,
        body,
        redirect: 'manual',
        signal: timeout
      });
    } catch (error) {
      throw unavailable(error);
    }
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel().catch(() => undefined);
      throw new WalletError('UPSTREAM_REDIRECT', 'Trails redirects are not permitted.', 502);
    }
    let text: string;
    try {
      text = await boundedText(response);
    } catch (error) {
      if (
        error instanceof WalletError &&
        (error.code === 'RESPONSE_TOO_LARGE' || error.code === 'INVALID_RESPONSE')
      )
        throw error;
      throw unavailable(error);
    }
    let result: unknown;
    try {
      result = JSON.parse(text);
      canonicalJson(result, 2_000_000);
    } catch {
      throw new WalletError('INVALID_RESPONSE', 'Trails returned invalid or unsafe JSON.', 502);
    }
    const error = z
      .object({ code: z.number().int(), error: z.string().optional() })
      .safeParse(result);
    if (!response.ok || error.success)
      throw new TrailsError(method, response.status, error.success ? error.data.code : undefined);
    const parsed = schema.safeParse(result);
    if (!parsed.success)
      throw new WalletError(
        'INVALID_RESPONSE',
        `Trails ${method} returned an unsupported response.`,
        502
      );
    return parsed.data;
  }
  async readiness(): Promise<{ TrailsContracts: TrailsContracts }> {
    const { versions } = await this.call(
      'GetSupportedIntentProtocols',
      {},
      z.object({ versions: z.array(z.string()) })
    );
    if (!versions.includes('v1.5'))
      throw new WalletError('UNSUPPORTED_PROTOCOL', 'Trails v1.5 is required.', 503);
    return this.call(
      'GetProtocolContracts',
      { intentProtocol: 'v1.5' },
      z.object({ TrailsContracts: contractsSchema })
    );
  }
  getChains(): Promise<{ chains: TrailsChainInfo[] }> {
    return this.call('GetChains', {}, z.object({ chains: z.array(chainInfoSchema).max(500) }));
  }
  /** Request built by buildSwapRequest; validate the returned quote before using its deposit. */
  quoteIntent(
    request: SwapQuoteRequest | Record<string, unknown>
  ): Promise<{ intent: TrailsIntent }> {
    return this.call('QuoteIntent', request, z.object({ intent: intentSchema }).passthrough());
  }
  getIntent(intentId: string): Promise<{ intent: TrailsIntent }> {
    return this.call(
      'GetIntent',
      { intentId: hashSchema.parse(intentId) },
      z.object({ intent: intentSchema })
    );
  }
  executeIntent(intentId: string): Promise<{ intentId: string; intentStatus: TrailsIntentStatus }> {
    return this.call(
      'ExecuteIntent',
      { intentId: hashSchema.parse(intentId) },
      z.object({ intentId: hashSchema, intentStatus: statusSchema })
    );
  }
  getIntentReceipt(intentId: string): Promise<{ intentReceipt: TrailsReceipt }> {
    return this.call(
      'GetIntentReceipt',
      { intentId: hashSchema.parse(intentId) },
      z.object({ intentReceipt: receiptSchema })
    );
  }
  retryIntent(
    intentId: string,
    depositTransactionHash: string
  ): Promise<{ intentId: string; intentStatus: TrailsIntentStatus }> {
    return this.call(
      'RetryIntent',
      {
        intentId: hashSchema.parse(intentId),
        depositTransactionHash: hashSchema.parse(depositTransactionHash)
      },
      z.object({ intentId: hashSchema, intentStatus: statusSchema })
    );
  }
  buildIntentRecoveryTransaction(
    prepared: PreparedRecovery,
    signature: string,
    refundToAddress: string
  ): Promise<BuiltRecovery> {
    const valid = recoverySchema.parse(prepared);
    const sig = z
      .string()
      .regex(/^0x(?:[0-9a-fA-F]{2})+$/)
      .max(65_536)
      .parse(signature);
    return this.call(
      'BuildIntentRecoveryTransaction',
      {
        intentId: valid.intentId,
        intentProtocol: valid.intentProtocol,
        intentAddress: valid.intentAddress,
        chainId: valid.chainId,
        refundToAddress: addressSchema.parse(refundToAddress),
        payload: valid.payload,
        signature: sig
      },
      builtRecoverySchema
    );
  }
  prepareIntentRecovery(
    intentId: string,
    intentAddress: string,
    refundToAddress: string
  ): Promise<PreparedRecovery> {
    return this.call(
      'PrepareIntentRecovery',
      {
        intentId: hashSchema.parse(intentId),
        intentAddress: addressSchema.parse(intentAddress),
        refundToAddress: addressSchema.parse(refundToAddress)
      },
      recoverySchema
    );
  }
}
