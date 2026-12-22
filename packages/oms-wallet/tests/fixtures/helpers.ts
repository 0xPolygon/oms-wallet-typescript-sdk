import { vi } from 'vitest';

import { WalletClientImpl } from '../../src/clients/walletClient';
import type { CredentialSigner } from '../../src/credentialSigner';
import type { OMSWalletEnvironment } from '../../src/publishableKey';
import { MemoryStorageManager } from '../../src/storageManager';
import { testWalletAccount } from './walletAccount.js';
import { sessionStorageKeys } from '../../src/utils/constants';
import { base64UrlEncodeString } from '../../src/utils/oidcRedirect';
import type { OMSWalletSessionChangeListener, WalletClient } from '../../src/wallet';

/**
 * A credential signer with a fixed P-256 credential. It records every signed preimage, can switch
 * credentials mid-test, and reports `available` from `hasCredential` (default true, which is how
 * the SDK treats signers without `hasCredential`).
 */
export class MockSigner implements CredentialSigner {
  readonly signingAlgorithm = 'ecdsa-p256-sha256';
  readonly preimages: string[] = [];

  constructor(
    private credential = '0x04' + '11'.repeat(64),
    private readonly available = true
  ) {}

  async credentialId(): Promise<string> {
    return this.credential;
  }

  setCredential(credential: string): void {
    this.credential = credential;
  }

  async nextNonce(): Promise<string> {
    return '42';
  }

  async sign(preimage: string): Promise<string> {
    this.preimages.push(preimage);
    return '0x' + '22'.repeat(64);
  }

  async hasCredential(): Promise<boolean> {
    return this.available;
  }
}

/** A signer that signs with a new key after `clear`, as the default signer does. */
export class RotatingSigner extends MockSigner {
  private generation = 0;

  async clear(): Promise<void> {
    this.generation += 1;
    this.setCredential('0x04' + String(this.generation).padStart(2, '0').repeat(64));
  }
}

/**
 * Holds the answer of the next request of `method` until `release`. Wraps the `fetch` stubbed when
 * it is called, so call it after installing the fake.
 */
export function holdNext(method: string) {
  const realFetch = fetch;
  let held = false;
  let release!: () => void;
  let sent!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const requestSent = new Promise<void>((resolve) => (sent = resolve));
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (held || !input.toString().endsWith(`/${method}`)) return realFetch(input, init);
      held = true;
      sent();
      await gate;
      return realFetch(input, init);
    })
  );
  return { requestSent, release: () => release() };
}

export function testEnvironment(): OMSWalletEnvironment {
  return {
    walletApiUrl: 'https://wallet.example',
    indexerGatewayUrl: 'https://indexer.example',
    solanaIndexerGatewayUrl: 'https://solana-indexer.example',
    tronIndexerGatewayUrl: 'https://tron-indexer.example'
  };
}

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

/**
 * A WaaS error body: `KeyExpired` (7203) by default, or `InvalidSignature` (7201), `KeyNotFound`
 * (7202), `UsageLimitExceeded` (7205), `PreconditionFailed` (7206), `Unauthorized` (7207),
 * `WalletNotFound` (7300), `AccountNotFound` (7301), `WebrpcBadRoute` (-2).
 */
export function waasErrorResponse(
  name:
    | 'InvalidSignature'
    | 'UsageLimitExceeded'
    | 'KeyExpired'
    | 'KeyNotFound'
    | 'PreconditionFailed'
    | 'Unauthorized'
    | 'InvalidRequest'
    | 'TransactionNotFound'
    | 'InvalidFeeOption'
    | 'GuardRejected'
    | 'GuardUnavailable'
    | 'TransactionBroadcastFailed'
    | 'StepUpRequired'
    | 'CommitmentConsumed'
    | 'AnswerIncorrect'
    | 'WalletNotFound'
    | 'AccountNotFound'
    | 'WebrpcBadRoute' = 'KeyExpired'
) {
  const { code, status } = {
    InvalidSignature: { code: 7201, status: 400 },
    UsageLimitExceeded: { code: 7205, status: 429 },
    KeyExpired: { code: 7203, status: 400 },
    KeyNotFound: { code: 7202, status: 404 },
    PreconditionFailed: { code: 7206, status: 412 },
    Unauthorized: { code: 7207, status: 401 },
    InvalidRequest: { code: 7200, status: 400 },
    TransactionNotFound: { code: 7308, status: 404 },
    InvalidFeeOption: { code: 7310, status: 400 },
    GuardRejected: { code: 7315, status: 403 },
    GuardUnavailable: { code: 7316, status: 503 },
    TransactionBroadcastFailed: { code: 7311, status: 502 },
    StepUpRequired: { code: 7209, status: 401 },
    CommitmentConsumed: { code: 7008, status: 409 },
    AnswerIncorrect: { code: 7003, status: 400 },
    WalletNotFound: { code: 7300, status: 404 },
    AccountNotFound: { code: 7301, status: 404 },
    WebrpcBadRoute: { code: -2, status: 404 }
  }[name];
  return jsonResponse({ code, name, message: name, status }, status);
}

export function requestCount(fetchMock: ReturnType<typeof vi.fn>, endpoint: string): number {
  return fetchMock.mock.calls.filter(([input]) => input.toString().endsWith(endpoint)).length;
}

export function testCredential() {
  return {
    type: 'direct',
    credentialId: '0x' + '11'.repeat(32),
    expiresAt: '2099-01-01T00:00:00Z',
    isCaller: true
  };
}

/**
 * A wallet client with an active email session seeded for `walletAddress` (default an Ethereum
 * address). The session is seeded through private state, as the established fixtures do.
 */
export function createWalletWithSession(
  walletAddress = '0x1111111111111111111111111111111111111111',
  walletType?: Parameters<typeof testWalletAccount>[2],
  options: { expiresAt?: string; storage?: MemoryStorageManager; signer?: MockSigner } = {}
): WalletClientImpl {
  const wallet = new WalletClientImpl({
    publishableKey: 'publishable-key',
    projectId: 'project-id',
    environment: testEnvironment(),
    storage: options.storage ?? new MemoryStorageManager(),
    redirectAuthStorage: new MemoryStorageManager(),
    credentialSigner: options.signer ?? new MockSigner(),
    trustedPcr0s: null
  });
  const expiresAt = options.expiresAt ?? '2099-01-01T00:00:00Z';
  (wallet as any).persistSession(testWalletAccount('wallet-id', walletAddress, walletType), {
    expiresAt,
    auth: { type: 'email', email: 'user@example.com' },
    signerCredentialId: '0x04' + '11'.repeat(64),
    signerKeyType: 'ecdsa-p256-sha256',
    expiryBounds: testExpiryBounds(expiresAt)
  });
  return wallet;
}

/**
 * The lifetime cap a sign-in now would record for a `CompleteAuth` returning `expiresAt` with the
 * default 180-day lifetime. Undefined for an expiry that has passed, as a sign-in would leave it.
 */
export function testExpiryBounds(expiresAt: string): { expiryCeilingMs: number } | undefined {
  const expiresAtMs = Date.parse(expiresAt);
  if (!(expiresAtMs > Date.now())) return undefined;
  return { expiryCeilingMs: Math.max(Date.now() + 180 * 24 * 60 * 60 * 1000, expiresAtMs) };
}

/**
 * The stored-record form of `testExpiryBounds`, for seeding a stored session. A passed expiry is
 * stored as its own cap.
 */
export function testStoredExpiryBounds(expiresAt: string): { expiryCeiling: string } {
  const bounds = testExpiryBounds(expiresAt) ?? { expiryCeilingMs: Date.parse(expiresAt) };
  return { expiryCeiling: new Date(bounds.expiryCeilingMs).toISOString() };
}

/** The storage keys of the test project's session on the test wallet API. */
export const testStorageKeys = sessionStorageKeys('project-id', testEnvironment().walletApiUrl);

/** Subscribes a mock listener to `wallet`'s session changes. */
export function listenToSessionChanges(wallet: Pick<WalletClient, 'onSessionChange'>) {
  const listener = vi.fn<OMSWalletSessionChangeListener>();
  wallet.onSessionChange(listener);
  return listener;
}

/** The reasons of the session changes `listener` received, in order. */
export function sessionChangeReasons(
  listener: ReturnType<typeof listenToSessionChanges>
): string[] {
  return listener.mock.calls.map(([event]) => event.reason);
}

/** A sponsored Prepare answer for `txn-1`, with `overrides`. */
export function quoteResponse(overrides: Record<string, unknown> = {}): Response {
  return jsonResponse({
    txnId: 'txn-1',
    status: 'quoted',
    feeOptions: [],
    sponsored: true,
    expiresAt: '2099-01-01T00:00:00Z',
    ...overrides
  });
}

/** An unsigned ID token with `payload`. */
export function fakeJwt(payload: Record<string, unknown>): string {
  return [
    base64UrlEncodeString(JSON.stringify({ alg: 'none', typ: 'JWT' })),
    base64UrlEncodeString(JSON.stringify(payload)),
    'signature'
  ].join('.');
}
