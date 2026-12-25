// Minimal hand-written indexer gateway adapters for the SDK surface we expose.

import type { OMSWalletUpstreamError } from '../errors.js';
import type { Network, SolanaNetwork, TronNetwork } from '../networks.js';

import {
  OMSWalletRequestError,
  OMSWalletResponseError,
  errorMessage,
  toOMSWalletError,
  unreadableResponseMessage,
  withKeyHint
} from '../errors.js';
import { SolanaNetworks, TronNetworks } from '../networks.js';
import { IndexerOperation } from '../operations.js';
import { createDeadlineFetch } from '../signedFetch.js';
import { list, number, optional, string } from '../utils/decode.js';
import { requireEvmWalletAddress, requireNetworkId } from '../utils/requireInput.js';
import {
  contractTokenBalance,
  nativeTokenBalance,
  page,
  solanaBalance,
  solanaNetworkError,
  transaction,
  tronBalance,
  tronNetworkError
} from './indexerDecoders.js';

const IndexerWebrpcHeaderValue = 'webrpc@v0.31.2;gen-typescript@v0.23.1;sequence-indexer@v0.4.0';
const SolanaIndexerWebrpcHeaderValue =
  'webrpc@v0.31.2;gen-typescript@v0.23.1;solana-indexer-gateway@v1';
const TronIndexerWebrpcHeaderValue =
  'webrpc@v0.31.2;gen-typescript@v0.23.1;tron-indexer-gateway@v1';

export type IndexerNetworkType = 'MAINNETS' | 'TESTNETS' | 'ALL';
export type ContractVerificationStatus = 'VERIFIED' | 'UNVERIFIED' | 'ALL';

export interface TokenBalancesPage {
  page: number;
  column?: string;
  before?: unknown;
  after?: unknown;
  sort?: SortBy[];
  pageSize: number;
  more: boolean;
}

export interface TokenBalancesPageRequest {
  page?: number;
  column?: string;
  before?: unknown;
  after?: unknown;
  sort?: SortBy[];
  pageSize?: number;
}

export interface SortBy {
  column: string;
  order: 'DESC' | 'ASC';
}

export interface TokenContractInfo {
  chainId: number;
  address: string;
  source: string;
  name: string;
  type: string;
  symbol: string;
  decimals?: number;
  logoURI?: string;
  deployed: boolean;
  bytecodeHash: string;
  extensions: Record<string, unknown>;
  updatedAt: string;
  queuedAt?: string;
  status: string;
}

export interface TokenMetadataAsset {
  id?: number;
  collectionId?: number;
  tokenId?: string;
  url?: string;
  metadataField?: string;
  name?: string;
  filesize?: number;
  mimeType?: string;
  width?: number;
  height?: number;
  updatedAt?: string;
}

export interface TokenMetadata {
  chainId?: number;
  contractAddress?: string;
  tokenId: string;
  source: string;
  name: string;
  description?: string;
  image?: string;
  video?: string;
  audio?: string;
  properties?: Record<string, unknown>;
  attributes: Record<string, unknown>[];
  imageData?: string;
  externalUrl?: string;
  backgroundColor?: string;
  animationUrl?: string;
  decimals?: number;
  updatedAt?: string;
  assets?: TokenMetadataAsset[];
  status: string;
  queuedAt?: string;
  lastFetched?: string;
}

interface TokenBalanceBase {
  contractType: string;
  accountAddress: string;
  balance: string;
  chainId: number;
  balanceUSD?: string;
  priceUSD?: string;
  priceUpdatedAt?: string;
}

export interface NativeTokenBalance extends TokenBalanceBase {
  contractType: 'NATIVE';
  name: string;
  symbol: string;
  contractAddress?: undefined;
  tokenId?: undefined;
}

export interface ContractTokenBalance extends TokenBalanceBase {
  contractAddress: string;
  /** The gateway returns `tokenID`; the SDK exposes it as `tokenId`. */
  tokenId: string;
  blockHash: string;
  blockNumber: number;
  uniqueCollectibles?: string;
  isSummary?: boolean;
  contractInfo?: TokenContractInfo;
  tokenMetadata?: TokenMetadata;
}

export type TokenBalance = NativeTokenBalance | ContractTokenBalance;

export interface MetadataOptions {
  verifiedOnly?: boolean;
  unverifiedOnly?: boolean;
  includeContracts?: string[];
}

export interface GetBalancesParams {
  walletAddress: string;
  networks?: Network[];
  networkType?: IndexerNetworkType;
  contractAddresses?: string[];
  includeMetadata?: boolean;
  omitPrices?: boolean;
  tokenIds?: string[];
  contractStatus?: ContractVerificationStatus;
  page?: TokenBalancesPageRequest;
}

export interface IndexerNetworkError {
  chainId: number;
  reason: string;
}

export interface BalancesResult {
  status: number;
  page?: TokenBalancesPage;
  nativeBalances: NativeTokenBalance[];
  balances: ContractTokenBalance[];
  /** Networks that failed to answer. Their balances are missing from this result, not zero. */
  errors: IndexerNetworkError[];
}

export interface GetSolanaBalancesParams {
  walletAddress: string;
  networks?: SolanaNetwork[];
  includeMetadata?: boolean;
  omitNativeBalances?: boolean;
  mintAddresses?: string[];
  excludedMintAddresses?: string[];
}

export type SolanaVerificationStatus = 'verified' | 'unverified' | 'unknown';
export type SolanaVerificationSource = 'jupiter' | 'solflare-utl' | 'none';

export interface SolanaBalanceBase {
  network: SolanaNetwork;
  accountAddress: string;
  name: string;
  symbol: string;
  decimals: number;
  balance: string;
  formattedBalance: string;
  imageUrl?: string;
  metadataUri?: string;
  verificationStatus: SolanaVerificationStatus;
  verificationSource: SolanaVerificationSource;
  priceUSD?: string;
  balanceUSD?: string;
}

export interface SolanaNativeBalance extends SolanaBalanceBase {
  assetType: 'native';
  tokenProgram?: undefined;
  mintAddress?: undefined;
}

export interface SolanaFungibleTokenBalance extends SolanaBalanceBase {
  assetType: 'fungible-token';
  tokenProgram: 'spl-token' | 'token-2022';
  mintAddress: string;
}

export type SolanaBalance = SolanaNativeBalance | SolanaFungibleTokenBalance;

export interface SolanaNetworkError {
  network: SolanaNetwork;
  reason: string;
}

export interface SolanaBalancesResult {
  status: number;
  balances: SolanaBalance[];
  errors: SolanaNetworkError[];
}

export interface GetTronBalancesParams {
  /** Base58Check wallet address (`T…`). */
  walletAddress: string;
  /** Defaults to Tron mainnet and Nile. */
  networks?: TronNetwork[];
  includeMetadata?: boolean;
  omitNativeBalances?: boolean;
  /** Only return these TRC-20 contracts (`T…`). */
  contractAddresses?: string[];
  /** Exclude these TRC-20 contracts (`T…`). */
  excludedContractAddresses?: string[];
}

export type TronVerificationStatus = 'verified' | 'unverified' | 'unknown';

export interface TronBalanceBase {
  network: TronNetwork;
  accountAddress: string;
  name: string;
  symbol: string;
  decimals: number;
  /** Raw balance in the token's base units (sun for TRX). */
  balance: string;
  formattedBalance: string;
  imageUrl?: string;
  metadataUri?: string;
  verificationStatus: TronVerificationStatus;
  verificationSource: string;
  priceUSD?: string;
  balanceUSD?: string;
}

export interface TronNativeBalance extends TronBalanceBase {
  assetType: 'native';
  tokenStandard?: undefined;
  contractAddress?: undefined;
}

export interface TronFungibleTokenBalance extends TronBalanceBase {
  assetType: 'fungible-token';
  tokenStandard: 'trc20';
  contractAddress: string;
}

export type TronBalance = TronNativeBalance | TronFungibleTokenBalance;

export interface TronNetworkError {
  network: TronNetwork;
  reason: string;
}

export interface TronBalancesResult {
  status: number;
  balances: TronBalance[];
  errors: TronNetworkError[];
}

export interface TransactionTransfer {
  transferType: string;
  contractAddress: string;
  contractType: string;
  from: string;
  to: string;
  tokenIds?: string[];
  amounts: string[];
  logIndex: number;
  amountsUSD?: string[];
  pricesUSD?: string[];
  contractInfo?: TokenContractInfo;
  tokenMetadata?: Record<string, TokenMetadata>;
}

export interface Transaction {
  txnHash: string;
  blockNumber: number;
  blockHash: string;
  chainId: number;
  metaTxnId?: string;
  transfers: TransactionTransfer[];
  timestamp: string;
}

export interface GetTransactionHistoryParams {
  walletAddress: string;
  networks?: Network[];
  networkType?: IndexerNetworkType;
  contractAddresses?: string[];
  transactionHashes?: string[];
  metaTransactionIds?: string[];
  fromBlock?: number;
  toBlock?: number;
  tokenId?: string;
  includeMetadata?: boolean;
  omitPrices?: boolean;
  metadataOptions?: MetadataOptions;
  page?: TokenBalancesPageRequest;
}

export interface TransactionHistoryResult {
  status: number;
  page?: TokenBalancesPage;
  transactions: Transaction[];
  /** Networks that failed to answer. Their transactions are missing from this result. */
  errors: IndexerNetworkError[];
}

/** One chain's rows in an EVM gateway response. */
interface GatewayChainGroup {
  chainId: number;
  errorReason?: string;
  results?: Record<string, unknown>[];
}

interface TokenBalancesFilter {
  accountAddresses: string[];
  contractStatus?: ContractVerificationStatus;
  contractTypes?: string[];
  contractWhitelist?: string[];
  contractBlacklist?: string[];
  omitNativeBalances: boolean;
  omitPrices?: boolean;
  tokenIDs?: string[];
}

interface GetTokenBalancesDetailsRequest {
  chainIds?: number[];
  networkType?: IndexerNetworkType;
  filter: TokenBalancesFilter;
  omitMetadata?: boolean;
  page?: TokenBalancesPageRequest;
}

interface GetTokenBalancesDetailsResponse {
  page?: unknown;
  nativeBalances?: GatewayChainGroup[];
  balances?: GatewayChainGroup[];
}

// Request of the Solana and Tron indexer gateways.
interface GetNetworkBalancesRequest<Network> {
  networks: Network[];
  filter: {
    accountAddresses: string[];
    omitNativeBalances?: boolean;
    contractWhitelist?: string[];
    contractBlacklist?: string[];
  };
  omitMetadata: boolean;
}

// Response of the Solana and Tron indexer gateways.
interface GetNetworkBalancesResponse {
  balances?: unknown;
  errors?: unknown;
}

interface TransactionHistoryFilter {
  accountAddresses: string[];
  contractAddresses?: string[];
  transactionHashes?: string[];
  metaTransactionIDs?: string[];
  fromBlock?: number;
  toBlock?: number;
  tokenID?: string;
  omitPrices?: boolean;
}

interface GetTransactionHistoryRequest {
  chainIds?: number[];
  networkType?: IndexerNetworkType;
  filter: TransactionHistoryFilter;
  includeMetadata?: boolean;
  metadataOptions?: MetadataOptions;
  page?: TokenBalancesPageRequest;
}

interface GetTransactionHistoryResponse {
  page?: unknown;
  transactions?: GatewayChainGroup[];
}

interface IndexerClientEnvironment {
  indexerGatewayUrl: string;
  solanaIndexerGatewayUrl: string;
  tronIndexerGatewayUrl: string;
}

export interface IndexerClient {
  /**
   * Reads EVM balances; check `errors` for networks that did not answer. Fails with
   * `OMS_VALIDATION_ERROR`, `OMS_HTTP_ERROR` or `OMS_REQUEST_FAILED`.
   */
  getBalances(params: GetBalancesParams): Promise<BalancesResult>;
  /** Reads Solana balances. Fails with `OMS_HTTP_ERROR` or `OMS_REQUEST_FAILED`. */
  getSolanaBalances(params: GetSolanaBalancesParams): Promise<SolanaBalancesResult>;
  /** Reads Tron balances. Fails with `OMS_HTTP_ERROR` or `OMS_REQUEST_FAILED`. */
  getTronBalances(params: GetTronBalancesParams): Promise<TronBalancesResult>;
  getTransactionHistory(params: GetTransactionHistoryParams): Promise<TransactionHistoryResult>;
}

export class IndexerClientImpl implements IndexerClient {
  private publishableKey: string;
  private readonly environment: IndexerClientEnvironment;
  private readonly client = createDeadlineFetch((input, init) => fetch(input, init), 'Indexer');

  constructor(params: { publishableKey: string; environment: IndexerClientEnvironment }) {
    this.publishableKey = params.publishableKey;
    this.environment = params.environment;
  }

  /** Sends later requests with `publishableKey`, a rotated key of the same project. */
  usePublishableKey(publishableKey: string): void {
    this.publishableKey = publishableKey;
  }

  async getBalances(params: GetBalancesParams): Promise<BalancesResult> {
    const request: GetTokenBalancesDetailsRequest = {
      ...this.evmScope(IndexerOperation.getBalances, params),
      filter: {
        accountAddresses: [params.walletAddress],
        contractWhitelist: nonEmpty(params.contractAddresses),
        contractStatus: params.contractStatus,
        omitNativeBalances: false,
        omitPrices: params.omitPrices,
        tokenIDs: nonEmpty(params.tokenIds)
      },
      omitMetadata: params.includeMetadata === false,
      page: this.requestPage(params.page)
    };

    const response = await this.postJson<GetTokenBalancesDetailsResponse>(
      IndexerOperation.getBalances,
      {
        baseUrl: this.indexerGatewayUrl(),
        path: '/GetTokenBalancesDetails',
        body: JSON.stringify(request),
        headers: this.defaultHeaders()
      }
    );

    return this.decodeResponse(IndexerOperation.getBalances, response.statusCode, () => {
      const nativeRows = flattenGatewayResults(response.payload.nativeBalances);
      return {
        status: response.statusCode,
        page: optional(page)(response.payload.page, 'page'),
        nativeBalances: list(nativeTokenBalance)(
          nativeRows.filter((row) => !row.errorReason),
          'nativeBalances'
        ),
        balances: list(contractTokenBalance)(
          flattenGatewayResults(response.payload.balances),
          'balances'
        ),
        errors: networkErrors([
          // A native balance row can report its own error.
          ...(response.payload.nativeBalances ?? []).flatMap((group) => [
            group,
            ...(group.results ?? []).map((row) => ({
              chainId: row.chainId ?? group.chainId,
              errorReason: row.errorReason
            }))
          ]),
          ...(response.payload.balances ?? [])
        ])
      };
    });
  }

  async getSolanaBalances(params: GetSolanaBalancesParams): Promise<SolanaBalancesResult> {
    const request: GetNetworkBalancesRequest<SolanaNetwork> = {
      networks: params.networks ?? [SolanaNetworks.mainnet, SolanaNetworks.devnet],
      filter: {
        accountAddresses: [params.walletAddress],
        omitNativeBalances: params.omitNativeBalances,
        contractWhitelist: nonEmpty(params.mintAddresses),
        contractBlacklist: nonEmpty(params.excludedMintAddresses)
      },
      omitMetadata: params.includeMetadata === false
    };

    const response = await this.postJson<GetNetworkBalancesResponse>(
      IndexerOperation.getSolanaBalances,
      {
        baseUrl: this.environment.solanaIndexerGatewayUrl,
        path: '/GetTokenBalancesDetails',
        body: JSON.stringify(request),
        headers: this.defaultHeaders(SolanaIndexerWebrpcHeaderValue)
      }
    );

    return this.decodeResponse(IndexerOperation.getSolanaBalances, response.statusCode, () => ({
      status: response.statusCode,
      balances: list(solanaBalance)(response.payload.balances, 'balances'),
      errors: list(solanaNetworkError)(response.payload.errors, 'errors')
    }));
  }

  async getTronBalances(params: GetTronBalancesParams): Promise<TronBalancesResult> {
    const request: GetNetworkBalancesRequest<TronNetwork> = {
      networks: params.networks ?? [TronNetworks.mainnet, TronNetworks.nile],
      filter: {
        accountAddresses: [params.walletAddress],
        omitNativeBalances: params.omitNativeBalances,
        contractWhitelist: nonEmpty(params.contractAddresses),
        contractBlacklist: nonEmpty(params.excludedContractAddresses)
      },
      omitMetadata: params.includeMetadata === false
    };

    const response = await this.postJson<GetNetworkBalancesResponse>(
      IndexerOperation.getTronBalances,
      {
        baseUrl: this.environment.tronIndexerGatewayUrl,
        path: '/GetTokenBalancesDetails',
        body: JSON.stringify(request),
        headers: this.defaultHeaders(TronIndexerWebrpcHeaderValue)
      }
    );

    return this.decodeResponse(IndexerOperation.getTronBalances, response.statusCode, () => ({
      status: response.statusCode,
      balances: list(tronBalance)(response.payload.balances, 'balances'),
      errors: list(tronNetworkError)(response.payload.errors, 'errors')
    }));
  }

  async getTransactionHistory(
    params: GetTransactionHistoryParams
  ): Promise<TransactionHistoryResult> {
    const request: GetTransactionHistoryRequest = {
      ...this.evmScope(IndexerOperation.getTransactionHistory, params),
      filter: {
        accountAddresses: [params.walletAddress],
        contractAddresses: nonEmpty(params.contractAddresses),
        transactionHashes: nonEmpty(params.transactionHashes),
        metaTransactionIDs: nonEmpty(params.metaTransactionIds),
        fromBlock: params.fromBlock,
        toBlock: params.toBlock,
        tokenID: params.tokenId,
        omitPrices: params.omitPrices
      },
      includeMetadata: params.includeMetadata ?? true,
      metadataOptions: params.metadataOptions,
      page: this.requestPage(params.page)
    };

    const response = await this.postJson<GetTransactionHistoryResponse>(
      IndexerOperation.getTransactionHistory,
      {
        baseUrl: this.indexerGatewayUrl(),
        path: '/GetTransactionHistory',
        body: JSON.stringify(request),
        headers: this.defaultHeaders()
      }
    );

    return this.decodeResponse(IndexerOperation.getTransactionHistory, response.statusCode, () => ({
      status: response.statusCode,
      page: optional(page)(response.payload.page, 'page'),
      transactions: list(transaction)(
        flattenGatewayResults(response.payload.transactions),
        'transactions'
      ),
      errors: networkErrors(response.payload.transactions ?? [])
    }));
  }

  private async postJson<T>(
    operation: IndexerOperation,
    args: { baseUrl: string; path: string; body: string; headers: Record<string, string> }
  ): Promise<{ statusCode: number; payload: T }> {
    let response: { statusCode: number; body: string };
    try {
      const answer = await this.client(`${args.baseUrl.replace(/\/+$/, '')}${args.path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...args.headers },
        body: args.body
      });
      response = { statusCode: answer.status, body: await answer.text() };
    } catch (error) {
      throw new OMSWalletRequestError({
        operation,
        retryable: true,
        upstreamError: indexerRequestFailure(error),
        cause: error,
        message: errorMessage(error)
      });
    }

    let payload: T;
    if (response.statusCode < 200 || response.statusCode >= 300) {
      const errorPayload = parseJsonOrText(response.body);
      const unreadable = response.statusCode >= 500 && typeof errorPayload !== 'object';
      const message = responseErrorMessage(errorPayload, operation, response.statusCode);
      throw new OMSWalletRequestError({
        code: 'OMS_HTTP_ERROR',
        operation,
        status: response.statusCode,
        retryable: response.statusCode >= 500,
        upstreamError: indexerResponseError(errorPayload, response.statusCode, message),
        cause: errorPayload,
        message: unreadable
          ? unreadableResponseMessage(response.statusCode)
          : withKeyHint(message, response.statusCode)
      });
    }

    try {
      payload = JSON.parse(response.body) as T;
    } catch (error) {
      throw invalidJsonError(operation, response.statusCode, error);
    }

    return { statusCode: response.statusCode, payload };
  }

  /** The chains of an EVM read, after checking its input: nothing is sent for a bad one. */
  private evmScope(
    operation: IndexerOperation,
    params: { walletAddress: string; networks?: Network[]; networkType?: IndexerNetworkType }
  ): { chainIds?: number[]; networkType?: IndexerNetworkType } {
    try {
      requireEvmWalletAddress(params.walletAddress);
      if (params.networks && params.networks.length > 0) {
        return { chainIds: params.networks.map(requireNetworkId) };
      }
      return { networkType: params.networkType ?? 'MAINNETS' };
    } catch (error) {
      throw toOMSWalletError(error, operation, 'indexer');
    }
  }

  private requestPage(page: TokenBalancesPageRequest | undefined): TokenBalancesPageRequest {
    return {
      ...page,
      page: page?.page ?? 0,
      pageSize: page?.pageSize ?? 40
    };
  }

  private decodeResponse<T>(operation: IndexerOperation, status: number, decode: () => T): T {
    try {
      return decode();
    } catch (error) {
      throw invalidJsonError(operation, status, error);
    }
  }

  private indexerGatewayUrl(): string {
    return this.environment.indexerGatewayUrl;
  }

  private defaultHeaders(webrpcHeaderValue = IndexerWebrpcHeaderValue): Record<string, string> {
    const headers: Record<string, string> = {
      'Api-Key': this.publishableKey,
      Accept: 'application/json',
      Webrpc: webrpcHeaderValue
    };

    return headers;
  }
}

function invalidJsonError(
  operation: IndexerOperation,
  status: number,
  cause: unknown
): OMSWalletResponseError {
  const message = `Invalid JSON response from ${operation}`;
  return new OMSWalletResponseError({
    operation,
    status,
    upstreamError: { service: 'indexer', status, message },
    cause,
    message
  });
}

function flattenGatewayResults<T>(groups: Array<{ results?: T[] }> | undefined): T[] {
  return groups?.flatMap((group) => group.results ?? []) ?? [];
}

/** One entry per distinct network and reason, in response order. */
function networkErrors(
  entries: Array<{ chainId?: unknown; errorReason?: unknown }>
): IndexerNetworkError[] {
  const errors = new Map<string, IndexerNetworkError>();
  for (const entry of entries) {
    const reason = optional(string)(entry.errorReason, 'errorReason');
    if (!reason) continue;
    const chainId = number(entry.chainId, 'chainId');
    errors.set(`${chainId}:${reason}`, { chainId, reason });
  }
  return [...errors.values()];
}

function nonEmpty<T>(values: T[] | undefined): T[] | undefined {
  return values && values.length > 0 ? values : undefined;
}

function responseErrorMessage(
  payload: unknown,
  operation: IndexerOperation,
  status: number
): string {
  const message = gatewayErrorMessage(payload);
  if (message) {
    return message;
  }
  return `${operation} failed with HTTP ${status}`;
}

function parseJsonOrText(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    return body;
  }
}

function indexerRequestFailure(error: unknown): OMSWalletUpstreamError {
  const status = numberField(error, 'status');
  return {
    service: 'indexer',
    name: error instanceof Error ? error.name : stringField(error, 'name'),
    code: codeField(error),
    message: errorMessage(error),
    status
  };
}

function indexerResponseError(
  payload: unknown,
  status: number,
  fallbackMessage: string
): OMSWalletUpstreamError {
  return {
    service: 'indexer',
    name: stringField(payload, 'name') ?? stringField(payload, 'error'),
    code: codeField(payload),
    message: gatewayErrorMessage(payload) ?? fallbackMessage,
    cause: stringField(payload, 'cause') || undefined,
    status
  };
}

function gatewayErrorMessage(payload: unknown): string | undefined {
  return (
    stringField(payload, 'message') ?? stringField(payload, 'cause') ?? stringField(payload, 'msg')
  );
}

function stringField(source: unknown, key: string): string | undefined {
  const value = objectField(source, key);
  return typeof value === 'string' ? value : undefined;
}

function numberField(source: unknown, key: string): number | undefined {
  const value = objectField(source, key);
  return typeof value === 'number' ? value : undefined;
}

/** Reads an upstream `code`, stringifying numeric codes. */
function codeField(source: unknown): string | undefined {
  const value = objectField(source, 'code');
  if (typeof value === 'number') return String(value);
  return typeof value === 'string' ? value : undefined;
}

function objectField(source: unknown, key: string): unknown {
  return source && typeof source === 'object'
    ? (source as Record<string, unknown>)[key]
    : undefined;
}
