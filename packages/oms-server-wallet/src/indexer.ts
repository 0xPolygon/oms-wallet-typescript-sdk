import { getAddress, isAddress } from 'viem';
import { z } from 'zod';

import type { ApiAccessSource } from './apiAccess.js';
import type { ResolvedEnvironment } from './environment.js';

import { EVM_NETWORKS, requireChain } from './environment.js';
import { WalletError } from './errors.js';
import { boundedText } from './http.js';
import { isSolanaAddress, isTronAddress } from './internal/protocol/addresses.js';
import { SOLANA_NETWORKS, TRON_NETWORKS } from './internal/protocol/networks.js';

export type SolanaNetwork = (typeof SOLANA_NETWORKS)[number];
export type TronNetwork = (typeof TRON_NETWORKS)[number];

const quantity = z.string().regex(/^[0-9]+$/);
const rowSchema = z.object({
  chainId: z.number().int(),
  accountAddress: z.string(),
  balance: quantity.optional(),
  balanceWei: quantity.optional(),
  contractType: z.string().optional(),
  contractAddress: z.string().optional(),
  name: z.string().optional(),
  symbol: z.string().optional(),
  balanceUSD: z.string().optional(),
  contractInfo: z
    .object({
      name: z.string().optional(),
      symbol: z.string().optional(),
      decimals: z.number().int().min(0).max(255).optional()
    })
    .optional(),
  errorReason: z.string().optional()
});
const groupSchema = z.object({
  chainId: z.number().int(),
  errorReason: z.string().optional(),
  results: z.array(rowSchema).nullish()
});
const responseSchema = z.object({
  nativeBalances: z.array(groupSchema),
  balances: z.array(groupSchema),
  page: z
    .object({ page: z.number().int(), pageSize: z.number().int(), more: z.boolean() })
    .optional()
});

/** Single EVM native or ERC-20 balance from the unattested indexer. */
export interface EvmBalance {
  readonly chainId: number;
  readonly asset: string;
  readonly name: string;
  readonly symbol: string;
  readonly balance: string;
  readonly decimals?: number;
  readonly balanceUSD?: string;
}

/** Paginated EVM balances from the unattested indexer. */
export interface EvmBalances {
  readonly items: readonly EvmBalance[];
  readonly errors: readonly { readonly chainId: number; readonly message: string }[];
  readonly nextPage?: number;
  readonly fetchedAt: string;
}

/** A Solana or Tron balance. `asset` is `'native'` or the token's mint or contract address. */
export interface ChainBalance {
  readonly network: string;
  readonly asset: 'native' | string;
  readonly name: string;
  readonly symbol: string;
  /** Base units: lamports or sun for the native asset. */
  readonly balance: string;
  readonly decimals: number;
  readonly balanceUSD?: string;
  /** The Solana token program that owns the mint. */
  readonly tokenProgram?: 'spl-token' | 'token-2022';
}

/** Solana or Tron balances from the unattested indexer. */
export interface ChainBalances {
  readonly items: readonly ChainBalance[];
  readonly errors: readonly { readonly network: string; readonly message: string }[];
  readonly fetchedAt: string;
}

/** What differs between the Solana and Tron indexer gateways. */
const CHAIN_INDEXERS = {
  solana: {
    isAddress: isSolanaAddress,
    badAddress: 'Provide a base58 Solana wallet address.',
    url: 'solanaIndexerUrl',
    webrpc: 'webrpc@v0.31.2;gen-typescript@v0.23.1;solana-indexer-gateway@v1',
    networks: SOLANA_NETWORKS,
    nativeDecimals: 9
  },
  tron: {
    isAddress: isTronAddress,
    badAddress: 'Provide a Base58Check Tron wallet address (T…).',
    url: 'tronIndexerUrl',
    webrpc: 'webrpc@v0.31.2;gen-typescript@v0.23.1;tron-indexer-gateway@v1',
    networks: TRON_NETWORKS,
    nativeDecimals: 6
  }
} as const;
const gatewayRowSchema = z.object({
  network: z.string(),
  accountAddress: z.string(),
  assetType: z.enum(['native', 'fungible-token']),
  tokenProgram: z.string().nullish(),
  tokenStandard: z.string().nullish(),
  mintAddress: z.string().nullish(),
  contractAddress: z.string().nullish(),
  name: z.string(),
  symbol: z.string(),
  decimals: z.number().int().min(0).max(255),
  balance: quantity,
  balanceUSD: z.string().nullish()
});
const gatewaySchema = z.object({
  balances: z.array(gatewayRowSchema),
  errors: z.array(z.object({ network: z.string(), reason: z.string() }))
});

const indexerUnavailable = (cause: unknown) =>
  new WalletError('INDEXER_UNAVAILABLE', 'Balance service request did not complete.', 502, {
    cause
  });

async function readIndexerBody<T>(response: Response, schema: z.ZodType<T>): Promise<T> {
  let body: string;
  try {
    body = await boundedText(response);
  } catch (error) {
    if (
      error instanceof WalletError &&
      (error.code === 'RESPONSE_TOO_LARGE' || error.code === 'INVALID_RESPONSE')
    )
      throw error;
    throw indexerUnavailable(error);
  }
  if (!response.ok)
    throw new WalletError(
      'INDEXER_UNAVAILABLE',
      `Balance service returned HTTP ${response.status}.`,
      502
    );
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    throw new WalletError('INVALID_RESPONSE', 'Balance service returned invalid JSON.', 502);
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success)
    throw new WalletError('INVALID_RESPONSE', 'Balance service returned an invalid response.', 502);
  return parsed.data;
}

/**
 * Balances come from the indexer and are not attested by the wallet enclave: use them for display
 * and preflight checks only, never as proof of funds.
 */
export class IndexerClient {
  constructor(
    private readonly access: ApiAccessSource,
    private readonly environment: ResolvedEnvironment,
    private readonly fetcher: typeof fetch = fetch
  ) {}
  /** POST to the indexer gateway with a bearer token; a refused token is dropped for the next call. */
  private async post(url: string, webrpc: string, body: string): Promise<Response> {
    const { token } = await this.access.authorize();
    const fetcher = this.fetcher;
    let response: Response;
    try {
      response = await fetcher(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
          Webrpc: webrpc
        },
        body,
        redirect: 'manual',
        signal: AbortSignal.timeout(20_000)
      });
    } catch (error) {
      throw indexerUnavailable(error);
    }
    if (response.status === 401) this.access.reject(token);
    return response;
  }
  /** SOL and SPL/Token-2022 balances on the requested networks (both by default). */
  async getSolanaBalances(
    walletAddress: string,
    networks: readonly SolanaNetwork[] = SOLANA_NETWORKS
  ): Promise<ChainBalances> {
    return this.chainBalances('solana', walletAddress, networks);
  }
  /** TRX (6 decimals) and TRC-20 balances on the requested networks (both by default). */
  async getTronBalances(
    walletAddress: string,
    networks: readonly TronNetwork[] = TRON_NETWORKS
  ): Promise<ChainBalances> {
    return this.chainBalances('tron', walletAddress, networks);
  }
  private async chainBalances(
    family: keyof typeof CHAIN_INDEXERS,
    address: string,
    networks: readonly string[]
  ): Promise<ChainBalances> {
    const indexer = CHAIN_INDEXERS[family];
    const supported: readonly string[] = indexer.networks;
    if (!indexer.isAddress(address)) throw new WalletError('INVALID_ADDRESS', indexer.badAddress);
    if (
      !Array.isArray(networks) ||
      !networks.length ||
      networks.some((network) => !supported.includes(network))
    )
      throw new WalletError(
        'UNSUPPORTED_NETWORK',
        `Select networks from: ${supported.join(', ')}.`
      );
    const requested = [...new Set(networks)];
    const response = await this.post(
      this.environment[indexer.url],
      indexer.webrpc,
      JSON.stringify({
        networks: requested,
        filter: { accountAddresses: [address], omitNativeBalances: false },
        omitMetadata: false
      })
    );
    const data = await readIndexerBody(response, gatewaySchema);
    const invalid = (message: string) => new WalletError('INVALID_RESPONSE', message, 502);
    const items: ChainBalance[] = [];
    for (const row of data.balances) {
      if (!requested.includes(row.network) || row.accountAddress !== address)
        throw invalid('Indexer returned balances for a different wallet or network.');
      if (row.assetType === 'native') {
        if (row.mintAddress || row.contractAddress || row.decimals !== indexer.nativeDecimals)
          throw invalid('Incomplete native balance response.');
        items.push({
          network: row.network,
          asset: 'native',
          name: row.name,
          symbol: row.symbol,
          balance: row.balance,
          decimals: row.decimals,
          ...(row.balanceUSD ? { balanceUSD: row.balanceUSD } : {})
        });
        continue;
      }
      const token = family === 'solana' ? row.mintAddress : row.contractAddress;
      const program = row.tokenProgram;
      if (
        family === 'solana'
          ? !isSolanaAddress(token) || (program !== 'spl-token' && program !== 'token-2022')
          : !isTronAddress(token) || row.tokenStandard !== 'trc20'
      )
        throw invalid('Incomplete token balance response.');
      items.push({
        network: row.network,
        asset: token!,
        name: row.name,
        symbol: row.symbol,
        balance: row.balance,
        decimals: row.decimals,
        ...(row.balanceUSD ? { balanceUSD: row.balanceUSD } : {}),
        ...(family === 'solana' ? { tokenProgram: program as 'spl-token' | 'token-2022' } : {})
      });
    }
    // Only the gateway's own errors: a missing row is not evidence of a failure.
    const errors = data.errors
      .filter((error) => requested.includes(error.network))
      .map((error) => ({ network: error.network, message: error.reason }));
    return { items, errors, fetchedAt: new Date().toISOString() };
  }
  async getBalances(
    walletAddress: string,
    options: { readonly chainIds?: readonly number[]; readonly page?: number } = {}
  ): Promise<EvmBalances> {
    if (typeof walletAddress !== 'string' || !isAddress(walletAddress))
      throw new WalletError('INVALID_ADDRESS', 'Provide a valid EVM wallet address.');
    const address = getAddress(walletAddress);
    const page = options.page ?? 0;
    if (!Number.isInteger(page) || page < 0 || page > 1000)
      throw new WalletError('INVALID_PAGE', 'Invalid balance page.');
    const chainIds = options.chainIds ?? EVM_NETWORKS.map((c) => c.id);
    if (!Array.isArray(chainIds) || !chainIds.length)
      throw new WalletError('UNSUPPORTED_CHAIN', 'Select one or more configured EVM networks.');
    const requestedChainIds: number[] = [...new Set<number>(chainIds)];
    for (const id of requestedChainIds) requireChain(id);
    const requestedSet = new Set<number>(requestedChainIds);

    const response = await this.post(
      this.environment.indexerUrl,
      'webrpc@v0.31.2;gen-typescript@v0.23.1;sequence-indexer@v0.4.0',
      JSON.stringify({
        chainIds: requestedChainIds,
        filter: { accountAddresses: [address], omitNativeBalances: false, contractStatus: 'ALL' },
        omitMetadata: false,
        page: { page, pageSize: 40 }
      })
    );
    const result = await readIndexerBody(response, responseSchema);
    const items: EvmBalance[] = [];
    const errors: { chainId: number; message: string }[] = [];
    for (const [native, groups] of [
      [true, result.nativeBalances],
      [false, result.balances]
    ] as const) {
      for (const group of groups) {
        if (!requestedSet.has(group.chainId)) continue;
        // A failed network is reported, and any rows it still answered with are kept.
        if (group.errorReason) errors.push({ chainId: group.chainId, message: group.errorReason });
        else if (!group.results)
          errors.push({ chainId: group.chainId, message: 'No balance result returned.' });
        for (const row of group.results ?? []) {
          // An error row need not name the wallet or chain.
          if (row.errorReason) {
            errors.push({ chainId: group.chainId, message: row.errorReason });
            continue;
          }
          if (
            row.chainId !== group.chainId ||
            row.accountAddress.toLowerCase() !== address.toLowerCase()
          )
            throw new WalletError(
              'INVALID_RESPONSE',
              'Indexer returned balances for a different wallet or network.',
              502
            );
          if (!native && row.contractType !== 'ERC20') continue;
          const chain = requireChain(row.chainId);
          const amount = row.balance ?? row.balanceWei;
          if (
            amount === undefined ||
            (!native && !(row.contractAddress && isAddress(row.contractAddress, { strict: false })))
          )
            throw new WalletError('INVALID_RESPONSE', 'Incomplete token balance response.', 502);
          items.push({
            chainId: row.chainId,
            asset: native ? 'native' : getAddress(row.contractAddress!),
            name: native
              ? (row.name ?? chain.displayName)
              : (row.contractInfo?.name ?? 'Unknown token'),
            symbol: native
              ? (row.symbol ?? chain.nativeTokenSymbol)
              : (row.contractInfo?.symbol ?? 'TOKEN'),
            balance: amount,
            decimals: native ? 18 : row.contractInfo?.decimals,
            balanceUSD: row.balanceUSD
          });
        }
      }
    }
    for (const chainId of requestedChainIds)
      if (!result.nativeBalances.some((group) => group.chainId === chainId))
        errors.push({ chainId, message: 'Native balance unavailable.' });
    return {
      items,
      errors,
      nextPage: result.page?.more ? page + 1 : undefined,
      fetchedAt: new Date().toISOString()
    };
  }
}
