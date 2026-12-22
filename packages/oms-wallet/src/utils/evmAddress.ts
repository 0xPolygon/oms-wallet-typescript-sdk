import { getAddress } from 'viem';

import type { AbiArg } from '../types/waas.js';

/**
 * Refuses an EVM address written in mixed case whose EIP-55 checksum does not match. Any other
 * value passes: shape checks belong to the caller.
 */
export function requireAddressChecksum(value: unknown, field: string): void {
  if (typeof value !== 'string') return;
  const digits = /^(?:0[xX])?([0-9a-fA-F]{40})$/.exec(value)?.[1];
  if (!digits || !/[a-f]/.test(digits) || !/[A-F]/.test(digits)) return;
  if (getAddress(`0x${digits}`).slice(2) !== digits) {
    throw new Error(
      `${field} is not a valid address: the checksum of ${value} does not match. Copy the address again from its source.`
    );
  }
}

/** Checks the addresses in contract call args, where a `tuple` value is a list of args. */
export function requireArgAddressChecksums(args: AbiArg[] | undefined): void {
  if (Array.isArray(args)) args.forEach((arg, i) => requireWireValue(arg, `args[${i}]`));
}

function requireWireValue(arg: AbiArg | undefined, field: string): void {
  const type = arg?.type;
  if (typeof type !== 'string') return;
  let value = arg?.value;
  const itemType = arrayItemType(type);
  if (itemType !== undefined) {
    // An address array may be JSON text. Text that does not parse is left for the API to refuse.
    if (type.startsWith('address[') && typeof value === 'string') value = parsedJson(value);
    if (!Array.isArray(value)) return;
    value.forEach((item, i) => requireWireValue({ type: itemType, value: item }, `${field}[${i}]`));
  } else if (type === 'tuple') {
    if (!Array.isArray(value)) return;
    value.forEach((item, i) => requireWireValue(item as AbiArg, `${field}[${i}]`));
  } else if (type === 'address') {
    requireAddressChecksum(value, field);
  }
}

function parsedJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function arrayItemType(type: string): string | undefined {
  return /^(.*)\[\d*\]$/.exec(type)?.[1];
}
