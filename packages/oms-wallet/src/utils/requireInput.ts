import type { Network } from '../networks.js';

import { findNetworkById } from '../networks.js';

/** Checks of caller input that TypeScript types do not enforce at runtime. */
export function requireNetworkId(network: Network): number {
  if (!network || !findNetworkById(network.id)) {
    throw new Error('network must be a value from Networks, for example Networks.amoy.');
  }
  return network.id;
}

export function requireWeiValue(value: unknown): void {
  if (value !== undefined && value !== null && typeof value !== 'bigint') {
    throw new Error(
      "value must be a bigint in wei, for example parseUnits('0.001', 18) from viem."
    );
  }
}

/** Shape only: EIP-55 checksum casing is not enforced. */
export function requireEvmWalletAddress(walletAddress: string): void {
  if (!/^0x[0-9a-fA-F]{40}$/.test(walletAddress)) {
    throw new Error(`walletAddress is not a valid EVM address: ${walletAddress}`);
  }
}
