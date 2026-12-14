import { createHash } from 'node:crypto';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { MemoryStorageManager } from '../src/storageManager';
import { decodeOidcState } from '../src/utils/oidcRedirect';
import { xOAuthProvider } from '../src/oidc';
import { createWalletWithSession, jsonResponse, waasErrorResponse } from './fixtures/helpers.js';
vi.mock('../src/attestation', async (importOriginal) =>
  (await import('./fixtures/signInAttestation')).withoutSignInAttestation(importOriginal)
);

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

type Request = { method: string; body: Record<string, unknown> };

function stubWaas(answer: (method: string, body: Record<string, unknown>) => Response): Request[] {
  const requests: Request[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const method = input.toString().split('/').pop()!;
      const body = JSON.parse(init?.body as string) as Record<string, unknown>;
      requests.push({ method, body });
      return answer(method, body);
    })
  );
  return requests;
}

describe('linked accounts', () => {
  it('lists every page of the active wallet accounts', async () => {
    const requests = stubWaas((_, body) =>
      jsonResponse(
        body.page
          ? {
              accounts: [
                {
                  identity: { type: 'oauth2', iss: 'https://x.com', sub: '42' },
                  walletId: 'wallet-id',
                  linkedAt: '2026-12-01T00:00:00Z',
                  isCaller: false
                }
              ]
            }
          : {
              accounts: [
                {
                  identity: { type: 'email', sub: 'user@example.com' },
                  walletId: 'wallet-id',
                  email: 'user@example.com',
                  linkedAt: '0001-01-01T00:00:00Z',
                  isCaller: true
                }
              ],
              page: { cursor: 'next' }
            }
      )
    );

    const accounts = await createWalletWithSession().listAccounts();

    expect(requests.map((request) => request.body)).toEqual([
      { walletId: 'wallet-id' },
      { walletId: 'wallet-id', page: { cursor: 'next' } }
    ]);
    expect(accounts).toEqual([
      {
        identity: { type: 'email', subject: 'user@example.com' },
        walletId: 'wallet-id',
        email: 'user@example.com',
        linkedAt: '0001-01-01T00:00:00Z',
        isCaller: true
      },
      {
        identity: { type: 'oauth2', issuer: 'https://x.com', subject: '42' },
        walletId: 'wallet-id',
        linkedAt: '2026-12-01T00:00:00Z',
        isCaller: false
      }
    ]);
  });

  it('links an email with a one-time code and stays signed in', async () => {
    const requests = stubWaas((method) =>
      method === 'CommitVerifier'
        ? jsonResponse({ verifier: 'verifier-1', challenge: 'client-salt' })
        : jsonResponse({ ok: true })
    );
    const wallet = createWalletWithSession();

    await wallet.startEmailLink({ email: 'second@example.com' });
    await wallet.completeEmailLink({ code: '123456' });

    expect(requests).toEqual([
      {
        method: 'CommitVerifier',
        body: {
          identityType: 'email',
          authMode: 'otp',
          metadata: {},
          handle: 'second@example.com',
          purpose: 'link'
        }
      },
      {
        method: 'LinkAccount',
        body: {
          walletIds: ['wallet-id'],
          identityType: 'email',
          authMode: 'otp',
          verifier: 'verifier-1',
          // WaaS checks SHA-256 of the challenge followed by the code, as for email sign-in.
          answer: createHash('sha256').update('client-salt123456').digest('base64url')
        }
      }
    ]);
    expect(wallet.session?.auth).toEqual({ type: 'email', email: 'user@example.com' });
    await expect(wallet.completeEmailLink({ code: '123456' })).rejects.toMatchObject({
      message: 'No email link in progress',
      operation: 'wallet.completeEmailLink'
    });
  });

  it('reports a stale sign-in as StepUpRequired', async () => {
    stubWaas(() => waasErrorResponse('StepUpRequired'));
    await expect(
      createWalletWithSession().startEmailLink({ email: 'second@example.com' })
    ).rejects.toMatchObject({ code: 'OMS_STEP_UP_REQUIRED', retryable: false });
  });

  it('links an X account through a redirect that sign-in completion ignores', async () => {
    const requests = stubWaas((method) =>
      method === 'CommitVerifier'
        ? jsonResponse({ verifier: 'verifier-x', challenge: 'challenge-x' })
        : jsonResponse({ ok: true })
    );
    const redirectAuthStorage = new MemoryStorageManager();
    const wallet = createWalletWithSession();
    (wallet as any).redirectAuthStorage = redirectAuthStorage;

    const started = await wallet.startOidcRedirectLink({
      provider: xOAuthProvider({
        clientId: 'x-client',
        providerRedirectUri: 'https://app.example/auth/x'
      })
    });
    const state = new URL(started.authorizationUrl).searchParams.get('state')!;
    expect(decodeOidcState(state).scope).toBe('project-id');
    const callbackUrl = `https://app.example/auth/x?code=x-code&state=${state}`;

    await expect(wallet.completeOidcRedirectAuth({ callbackUrl })).resolves.toBeUndefined();
    await expect(wallet.completeOidcRedirectLink({ callbackUrl })).resolves.toBe(true);

    expect(requests).toEqual([
      {
        method: 'CommitVerifier',
        body: {
          identityType: 'oauth2',
          authMode: 'auth-code-pkce',
          metadata: {
            iss: 'https://x.com',
            aud: 'x-client',
            redirect_uri: 'https://app.example/auth/x'
          },
          purpose: 'link'
        }
      },
      {
        method: 'LinkAccount',
        body: {
          walletIds: ['wallet-id'],
          identityType: 'oauth2',
          authMode: 'auth-code-pkce',
          verifier: 'verifier-x',
          answer: 'x-code'
        }
      }
    ]);
    expect(wallet.activeWallet?.id).toBe('wallet-id');
  });

  it('unlinks an identity from the active wallet', async () => {
    const requests = stubWaas(() => jsonResponse({ ok: true }));
    await createWalletWithSession().unlinkAccount({
      identity: { type: 'oauth2', issuer: 'https://x.com', subject: '42' }
    });
    expect(requests).toEqual([
      {
        method: 'UnlinkAccount',
        body: {
          walletId: 'wallet-id',
          identity: { type: 'oauth2', iss: 'https://x.com', sub: '42' }
        }
      }
    ]);
  });

  it('refuses an unknown identity type before any request', async () => {
    const requests = stubWaas(() => jsonResponse({ ok: true }));
    await expect(
      createWalletWithSession().unlinkAccount({
        identity: { type: 'carrier-pigeon', subject: '1' }
      })
    ).rejects.toMatchObject({ code: 'OMS_VALIDATION_ERROR' });
    expect(requests).toHaveLength(0);
  });
});
