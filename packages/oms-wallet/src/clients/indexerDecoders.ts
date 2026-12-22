// How each part of an indexer gateway response is read into the public types.

import type { Decode } from '../utils/decode.js';
import type {
  ContractTokenBalance,
  NativeTokenBalance,
  SolanaBalance,
  SolanaBalanceBase,
  SolanaFungibleTokenBalance,
  SolanaNetworkError,
  SortBy,
  TokenBalancesPage,
  TokenContractInfo,
  TokenMetadata,
  TokenMetadataAsset,
  Transaction,
  TransactionTransfer,
  TronBalance,
  TronBalanceBase,
  TronFungibleTokenBalance,
  TronNetworkError
} from './indexerClient.js';

import { SolanaNetworks, TronNetworks } from '../networks.js';
import { boolean, list, number, object, oneOf, optional, record, string } from '../utils/decode.js';

const optionalString = optional(string);
const optionalNumber = optional(number);
const optionalStrings = optional(list(string));
/** Cursors are passed back as they came. */
const cursor: Decode<unknown> = (value) => value ?? undefined;

export const page = object<TokenBalancesPage>(
  {
    page: number,
    column: optionalString,
    before: cursor,
    after: cursor,
    sort: optional(list(object<SortBy>({ column: string, order: oneOf('DESC', 'ASC') }))),
    pageSize: number,
    more: boolean
  },
  'page'
);

const contractInfo = object<TokenContractInfo>(
  {
    chainId: number,
    address: string,
    source: string,
    name: string,
    type: string,
    symbol: string,
    decimals: optionalNumber,
    logoURI: optionalString,
    deployed: boolean,
    bytecodeHash: string,
    extensions: record,
    updatedAt: string,
    queuedAt: optionalString,
    status: string
  },
  'contractInfo'
);

const metadataAsset = object<TokenMetadataAsset>(
  {
    id: optionalNumber,
    collectionId: optionalNumber,
    tokenId: optionalString,
    url: optionalString,
    metadataField: optionalString,
    name: optionalString,
    filesize: optionalNumber,
    mimeType: optionalString,
    width: optionalNumber,
    height: optionalNumber,
    updatedAt: optionalString
  },
  'tokenMetadata.assets[]'
);

const tokenMetadata = object<TokenMetadata>(
  {
    chainId: optionalNumber,
    contractAddress: optionalString,
    tokenId: string,
    source: string,
    name: string,
    description: optionalString,
    image: optionalString,
    video: optionalString,
    audio: optionalString,
    properties: optional(record),
    attributes: list(record),
    imageData: ['image_data', optionalString],
    externalUrl: ['external_url', optionalString],
    backgroundColor: ['background_color', optionalString],
    animationUrl: ['animation_url', optionalString],
    decimals: optionalNumber,
    updatedAt: optionalString,
    assets: optional(list(metadataAsset)),
    status: string,
    queuedAt: optionalString,
    lastFetched: optionalString
  },
  'tokenMetadata'
);

const metadataByTokenId: Decode<Record<string, TokenMetadata>> = (value, path) =>
  Object.fromEntries(
    Object.entries(record(value, path)).map(([tokenId, metadata]) => [
      tokenId,
      tokenMetadata(metadata, path)
    ])
  );

export const nativeTokenBalance = object<NativeTokenBalance>(
  {
    contractType: () => 'NATIVE',
    accountAddress: string,
    name: string,
    symbol: string,
    balance: string,
    balanceUSD: optionalString,
    priceUSD: optionalString,
    priceUpdatedAt: optionalString,
    chainId: number
  },
  'nativeBalances[]'
);

export const contractTokenBalance = object<ContractTokenBalance>(
  {
    contractType: string,
    contractAddress: string,
    accountAddress: string,
    tokenId: ['tokenID', string],
    balance: string,
    balanceUSD: optionalString,
    priceUSD: optionalString,
    priceUpdatedAt: optionalString,
    blockHash: string,
    blockNumber: number,
    chainId: number,
    uniqueCollectibles: optionalString,
    isSummary: optional(boolean),
    contractInfo: optional(contractInfo),
    tokenMetadata: optional(tokenMetadata)
  },
  'balances[]'
);

const transfer = object<TransactionTransfer>(
  {
    transferType: string,
    contractAddress: string,
    contractType: string,
    from: string,
    to: string,
    tokenIds: optionalStrings,
    amounts: list(string),
    logIndex: number,
    amountsUSD: optionalStrings,
    pricesUSD: optionalStrings,
    contractInfo: optional(contractInfo),
    tokenMetadata: optional(metadataByTokenId)
  },
  'transactions[].transfers[]'
);

export const transaction = object<Transaction>(
  {
    txnHash: string,
    blockNumber: number,
    blockHash: string,
    chainId: number,
    metaTxnId: ['metaTxnID', optionalString],
    transfers: list(transfer),
    timestamp: string
  },
  'transactions[]'
);

const solanaNetwork = oneOf(SolanaNetworks.mainnet, SolanaNetworks.devnet);
const tronNetwork = oneOf(TronNetworks.mainnet, TronNetworks.nile);

/** An empty string means there is none. */
const optionalUrl: Decode<string | undefined> = (value, path) =>
  optionalString(value, path) || undefined;

// The fields Solana and Tron balances share, around each one's `verificationSource`.
const sharedBalanceFields = {
  accountAddress: string,
  name: string,
  symbol: string,
  decimals: number,
  balance: string,
  formattedBalance: string,
  imageUrl: optionalUrl,
  metadataUri: optionalUrl,
  verificationStatus: oneOf('verified', 'unverified', 'unknown')
};
const sharedPriceFields = { priceUSD: optionalString, balanceUSD: optionalString };

/** A native or token balance; a native one must carry none of the token's fields. */
function assetBalance<Base, Token>(
  base: Decode<Base>,
  token: Decode<Token>,
  tokenKeys: ReadonlyArray<keyof Token & string>
) {
  return (value: unknown, path: string) => {
    const source = record(value, 'balances[]');
    const assetType = oneOf('native', 'fungible-token')(source.assetType, 'balances[].assetType');
    const shared = base(source, path);
    if (assetType === 'native') {
      if (tokenKeys.some((key) => source[key] != null)) {
        throw new TypeError(`native balances must not include ${tokenKeys.join(' or ')}`);
      }
      return { ...shared, assetType };
    }
    return { ...shared, assetType, ...token(source, path) };
  };
}

export const solanaBalance: Decode<SolanaBalance> = assetBalance(
  object<SolanaBalanceBase>(
    {
      network: solanaNetwork,
      ...sharedBalanceFields,
      verificationSource: oneOf('jupiter', 'solflare-utl', 'none'),
      ...sharedPriceFields
    },
    'balances[]'
  ),
  object<Pick<SolanaFungibleTokenBalance, 'tokenProgram' | 'mintAddress'>>(
    { tokenProgram: oneOf('spl-token', 'token-2022'), mintAddress: string },
    'balances[]'
  ),
  ['tokenProgram', 'mintAddress']
);

export const tronBalance: Decode<TronBalance> = assetBalance(
  object<TronBalanceBase>(
    {
      network: tronNetwork,
      ...sharedBalanceFields,
      verificationSource: string,
      ...sharedPriceFields
    },
    'balances[]'
  ),
  object<Pick<TronFungibleTokenBalance, 'tokenStandard' | 'contractAddress'>>(
    { tokenStandard: oneOf('trc20'), contractAddress: string },
    'balances[]'
  ),
  ['tokenStandard', 'contractAddress']
);

export const solanaNetworkError = object<SolanaNetworkError>(
  { network: solanaNetwork, reason: string },
  'errors[]'
);

export const tronNetworkError = object<TronNetworkError>(
  { network: tronNetwork, reason: string },
  'errors[]'
);
