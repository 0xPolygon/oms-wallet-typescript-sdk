import type { StoredChainOperation, StoredEvmOperation, StoredOperationRecord } from '../state.js';
import type {
  EvmOperation,
  ListOperationsOptions,
  OperationPage,
  SolanaOperation,
  TronOperation,
  WalletOperation
} from '../types.js';

import { WalletError } from '../errors.js';
import { operationStateProblem } from '../state.js';

export function computeProvenUnsent(op: StoredOperationRecord): boolean {
  if (op.status === 'preparing' || op.status === 'cancelled') return true;
  if (op.status === 'expired') return op.preSubmitExpired === true;
  if (op.status === 'failed') {
    if (op.kind === 'sign' || op.kind === 'signTypedData') return false;
    // Require affirmative evidence that Execute never claimed or broadcast the transaction.
    return op.preClaimRefused === true || op.submitted === false;
  }
  return false;
}

/** Fail closed if a record breaks its status guarantees before casting it to the public type. */
function assertOperationState(op: StoredOperationRecord): void {
  const problem = operationStateProblem(op);
  if (problem) throw new WalletError('STORAGE_INTEGRITY', problem, 500);
}

/**
 * The record fields each family's view may show, beyond the ones every view has. An allow-list:
 * a record also holds the credential id and other bookkeeping that must not leave the SDK.
 */
const VIEW_FIELDS = {
  evm: ['reviewId', 'transfer', 'transaction', 'quote', 'signature', 'txnHash', 'error'],
  solana: ['network', 'reviewId', 'transfer', 'quote', 'signature', 'txnHash', 'error'],
  tron: [
    'network',
    'reviewId',
    'transfer',
    'transaction',
    'call',
    'maxQuotedFee',
    'maxBurn',
    'quote',
    'fee',
    'signature',
    'txnHash',
    'error'
  ]
} as const;

function project(op: StoredOperationRecord, family: keyof typeof VIEW_FIELDS): unknown {
  assertOperationState(op);
  const record: Readonly<Record<string, unknown>> = op;
  return {
    id: op.id,
    family,
    kind: op.kind,
    ...('chainId' in op ? { chainId: op.chainId } : {}),
    inputHash: op.inputHash,
    createdAt: op.createdAt,
    status: op.status,
    submissionMode: op.submissionMode,
    provenUnsent: computeProvenUnsent(op),
    ...(op.operatorResolved === true ? { operatorResolved: true } : {}),
    ...Object.fromEntries(
      VIEW_FIELDS[family]
        .filter((field) => record[field])
        .map((field) => [field, structuredClone(record[field])])
    ),
    ...(op.status === 'signed' && op.verified === true ? { verified: true } : {})
  };
}

export const projectEvmOperation = (op: StoredEvmOperation) => project(op, 'evm') as EvmOperation;
export const projectSolanaOperation = (op: StoredChainOperation) =>
  project(op, 'solana') as SolanaOperation;
export const projectTronOperation = (op: StoredChainOperation) =>
  project(op, 'tron') as TronOperation;

export function parseListOptions(options: ListOperationsOptions = {}): {
  status: 'open' | 'all';
  limit: number;
  offset: number;
} {
  const status = options.status ?? 'all';
  if (status !== 'open' && status !== 'all')
    throw new WalletError('INVALID_PAGE', 'status must be "open" or "all".');
  const limit = options.limit ?? 50;
  if (!Number.isInteger(limit) || limit < 1 || limit > 200)
    throw new WalletError('INVALID_PAGE', 'limit must be an integer between 1 and 200.');
  let offset = 0;
  if (options.cursor !== undefined) {
    if (typeof options.cursor !== 'string' || !/^[0-9]{1,9}$/.test(options.cursor))
      throw new WalletError('INVALID_PAGE', 'Invalid pagination cursor.');
    offset = Number(options.cursor);
  }
  return { status, limit, offset };
}

export function paginate<T extends WalletOperation>(
  items: T[],
  offset: number,
  limit: number
): OperationPage<T> {
  const slice = items.slice(offset, offset + limit);
  const nextOffset = offset + slice.length;
  return {
    items: slice,
    ...(nextOffset < items.length ? { nextCursor: String(nextOffset) } : {})
  };
}
