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
import { requireEvmWalletAddress, requireNetworkId } from '../utils/requireInput.js';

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
        page: mapTokenBalancesPage(response.payload.page),
        nativeBalances: nativeRows.filter((row) => !row.errorReason).map(mapNativeTokenBalance),
        balances: flattenGatewayResults(response.payload.balances).map(mapContractTokenBalance),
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
      balances: requiredArray(response.payload.balances, 'balances').map(mapSolanaBalance),
      errors: requiredArray(response.payload.errors, 'errors').map((value) =>
        mapNetworkError(value, mapSolanaNetwork)
      )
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
      balances: requiredArray(response.payload.balances, 'balances').map(mapTronBalance),
      errors: requiredArray(response.payload.errors, 'errors').map((value) =>
        mapNetworkError(value, mapTronNetwork)
      )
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
      page: mapTokenBalancesPage(response.payload.page),
      transactions: flattenGatewayResults(response.payload.transactions).map(mapTransaction),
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
    const reason = optionalString(entry.errorReason, 'errorReason');
    if (!reason) continue;
    const chainId = requiredNumber(entry.chainId, 'chainId');
    errors.set(`${chainId}:${reason}`, { chainId, reason });
  }
  return [...errors.values()];
}

function nonEmpty<T>(values: T[] | undefined): T[] | undefined {
  return values && values.length > 0 ? values : undefined;
}

const assetTypes = ['native', 'fungible-token'] as const;

/** The fields Solana and Tron balances share. */
function mapBalanceBase<Network, Source>(
  raw: Record<string, unknown>,
  mapNetwork: (value: unknown, path: string) => Network,
  mapVerificationSource: (value: unknown, path: string) => Source
) {
  return {
    network: mapNetwork(raw.network, 'balances[].network'),
    accountAddress: requiredString(raw.accountAddress, 'balances[].accountAddress'),
    name: requiredString(raw.name, 'balances[].name'),
    symbol: requiredString(raw.symbol, 'balances[].symbol'),
    decimals: requiredNumber(raw.decimals, 'balances[].decimals'),
    balance: requiredString(raw.balance, 'balances[].balance'),
    formattedBalance: requiredString(raw.formattedBalance, 'balances[].formattedBalance'),
    imageUrl: optionalNonEmptyString(raw.imageUrl, 'balances[].imageUrl'),
    metadataUri: optionalNonEmptyString(raw.metadataUri, 'balances[].metadataUri'),
    verificationStatus: requiredStringUnion(
      raw.verificationStatus,
      'balances[].verificationStatus',
      ['verified', 'unverified', 'unknown'] as const
    ),
    verificationSource: mapVerificationSource(
      raw.verificationSource,
      'balances[].verificationSource'
    ),
    priceUSD: optionalString(raw.priceUSD, 'balances[].priceUSD'),
    balanceUSD: optionalString(raw.balanceUSD, 'balances[].balanceUSD')
  };
}

function mapSolanaBalance(value: unknown): SolanaBalance {
  const raw = asObject(value, 'balances[]');
  const assetType = requiredStringUnion(raw.assetType, 'balances[].assetType', assetTypes);
  const base: SolanaBalanceBase = mapBalanceBase(raw, mapSolanaNetwork, (source, path) =>
    requiredStringUnion(source, path, ['jupiter', 'solflare-utl', 'none'] as const)
  );

  if (assetType === 'native') {
    if (raw.tokenProgram != null || raw.mintAddress != null) {
      throw new TypeError('native balances must not include tokenProgram or mintAddress');
    }
    return { ...base, assetType };
  }

  return {
    ...base,
    assetType,
    tokenProgram: requiredStringUnion(raw.tokenProgram, 'balances[].tokenProgram', [
      'spl-token',
      'token-2022'
    ] as const),
    mintAddress: requiredString(raw.mintAddress, 'balances[].mintAddress')
  };
}

function mapSolanaNetwork(value: unknown, path: string): SolanaNetwork {
  return requiredStringUnion(value, path, [SolanaNetworks.mainnet, SolanaNetworks.devnet] as const);
}

function mapTronBalance(value: unknown): TronBalance {
  const raw = asObject(value, 'balances[]');
  const assetType = requiredStringUnion(raw.assetType, 'balances[].assetType', assetTypes);
  const base: TronBalanceBase = mapBalanceBase(raw, mapTronNetwork, requiredString);

  if (assetType === 'native') {
    if (raw.tokenStandard != null || raw.contractAddress != null) {
      throw new TypeError('native balances must not include tokenStandard or contractAddress');
    }
    return { ...base, assetType };
  }

  return {
    ...base,
    assetType,
    tokenStandard: requiredStringUnion(raw.tokenStandard, 'balances[].tokenStandard', [
      'trc20'
    ] as const),
    contractAddress: requiredString(raw.contractAddress, 'balances[].contractAddress')
  };
}

function mapTronNetwork(value: unknown, path: string): TronNetwork {
  return requiredStringUnion(value, path, [TronNetworks.mainnet, TronNetworks.nile] as const);
}

function mapNetworkError<Network>(
  value: unknown,
  mapNetwork: (value: unknown, path: string) => Network
): { network: Network; reason: string } {
  const raw = asObject(value, 'errors[]');
  return {
    network: mapNetwork(raw.network, 'errors[].network'),
    reason: requiredString(raw.reason, 'errors[].reason')
  };
}

function mapNativeTokenBalance(raw: Record<string, unknown>): NativeTokenBalance {
  return {
    contractType: 'NATIVE',
    accountAddress: requiredString(raw.accountAddress, 'nativeBalances[].accountAddress'),
    name: requiredString(raw.name, 'nativeBalances[].name'),
    symbol: requiredString(raw.symbol, 'nativeBalances[].symbol'),
    balance: requiredString(raw.balance, 'nativeBalances[].balance'),
    balanceUSD: optionalString(raw.balanceUSD, 'nativeBalances[].balanceUSD'),
    priceUSD: optionalString(raw.priceUSD, 'nativeBalances[].priceUSD'),
    priceUpdatedAt: optionalString(raw.priceUpdatedAt, 'nativeBalances[].priceUpdatedAt'),
    chainId: requiredNumber(raw.chainId, 'nativeBalances[].chainId')
  };
}

/** Re-maps the wire key `tokenID` onto the camelCase `tokenId` field. */
function mapContractTokenBalance(raw: Record<string, unknown>): ContractTokenBalance {
  return {
    contractType: requiredString(raw.contractType, 'balances[].contractType'),
    contractAddress: requiredString(raw.contractAddress, 'balances[].contractAddress'),
    accountAddress: requiredString(raw.accountAddress, 'balances[].accountAddress'),
    tokenId: requiredString(raw.tokenID, 'balances[].tokenID'),
    balance: requiredString(raw.balance, 'balances[].balance'),
    balanceUSD: optionalString(raw.balanceUSD, 'balances[].balanceUSD'),
    priceUSD: optionalString(raw.priceUSD, 'balances[].priceUSD'),
    priceUpdatedAt: optionalString(raw.priceUpdatedAt, 'balances[].priceUpdatedAt'),
    blockHash: requiredString(raw.blockHash, 'balances[].blockHash'),
    blockNumber: requiredNumber(raw.blockNumber, 'balances[].blockNumber'),
    chainId: requiredNumber(raw.chainId, 'balances[].chainId'),
    uniqueCollectibles: optionalString(raw.uniqueCollectibles, 'balances[].uniqueCollectibles'),
    isSummary: optionalBoolean(raw.isSummary, 'balances[].isSummary'),
    contractInfo: raw.contractInfo == null ? undefined : mapTokenContractInfo(raw.contractInfo),
    tokenMetadata: raw.tokenMetadata == null ? undefined : mapTokenMetadata(raw.tokenMetadata)
  };
}

function mapTransaction(raw: Record<string, unknown>): Transaction {
  return {
    txnHash: requiredString(raw.txnHash, 'transactions[].txnHash'),
    blockNumber: requiredNumber(raw.blockNumber, 'transactions[].blockNumber'),
    blockHash: requiredString(raw.blockHash, 'transactions[].blockHash'),
    chainId: requiredNumber(raw.chainId, 'transactions[].chainId'),
    metaTxnId: optionalString(raw.metaTxnID, 'transactions[].metaTxnID'),
    transfers: requiredArray(raw.transfers, 'transactions[].transfers').map(mapTransactionTransfer),
    timestamp: requiredString(raw.timestamp, 'transactions[].timestamp')
  };
}

function mapTransactionTransfer(value: unknown): TransactionTransfer {
  const raw = asObject(value, 'transactions[].transfers[]');
  return {
    transferType: requiredString(raw.transferType, 'transactions[].transfers[].transferType'),
    contractAddress: requiredString(
      raw.contractAddress,
      'transactions[].transfers[].contractAddress'
    ),
    contractType: requiredString(raw.contractType, 'transactions[].transfers[].contractType'),
    from: requiredString(raw.from, 'transactions[].transfers[].from'),
    to: requiredString(raw.to, 'transactions[].transfers[].to'),
    tokenIds: optionalStringArray(raw.tokenIds, 'transactions[].transfers[].tokenIds'),
    amounts: requiredStringArray(raw.amounts, 'transactions[].transfers[].amounts'),
    logIndex: requiredNumber(raw.logIndex, 'transactions[].transfers[].logIndex'),
    amountsUSD: optionalStringArray(raw.amountsUSD, 'transactions[].transfers[].amountsUSD'),
    pricesUSD: optionalStringArray(raw.pricesUSD, 'transactions[].transfers[].pricesUSD'),
    contractInfo: raw.contractInfo == null ? undefined : mapTokenContractInfo(raw.contractInfo),
    tokenMetadata: raw.tokenMetadata == null ? undefined : mapTokenMetadataRecord(raw.tokenMetadata)
  };
}

function mapTokenMetadataRecord(value: unknown): Record<string, TokenMetadata> {
  const raw = asObject(value, 'transactions[].transfers[].tokenMetadata');
  return Object.fromEntries(
    Object.entries(raw).map(([tokenId, metadata]) => [tokenId, mapTokenMetadata(metadata)])
  );
}

function mapTokenBalancesPage(value: unknown): TokenBalancesPage | undefined {
  if (value == null) return undefined;
  const raw = asObject(value, 'page');
  const sort = optionalArrayOrUndefined(raw.sort, 'page.sort');
  return {
    page: requiredNumber(raw.page, 'page.page'),
    column: optionalString(raw.column, 'page.column'),
    before: raw.before ?? undefined,
    after: raw.after ?? undefined,
    sort: sort?.map((item, index) => {
      const entry = asObject(item, `page.sort[${index}]`);
      const order = requiredString(entry.order, `page.sort[${index}].order`);
      if (order !== 'DESC' && order !== 'ASC') {
        throw new TypeError(`page.sort[${index}].order must be DESC or ASC`);
      }
      return {
        column: requiredString(entry.column, `page.sort[${index}].column`),
        order
      };
    }),
    pageSize: requiredNumber(raw.pageSize, 'page.pageSize'),
    more: requiredBoolean(raw.more, 'page.more')
  };
}

function mapTokenContractInfo(value: unknown): TokenContractInfo {
  const raw = asObject(value, 'contractInfo');
  return {
    chainId: requiredNumber(raw.chainId, 'contractInfo.chainId'),
    address: requiredString(raw.address, 'contractInfo.address'),
    source: requiredString(raw.source, 'contractInfo.source'),
    name: requiredString(raw.name, 'contractInfo.name'),
    type: requiredString(raw.type, 'contractInfo.type'),
    symbol: requiredString(raw.symbol, 'contractInfo.symbol'),
    decimals: optionalNumber(raw.decimals, 'contractInfo.decimals'),
    logoURI: optionalString(raw.logoURI, 'contractInfo.logoURI'),
    deployed: requiredBoolean(raw.deployed, 'contractInfo.deployed'),
    bytecodeHash: requiredString(raw.bytecodeHash, 'contractInfo.bytecodeHash'),
    extensions: asObject(raw.extensions, 'contractInfo.extensions'),
    updatedAt: requiredString(raw.updatedAt, 'contractInfo.updatedAt'),
    queuedAt: optionalString(raw.queuedAt, 'contractInfo.queuedAt'),
    status: requiredString(raw.status, 'contractInfo.status')
  };
}

function mapTokenMetadata(value: unknown): TokenMetadata {
  const raw = asObject(value, 'tokenMetadata');
  const assets = optionalArrayOrUndefined(raw.assets, 'tokenMetadata.assets');
  return {
    chainId: optionalNumber(raw.chainId, 'tokenMetadata.chainId'),
    contractAddress: optionalString(raw.contractAddress, 'tokenMetadata.contractAddress'),
    tokenId: requiredString(raw.tokenId, 'tokenMetadata.tokenId'),
    source: requiredString(raw.source, 'tokenMetadata.source'),
    name: requiredString(raw.name, 'tokenMetadata.name'),
    description: optionalString(raw.description, 'tokenMetadata.description'),
    image: optionalString(raw.image, 'tokenMetadata.image'),
    video: optionalString(raw.video, 'tokenMetadata.video'),
    audio: optionalString(raw.audio, 'tokenMetadata.audio'),
    properties: optionalObject(raw.properties, 'tokenMetadata.properties'),
    attributes: requiredObjectArray(raw.attributes, 'tokenMetadata.attributes'),
    imageData: optionalString(raw.image_data, 'tokenMetadata.image_data'),
    externalUrl: optionalString(raw.external_url, 'tokenMetadata.external_url'),
    backgroundColor: optionalString(raw.background_color, 'tokenMetadata.background_color'),
    animationUrl: optionalString(raw.animation_url, 'tokenMetadata.animation_url'),
    decimals: optionalNumber(raw.decimals, 'tokenMetadata.decimals'),
    updatedAt: optionalString(raw.updatedAt, 'tokenMetadata.updatedAt'),
    assets: assets?.map(mapTokenMetadataAsset),
    status: requiredString(raw.status, 'tokenMetadata.status'),
    queuedAt: optionalString(raw.queuedAt, 'tokenMetadata.queuedAt'),
    lastFetched: optionalString(raw.lastFetched, 'tokenMetadata.lastFetched')
  };
}

function mapTokenMetadataAsset(value: unknown): TokenMetadataAsset {
  const raw = asObject(value, 'tokenMetadata.assets[]');
  return {
    id: optionalNumber(raw.id, 'tokenMetadata.assets[].id'),
    collectionId: optionalNumber(raw.collectionId, 'tokenMetadata.assets[].collectionId'),
    tokenId: optionalString(raw.tokenId, 'tokenMetadata.assets[].tokenId'),
    url: optionalString(raw.url, 'tokenMetadata.assets[].url'),
    metadataField: optionalString(raw.metadataField, 'tokenMetadata.assets[].metadataField'),
    name: optionalString(raw.name, 'tokenMetadata.assets[].name'),
    filesize: optionalNumber(raw.filesize, 'tokenMetadata.assets[].filesize'),
    mimeType: optionalString(raw.mimeType, 'tokenMetadata.assets[].mimeType'),
    width: optionalNumber(raw.width, 'tokenMetadata.assets[].width'),
    height: optionalNumber(raw.height, 'tokenMetadata.assets[].height'),
    updatedAt: optionalString(raw.updatedAt, 'tokenMetadata.assets[].updatedAt')
  };
}

function asObject(value: unknown, path: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TypeError(`${path} must be an object`);
  }
  return value as Record<string, unknown>;
}

function optionalObject(value: unknown, path: string): Record<string, unknown> | undefined {
  return value == null ? undefined : asObject(value, path);
}

function requiredString(value: unknown, path: string): string {
  if (typeof value !== 'string') {
    throw new TypeError(`${path} must be a string`);
  }
  return value;
}

function optionalString(value: unknown, path: string): string | undefined {
  return value == null ? undefined : requiredString(value, path);
}

function optionalNonEmptyString(value: unknown, path: string): string | undefined {
  const stringValue = optionalString(value, path);
  return stringValue === '' ? undefined : stringValue;
}

function requiredStringUnion<const Value extends string>(
  value: unknown,
  path: string,
  allowed: readonly Value[]
): Value {
  const stringValue = requiredString(value, path);
  if (!allowed.includes(stringValue as Value)) {
    throw new TypeError(`${path} must be one of ${allowed.join(', ')}`);
  }
  return stringValue as Value;
}

function requiredNumber(value: unknown, path: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new TypeError(`${path} must be a finite number`);
  }
  return value;
}

function optionalNumber(value: unknown, path: string): number | undefined {
  return value == null ? undefined : requiredNumber(value, path);
}

function requiredBoolean(value: unknown, path: string): boolean {
  if (typeof value !== 'boolean') {
    throw new TypeError(`${path} must be a boolean`);
  }
  return value;
}

function optionalBoolean(value: unknown, path: string): boolean | undefined {
  return value == null ? undefined : requiredBoolean(value, path);
}

function requiredArray(value: unknown, path: string): unknown[] {
  if (!Array.isArray(value)) {
    throw new TypeError(`${path} must be an array`);
  }
  return value;
}

function optionalArrayOrUndefined(value: unknown, path: string): unknown[] | undefined {
  return value == null ? undefined : requiredArray(value, path);
}

function requiredStringArray(value: unknown, path: string): string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    throw new TypeError(`${path} must be an array of strings`);
  }
  return value;
}

function optionalStringArray(value: unknown, path: string): string[] | undefined {
  return value == null ? undefined : requiredStringArray(value, path);
}

function requiredObjectArray(value: unknown, path: string): Record<string, unknown>[] {
  return requiredArray(value, path).map((item, index) => asObject(item, `${path}[${index}]`));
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
