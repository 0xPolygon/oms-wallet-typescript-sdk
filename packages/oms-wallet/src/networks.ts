import type { EvmChainId } from './internal/protocol/networks.js';

import { EVM_NETWORKS } from './internal/protocol/networks.js';

declare const networkBrand: unique symbol;

export interface Network {
  readonly id: number;
  readonly name: string;
  readonly nativeTokenSymbol: string;
  readonly explorerUrl: string;
  readonly displayName: string;
  readonly [networkBrand]: true;
}

export const SolanaNetworks = Object.freeze({
  devnet: 'solana:devnet',
  mainnet: 'solana:mainnet'
} as const);

export type SolanaNetwork = (typeof SolanaNetworks)[keyof typeof SolanaNetworks];

export const TronNetworks = Object.freeze({
  mainnet: 'tron:mainnet',
  nile: 'tron:nile'
} as const);

export type TronNetwork = (typeof TronNetworks)[keyof typeof TronNetworks];

interface NetworkDefinition {
  id: number;
  name: string;
  nativeTokenSymbol: string;
  explorerUrl: string;
  displayName: string;
}

function defineNetwork<const Definition extends NetworkDefinition>(
  definition: Definition
): Readonly<Definition> & Network {
  return Object.freeze(definition) as Readonly<Definition> & Network;
}

type EvmDefinition<Id extends EvmChainId> = Extract<(typeof EVM_NETWORKS)[number], { id: Id }>;

function evmNetwork<Id extends EvmChainId>(id: Id) {
  return defineNetwork(EVM_NETWORKS.find((network) => network.id === id) as EvmDefinition<Id>);
}

export const Networks = Object.freeze({
  mainnet: evmNetwork(1),
  sepolia: evmNetwork(11155111),
  polygon: evmNetwork(137),
  amoy: evmNetwork(80002),
  arbitrum: evmNetwork(42161),
  arbitrumSepolia: evmNetwork(421614),
  optimism: evmNetwork(10),
  optimismSepolia: evmNetwork(11155420),
  base: evmNetwork(8453),
  baseSepolia: evmNetwork(84532),
  bsc: evmNetwork(56),
  bscTestnet: evmNetwork(97),
  arbitrumNova: evmNetwork(42170),
  avalanche: evmNetwork(43114),
  avalancheTestnet: evmNetwork(43113),
  katana: evmNetwork(747474)
});

const supportedNetworks: readonly Network[] = Object.freeze(Object.values(Networks));
const networksById = new Map(supportedNetworks.map((network) => [network.id, network]));
const networksByName = new Map(
  supportedNetworks.map((network) => [network.name.toLowerCase(), network])
);

export function findNetworkById(chainId: number): Network | undefined {
  return networksById.get(chainId);
}

export function findNetworkByName(name: string): Network | undefined {
  return networksByName.get(name.trim().toLowerCase());
}
