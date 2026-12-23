import type { Address } from 'viem';

import { isAddress } from 'viem';

import type { Grant, GrantUsage, SessionInfo } from '../generated/waas.gen.js';
import type {
  RemoteAccessSession,
  SmartSessionGrant,
  SmartSessionGrantUsage,
  SmartSessionRuleOperation
} from '../types/accessGrant.js';

import { OMSWalletValidationError } from '../errors.js';
import { GrantKind, RuleOperation } from '../generated/waas.gen.js';
import { requireAddressChecksum } from './evmAddress.js';
import { invalidResponseError } from './invalidResponse.js';

export function toGeneratedSmartSessionGrant(grant: SmartSessionGrant, index: number): Grant {
  requireKnownGrantFields(grant, `grants[${index}]`);
  requireGrantAddressChecksums(grant, `grants[${index}]`);
  switch (grant.kind) {
    case 'nativeTransfer':
      return {
        kind: GrantKind.NativeTransfer,
        nativeTransfer: {
          to:
            grant.to === undefined
              ? undefined
              : typeof grant.to === 'string'
                ? [grant.to]
                : [...grant.to],
          limit: grant.limit.toString()
        }
      };
    case 'erc20Transfer':
      return {
        kind: GrantKind.ERC20Transfer,
        erc20Transfer: {
          token: grant.token,
          to: grant.to,
          limit: grant.limit.toString(),
          cumulative: grant.cumulative
        }
      };
    case 'contractCall':
      return {
        kind: GrantKind.ContractCall,
        contractCall: {
          to: grant.to,
          signature: grant.signature,
          params: grant.params?.map((param) => ({
            name: param.name,
            type: param.type,
            operation: toRuleOperation(param.operation),
            value: param.value,
            cumulative: param.cumulative
          }))
        }
      };
    case 'typedDataSign':
      return {
        kind: GrantKind.TypedDataSign,
        typedDataSign: {
          domain: {
            name: grant.domain.name,
            version: grant.domain.version,
            chainId: grant.domain.chainId.toString(),
            verifyingContract: grant.domain.verifyingContract,
            salt: grant.domain.salt
          },
          types: grant.types,
          primaryType: grant.primaryType,
          fields: grant.fields?.map((field) => ({
            path: field.path,
            operation: toRuleOperation(field.operation),
            value: field.value,
            cumulative: field.cumulative
          })),
          maxUses: grant.maxUses,
          window: grant.window && {
            start: grant.window.start,
            duration: grant.window.duration,
            maxUses: grant.window.maxUses
          }
        }
      };
    default:
      throw new OMSWalletValidationError({
        message: `Grant kind ${JSON.stringify(grant.kind)} cannot be authorized by this SDK version`
      });
  }
}

const constraintFields = ['operation', 'value', 'cumulative'];
const grantFields: Readonly<Record<Exclude<SmartSessionGrant['kind'], 'unknown'>, string[]>> = {
  nativeTransfer: ['kind', 'to', 'limit'],
  erc20Transfer: ['kind', 'token', 'to', 'limit', 'cumulative'],
  contractCall: ['kind', 'to', 'signature', 'params'],
  typedDataSign: ['kind', 'domain', 'types', 'primaryType', 'fields', 'maxUses', 'window']
};

/**
 * Refuses a field the grant's kind does not have: left out of the request, a misspelled limit or
 * recipient would authorize more than was asked for.
 */
function requireKnownGrantFields(grant: SmartSessionGrant, field: string): void {
  const check = (value: object | undefined, path: string, known: string[]) => {
    const unknown = Object.keys(value ?? {}).find((key) => !known.includes(key));
    if (unknown !== undefined) {
      throw new OMSWalletValidationError({ message: `${path}.${unknown} is not a grant field` });
    }
  };
  if (grant.kind === 'unknown' || !Object.hasOwn(grantFields, grant.kind)) return;
  check(grant, field, grantFields[grant.kind]);
  if (grant.kind === 'contractCall') {
    grant.params?.forEach((param, i) =>
      check(param, `${field}.params[${i}]`, ['name', 'type', ...constraintFields])
    );
  }
  if (grant.kind === 'typedDataSign') {
    check(grant.domain, `${field}.domain`, [
      'name',
      'version',
      'chainId',
      'verifyingContract',
      'salt'
    ]);
    grant.fields?.forEach((constraint, i) =>
      check(constraint, `${field}.fields[${i}]`, ['path', ...constraintFields])
    );
    check(grant.window, `${field}.window`, ['start', 'duration', 'maxUses']);
  }
}

/** Checks the addresses a grant gives access to. */
function requireGrantAddressChecksums(grant: SmartSessionGrant, field: string): void {
  switch (grant.kind) {
    case 'nativeTransfer':
      if (typeof grant.to === 'string') requireAddressChecksum(grant.to, `${field}.to`);
      else grant.to?.forEach((to, i) => requireAddressChecksum(to, `${field}.to[${i}]`));
      break;
    case 'erc20Transfer':
      requireAddressChecksum(grant.token, `${field}.token`);
      requireAddressChecksum(grant.to, `${field}.to`);
      break;
    case 'contractCall':
      requireAddressChecksum(grant.to, `${field}.to`);
      grant.params?.forEach((param, i) => {
        if (param.type === 'address') {
          requireAddressChecksum(param.value, `${field}.params[${i}].value`);
        }
      });
      break;
  }
}

/**
 * Reads a grant WaaS returned. Shape only: WaaS validated it when it was authorized. A kind this SDK
 * does not know is returned as `unknown`, so one new grant does not make a whole session unreadable.
 */
export function fromGeneratedSmartSessionGrant(grant: Grant | undefined): SmartSessionGrant {
  if (!grant || typeof grant.kind !== 'string') {
    throw invalidResponseError('Session contains an invalid grant');
  }
  switch (grant.kind) {
    case GrantKind.NativeTransfer: {
      const native = requireGrantBody(grant.nativeTransfer);
      if (native.to !== undefined && native.to !== null && !Array.isArray(native.to)) {
        throw invalidResponseError('Session contains an invalid native transfer recipient');
      }
      return {
        kind: 'nativeTransfer',
        to: native.to?.map((to) => ethereumAddress(to, 'native transfer recipient')),
        limit: unsignedBigInt(native.limit, 'native transfer limit')
      };
    }
    case GrantKind.ERC20Transfer: {
      const erc20 = requireGrantBody(grant.erc20Transfer);
      return {
        kind: 'erc20Transfer',
        token: ethereumAddress(erc20.token, 'ERC-20 token'),
        to:
          erc20.to === undefined || erc20.to === null
            ? undefined
            : ethereumAddress(erc20.to, 'ERC-20 recipient'),
        limit: unsignedBigInt(erc20.limit, 'ERC-20 transfer limit'),
        cumulative: erc20.cumulative
      };
    }
    case GrantKind.ContractCall: {
      const call = requireGrantBody(grant.contractCall);
      return {
        kind: 'contractCall',
        to: ethereumAddress(call.to, 'contract'),
        signature: requireString(call.signature, 'contract method signature'),
        params: optionalArray(call.params, 'contract call constraints')?.map((param) => ({
          name: requireString(param?.name, 'contract call constraint'),
          type: requireString(param?.type, 'contract call constraint'),
          operation: fromRuleOperation(param?.operation),
          value: requireString(param?.value, 'contract call constraint'),
          cumulative: param?.cumulative ?? undefined
        }))
      };
    }
    case GrantKind.TypedDataSign: {
      const typed = requireGrantBody(grant.typedDataSign);
      const domain = requireGrantBody(typed.domain);
      const chainId = Number(domain.chainId);
      if (!Number.isSafeInteger(chainId) || chainId <= 0 || chainId.toString() !== domain.chainId) {
        throw invalidResponseError('Session contains an invalid typed-data chain ID');
      }
      if (!typed.types || typeof typed.types !== 'object' || Array.isArray(typed.types)) {
        throw invalidResponseError('Session contains invalid typed-data types');
      }
      return {
        kind: 'typedDataSign',
        domain: {
          name: domain.name ?? undefined,
          version: domain.version ?? undefined,
          chainId,
          verifyingContract:
            domain.verifyingContract === undefined || domain.verifyingContract === null
              ? undefined
              : ethereumAddress(domain.verifyingContract, 'typed-data verifying contract'),
          salt: domain.salt === undefined || domain.salt === null ? undefined : hex32(domain.salt)
        },
        types: typed.types,
        primaryType: requireString(typed.primaryType, 'typed-data primary type'),
        fields: optionalArray(typed.fields, 'typed-data constraints')?.map((field) => ({
          path: requireString(field?.path, 'typed-data constraint'),
          operation: fromRuleOperation(field?.operation),
          value: requireString(field?.value, 'typed-data constraint'),
          cumulative: field?.cumulative ?? undefined
        })),
        maxUses: typed.maxUses ?? undefined,
        window: typed.window
          ? {
              start: requireString(typed.window.start, 'typed-data window'),
              duration: count(typed.window.duration, 'typed-data window'),
              maxUses: count(typed.window.maxUses, 'typed-data window')
            }
          : undefined
      };
    }
    default:
      return { kind: 'unknown', wireKind: grant.kind };
  }
}

export function fromGeneratedRemoteAccessSession(
  session: SessionInfo | undefined
): RemoteAccessSession {
  if (
    !session ||
    !session.sessionId?.trim() ||
    !session.walletId?.trim() ||
    !session.expiresAt?.trim() ||
    !Array.isArray(session.grants?.entries)
  ) {
    throw invalidResponseError('Session response is missing required fields');
  }
  const chainId = Number(session.chainId);
  if (!Number.isSafeInteger(chainId) || chainId <= 0 || chainId.toString() !== session.chainId) {
    throw invalidResponseError('Session contains an invalid chain ID');
  }
  return {
    sessionId: session.sessionId,
    walletId: session.walletId,
    signerAddress: ethereumAddress(session.signerAddress, 'signer address'),
    grants: session.grants.entries.map(fromGeneratedSmartSessionGrant),
    chainId,
    expiresAt: session.expiresAt
  };
}

export function fromGeneratedRemoteAccessSessions(
  sessions: SessionInfo[] | undefined
): RemoteAccessSession[] {
  if (!Array.isArray(sessions)) {
    throw invalidResponseError('Session-list response is missing sessions');
  }
  return sessions.map(fromGeneratedRemoteAccessSession);
}

export function fromGeneratedSmartSessionGrantUsage(
  usage: GrantUsage | undefined
): SmartSessionGrantUsage {
  if (!usage?.grant) throw invalidResponseError('Session usage contains an invalid grant');
  return {
    grant: fromGeneratedSmartSessionGrant(usage.grant),
    used: usage.used === undefined ? undefined : unsignedBigInt(usage.used, 'grant usage'),
    uses:
      usage.uses === undefined || usage.uses === null
        ? undefined
        : count(usage.uses, 'grant usage'),
    window: usage.window
      ? {
          index: count(usage.window.index, 'grant usage window'),
          uses: count(usage.window.uses, 'grant usage window'),
          used:
            usage.window.used === undefined || usage.window.used === null
              ? undefined
              : unsignedBigInt(usage.window.used, 'grant usage window')
        }
      : undefined
  };
}

export function fromGeneratedSmartSessionGrantUsages(
  entries: GrantUsage[] | undefined
): SmartSessionGrantUsage[] {
  if (!Array.isArray(entries)) {
    throw invalidResponseError('Session-usage response is missing entries');
  }
  return entries.map(fromGeneratedSmartSessionGrantUsage);
}

function toRuleOperation(operation: SmartSessionRuleOperation): RuleOperation {
  const generated = ruleOperations[operation];
  if (!generated) {
    throw new OMSWalletValidationError({
      message: `Constraint operation must be "equal", "notEqual", "gte" or "lte"`
    });
  }
  return generated;
}

function fromRuleOperation(operation: unknown): SmartSessionRuleOperation {
  const found = (Object.keys(ruleOperations) as SmartSessionRuleOperation[]).find(
    (key) => ruleOperations[key] === operation
  );
  if (!found) throw invalidResponseError('Session contains an invalid constraint operation');
  return found;
}

const ruleOperations: Readonly<Record<SmartSessionRuleOperation, RuleOperation>> = {
  equal: RuleOperation.Equal,
  notEqual: RuleOperation.NotEqual,
  gte: RuleOperation.Gte,
  lte: RuleOperation.Lte
};

function requireGrantBody<T>(value: T | undefined | null): T {
  if (!value || typeof value !== 'object') {
    throw invalidResponseError('Session contains an invalid grant');
  }
  return value;
}

function requireString(value: unknown, field: string): string {
  if (typeof value !== 'string') throw invalidResponseError(`Session contains an invalid ${field}`);
  return value;
}

function optionalArray<T>(value: T[] | undefined | null, field: string): T[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value)) throw invalidResponseError(`Session contains invalid ${field}`);
  return value;
}

function count(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw invalidResponseError(`Session contains an invalid ${field}`);
  }
  return value;
}

function hex32(value: string): `0x${string}` {
  if (!/^0x[0-9a-fA-F]{64}$/.test(value)) {
    throw invalidResponseError('Session contains an invalid typed-data salt');
  }
  return value as `0x${string}`;
}

function ethereumAddress(value: string, field: string): Address {
  if (!isAddress(value)) {
    throw invalidResponseError(`Session contains an invalid ${field}`);
  }
  return value;
}

function unsignedBigInt(value: string, field: string): bigint {
  try {
    const parsed = BigInt(value);
    if (parsed < 0n || parsed.toString() !== value) throw new Error();
    return parsed;
  } catch {
    throw invalidResponseError(`Session contains an invalid ${field}`);
  }
}
