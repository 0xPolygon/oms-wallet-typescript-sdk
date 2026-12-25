import type { IndexerClientImpl, TokenBalance } from '../clients/indexerClient.js';
import type { FeeOption as GeneratedFeeOption } from '../generated/waas.gen.js';
import type { Network, SolanaNetwork, TronNetwork } from '../networks.js';
import type { WalletOperation } from '../operations.js';
import type { FeeOptionWithBalance } from '../types/transactionTypes.js';
import type { FeeOption, FeeOptionSelection } from '../types/waas.js';

import { OMSWalletValidationError, runCallback } from '../errors.js';
import { TronNetworks } from '../networks.js';
import { FeeOptionSelector, feeOptionSelection } from '../types/transactionTypes.js';
import { fromGeneratedFeeOption } from '../utils/waasTypes.js';

export async function selectFeeOption(
  indexerClient: IndexerClientImpl,
  params: {
    operation: WalletOperation;
    /** Whose balances to show the selector. */
    walletAddress: string | undefined;
    feeOptions: GeneratedFeeOption[];
    sponsored: boolean;
    network?: Network | SolanaNetwork | TronNetwork;
    selectFeeOption?: FeeOptionSelector;
  }
): Promise<FeeOptionSelection | undefined> {
  if (params.sponsored) {
    await runCallback(params.operation, () => params.selectFeeOption?.([]));
    return undefined;
  }

  if (params.feeOptions.length === 0) {
    throw new Error('No fee options available for unsponsored transaction');
  }

  const feeOptions = params.feeOptions.map(fromGeneratedFeeOption);
  if (!params.selectFeeOption) {
    return feeOptionSelection(feeOptions[0], 0);
  }

  const options = params.network
    ? await enrichFeeOptionsWithBalances(
        indexerClient,
        params.network,
        feeOptions,
        params.walletAddress
      )
    : feeOptions.map((feeOption, index) => ({
        feeOption,
        selection: feeOptionSelection(feeOption, index)
      }));
  const select = params.selectFeeOption;
  const selected = await runCallback(params.operation, () => select(options));
  if (!selected) {
    throw new OMSWalletValidationError({
      code: 'OMS_FEE_OPTION_NOT_SELECTED',
      operation: params.operation,
      retryable: false,
      message:
        params.selectFeeOption === FeeOptionSelector.firstAvailable
          ? 'No offered fee option is covered by the balance found for this wallet. Nothing was sent. If the wallet has funds, try again.'
          : 'No fee option was selected. Nothing was sent.'
    });
  }
  return selected;
}

async function enrichFeeOptionsWithBalances(
  indexerClient: IndexerClientImpl,
  network: Network | SolanaNetwork | TronNetwork,
  feeOptions: FeeOption[],
  walletAddress: string | undefined
): Promise<FeeOptionWithBalance[]> {
  if (!walletAddress) {
    throw new Error('No active wallet session');
  }
  if (typeof network === 'string') {
    return isTronNetwork(network)
      ? enrichTronFeeOptionsWithBalances(indexerClient, network, feeOptions, walletAddress)
      : enrichSolanaFeeOptionsWithBalances(indexerClient, network, feeOptions, walletAddress);
  }

  const contractAddresses = Array.from(
    new Set(
      feeOptions
        .map((option) => normalizeAddress(option.token.contractAddress))
        .filter((address): address is string => Boolean(address))
    )
  );
  const balances = await indexerClient
    .getBalances({
      networks: [network],
      contractAddresses,
      walletAddress,
      includeMetadata: false
    })
    .catch(() => undefined);
  const nativeBalance = feeOptions.some((option) => isNativeToken(option))
    ? balances?.nativeBalances.find((balance) => balance.chainId === network.id)
    : undefined;
  const tokenBalances = new Map<string, TokenBalance | undefined>(
    contractAddresses.map((contractAddress) => [
      contractAddress,
      balances?.balances.find(
        (balance) => normalizeAddress(balance.contractAddress) === contractAddress
      )
    ])
  );

  return feeOptions.map((feeOption, index) => {
    const balance = isNativeToken(feeOption)
      ? nativeBalance
      : tokenBalances.get(normalizeAddress(feeOption.token.contractAddress) ?? '');
    const decimals = balanceDecimals(feeOption);

    return {
      feeOption,
      selection: feeOptionSelection(feeOption, index),
      balance,
      available: formatTokenAmount(balance?.balance, decimals),
      availableRaw: balance?.balance,
      decimals
    };
  });
}

function enrichSolanaFeeOptionsWithBalances(
  indexerClient: IndexerClientImpl,
  network: SolanaNetwork,
  feeOptions: FeeOption[],
  walletAddress: string
): Promise<FeeOptionWithBalance[]> {
  return enrichGatewayFeeOptionsWithBalances(
    feeOptions,
    async (tokenAddresses, omitNativeBalances) => {
      const result = await indexerClient.getSolanaBalances({
        networks: [network],
        walletAddress,
        mintAddresses: tokenAddresses,
        includeMetadata: false,
        omitNativeBalances
      });
      return result.balances
        .filter((balance) => balance.network === network)
        .map((balance) => ({ ...balance, tokenAddress: balance.mintAddress }));
    }
  );
}

function enrichTronFeeOptionsWithBalances(
  indexerClient: IndexerClientImpl,
  network: TronNetwork,
  feeOptions: FeeOption[],
  walletAddress: string
): Promise<FeeOptionWithBalance[]> {
  return enrichGatewayFeeOptionsWithBalances(
    feeOptions,
    async (tokenAddresses, omitNativeBalances) => {
      const result = await indexerClient.getTronBalances({
        networks: [network],
        walletAddress,
        contractAddresses: tokenAddresses,
        includeMetadata: false,
        omitNativeBalances
      });
      return result.balances
        .filter((balance) => balance.network === network)
        .map((balance) => ({ ...balance, tokenAddress: balance.contractAddress }));
    }
  );
}

/**
 * Shared by the Solana and Tron families: `fetchBalances` returns the network's balances, with
 * `tokenAddress` set to the mint or contract address of fungible-token entries.
 */
async function enrichGatewayFeeOptionsWithBalances(
  feeOptions: FeeOption[],
  fetchBalances: (
    tokenAddresses: string[],
    omitNativeBalances: boolean
  ) => Promise<
    Array<{
      assetType: 'native' | 'fungible-token';
      tokenAddress: string | undefined;
      balance: string;
      decimals: number;
    }>
  >
): Promise<FeeOptionWithBalance[]> {
  const tokenAddresses = Array.from(
    new Set(
      feeOptions
        .filter((option) => !isNativeToken(option))
        .map((option) => option.token.contractAddress?.trim())
        .filter((address): address is string => Boolean(address))
    )
  );
  const balances = await fetchBalances(
    tokenAddresses,
    !feeOptions.some((option) => isNativeToken(option))
  ).catch(() => undefined);
  const nativeBalance = balances?.find((balance) => balance.assetType === 'native');
  const balancesByToken = new Map(
    balances
      ?.filter((balance) => balance.assetType === 'fungible-token')
      .map((balance) => [balance.tokenAddress, balance]) ?? []
  );

  return feeOptions.map((feeOption, index) => {
    const balance = isNativeToken(feeOption)
      ? nativeBalance
      : balancesByToken.get(feeOption.token.contractAddress?.trim() ?? '');
    const decimals = balance?.decimals ?? feeOption.token.decimals;

    return {
      feeOption,
      selection: feeOptionSelection(feeOption, index),
      available: formatTokenAmount(balance?.balance, decimals),
      availableRaw: balance?.balance,
      decimals
    };
  });
}

function isNativeToken(feeOption: FeeOption): boolean {
  return (
    feeOption.token.type.toLowerCase() === 'native' ||
    (!feeOption.token.contractAddress && !feeOption.token.tokenId)
  );
}

function balanceDecimals(feeOption: FeeOption): number | undefined {
  return feeOption.token.decimals ?? (isNativeToken(feeOption) ? 18 : undefined);
}

function normalizeAddress(address: string | undefined): string | undefined {
  return address?.trim().toLowerCase() || undefined;
}

function formatTokenAmount(
  value: string | undefined,
  decimals: number | undefined
): string | undefined {
  // Without the token's decimals, base units would read as a formatted amount.
  if (value === undefined || decimals === undefined) {
    return undefined;
  }

  try {
    const raw = BigInt(value);
    const divisor = 10n ** BigInt(decimals);
    const whole = raw / divisor;
    const fraction = (raw % divisor).toString().padStart(decimals, '0').replace(/0+$/, '');
    return fraction ? `${whole}.${fraction}` : whole.toString();
  } catch {
    return undefined;
  }
}

function isTronNetwork(network: SolanaNetwork | TronNetwork): network is TronNetwork {
  return (Object.values(TronNetworks) as string[]).includes(network);
}
