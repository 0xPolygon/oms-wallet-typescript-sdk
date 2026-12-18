import type { Account, Identity } from '../generated/waas.gen.js';
import type { LinkedAccount, OMSWalletIdentity } from '../types/accounts.js';

import { IdentityType } from '../generated/waas.gen.js';
import { invalidResponseError } from './invalidResponse.js';

const identityTypes = new Set<string>(Object.values(IdentityType));

export function fromGeneratedIdentity(identity: Identity | undefined): OMSWalletIdentity {
  if (!identity || typeof identity.type !== 'string' || typeof identity.sub !== 'string') {
    throw invalidResponseError('Identity is missing required fields');
  }
  return identity.iss
    ? { type: identity.type, issuer: identity.iss, subject: identity.sub }
    : { type: identity.type, subject: identity.sub };
}

export function toGeneratedIdentity(identity: OMSWalletIdentity): Identity {
  if (!identityTypes.has(identity.type)) {
    throw new Error(`Unsupported identity type: ${String(identity.type)}`);
  }
  if (typeof identity.subject !== 'string' || !identity.subject) {
    throw new Error('identity.subject is required');
  }
  return {
    type: identity.type as IdentityType,
    ...(identity.issuer ? { iss: identity.issuer } : {}),
    sub: identity.subject
  };
}

export function fromGeneratedAccount(account: Account): LinkedAccount {
  if (
    !account ||
    typeof account.walletId !== 'string' ||
    typeof account.linkedAt !== 'string' ||
    typeof account.isCaller !== 'boolean'
  ) {
    throw invalidResponseError('Account is missing required fields');
  }
  return {
    identity: fromGeneratedIdentity(account.identity),
    walletId: account.walletId,
    ...(account.email ? { email: account.email } : {}),
    linkedAt: account.linkedAt,
    isCaller: account.isCaller
  };
}
