import type { SmartSessionGrant } from '@polygonlabs/oms-wallet';
import { getAddress, isAddress } from 'viem';

import type { RecipientScope } from './api.js';
import type { SmartSessionAsset } from './networks.js';

export const MAX_SMART_SESSION_GRANTS = 127;

/** The grant kinds this example requests; a session read back may carry others. */
export type TransferGrant = Extract<
  SmartSessionGrant,
  { kind: 'nativeTransfer' | 'erc20Transfer' }
>;

export function isTransferGrant(grant: SmartSessionGrant): grant is TransferGrant {
  return grant.kind === 'nativeTransfer' || grant.kind === 'erc20Transfer';
}

/** A grant's recipients as a list: a single address is accepted when authorizing. */
export function recipientList<T extends string>(to: T | ReadonlyArray<T>): T[] {
  return typeof to === 'string' ? [to] : [...to];
}

export function validateRecipientScope(
  scope: RecipientScope,
  assetKind: SmartSessionAsset['kind']
): RecipientScope {
  if (scope?.mode === 'any') return { mode: 'any' };
  if (scope?.mode !== 'specific' || !Array.isArray(scope.recipients)) {
    throw new Error('Choose specific receivers or any receiver');
  }
  if (scope.recipients.length === 0) throw new Error('Add at least one receiver');
  if (scope.recipients.length > MAX_SMART_SESSION_GRANTS) {
    throw new Error(`A smart session supports at most ${MAX_SMART_SESSION_GRANTS} grants`);
  }

  const recipients = scope.recipients.map((recipient, index) => {
    if (!isAddress(recipient)) throw new Error(`Receiver ${index + 1} is not a valid address`);
    return getAddress(recipient);
  });
  if (new Set(recipients.map((recipient) => recipient.toLowerCase())).size !== recipients.length) {
    throw new Error('Each receiver must be unique');
  }
  return { mode: 'specific', recipients };
}

export function createSmartSessionGrants(
  asset: SmartSessionAsset,
  recipientScope: RecipientScope,
  allowance: bigint
): SmartSessionGrant[] {
  const scope = validateRecipientScope(recipientScope, asset.kind);
  if (asset.kind === 'native') {
    // One grant: the receivers share the native budget.
    return [
      scope.mode === 'any'
        ? { kind: 'nativeTransfer', limit: allowance }
        : { kind: 'nativeTransfer', to: scope.recipients as `0x${string}`[], limit: allowance }
    ];
  }
  if (scope.mode === 'any') {
    return [
      {
        kind: 'erc20Transfer',
        token: asset.tokenAddress,
        limit: allowance,
        cumulative: true
      }
    ];
  }
  return scope.recipients.map((recipient) => ({
    kind: 'erc20Transfer',
    token: asset.tokenAddress,
    to: recipient as `0x${string}`,
    limit: allowance,
    cumulative: true
  }));
}
