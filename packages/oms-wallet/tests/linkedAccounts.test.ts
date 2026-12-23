import { afterEach, describe, expect, it, vi } from 'vitest';

import { WalletClientImpl } from '../src/clients/walletClient';
import { xOAuthProvider } from '../src/oidc';
import { MemoryStorageManager } from '../src/storageManager';
import { decodeOidcState } from '../src/utils/oidcRedirect';
import { FakeWaas } from './fixtures/fakeWaas.js';
import { MockSigner, jsonResponse, testEnvironment } from './fixtures/helpers.js';
vi.mock('../src/attestedFetch', async (importOriginal) =>
  (await import('./fixtures/signInAttestation')).withoutSignInAttestation(importOriginal)
);

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const xIdentity = { type: 'oauth2', iss: 'https://x.com', sub: 'x-code' };
const xProvider = xOAuthProvider({
  clientId: 'x-client',
  providerRedirectUri: 'https://app.example/auth/x'
});

async function signedInWallet() {
  const waas = new FakeWaas();
  waas.install();
  const owned = waas.addWallet(waas.emailIdentity('user@example.com'));
  const wallet = new WalletClientImpl({
    publishableKey: 'publishable-key',
    projectId: 'project-id',
    environment: testEnvironment(),
    storage: new MemoryStorageManager(),
    redirectAuthStorage: new MemoryStorageManager(),
    credentialSigner: new MockSigner(),
    trustedPcr0s: null
  });
  await wallet.startEmailAuth({ email: 'user@example.com' });
  await wallet.completeEmailAuth({ code: waas.sentCodes.get('user@example.com')! });
  return { waas, wallet, owned };
}

async function linkX(wallet: WalletClientImpl) {
  const started = await wallet.startOidcRedirectLink({ provider: xProvider });
  const state = new URL(started.authorizationUrl).searchParams.get('state')!;
  return { state, callbackUrl: `https://app.example/auth/x?code=x-code&state=${state}` };
}

describe('linked accounts', () => {
  it('lists every page of the active wallet accounts', async () => {
    const { waas, wallet } = await signedInWallet();
    const account = (sub: string, isCaller: boolean) => ({
      identity: { type: 'oauth2', iss: 'https://x.com', sub },
      walletId: 'wallet-1',
      linkedAt: '2026-12-01T00:00:00Z',
      isCaller
    });
    waas.on('ListAccounts', ({ body }) =>
      jsonResponse(
        body.page
          ? { accounts: [account('42', false)] }
          : { accounts: [account('7', true)], page: { cursor: 'next' } }
      )
    );

    const accounts = await wallet.listAccounts();

    expect(accounts).toEqual([
      {
        ...account('7', true),
        identity: { type: 'oauth2', issuer: 'https://x.com', subject: '7' }
      },
      {
        ...account('42', false),
        identity: { type: 'oauth2', issuer: 'https://x.com', subject: '42' }
      }
    ]);
    expect(waas.requestsOf('ListAccounts')[1].body.page).toEqual({ cursor: 'next' });
  });

  it('links an email with a one-time code and stays signed in', async () => {
    const { waas, wallet, owned } = await signedInWallet();

    await wallet.startEmailLink({ email: 'second@example.com' });
    expect(waas.requestsOf('CommitVerifier').at(-1)?.body.purpose).toBe('link');
    await wallet.completeEmailLink({ code: waas.sentCodes.get('second@example.com')! });

    expect(waas.ownersOf(owned.id)).toContainEqual(waas.emailIdentity('second@example.com'));
    expect(wallet.session?.auth).toEqual({ type: 'email', email: 'user@example.com' });
    await expect(wallet.completeEmailLink({ code: '123456' })).rejects.toMatchObject({
      message: 'No email link in progress. Call startEmailLink first.',
      operation: 'wallet.completeEmailLink'
    });
  });

  it('refuses a wrong email link code and links nothing', async () => {
    const { waas, wallet, owned } = await signedInWallet();

    await wallet.startEmailLink({ email: 'second@example.com' });
    const code = waas.sentCodes.get('second@example.com')!;
    await expect(
      wallet.completeEmailLink({ code: code === '000000' ? '111111' : '000000' })
    ).rejects.toMatchObject({
      code: 'OMS_CODE_INCORRECT',
      operation: 'wallet.completeEmailLink',
      message: 'The code is incorrect. Check it and try again.'
    });

    expect(waas.ownersOf(owned.id)).toHaveLength(1);
  });

  it('refuses an email link once another wallet than the one it was started for is active', async () => {
    const { waas, wallet } = await signedInWallet();
    const other = waas.addWallet(waas.emailIdentity('user@example.com'));
    await wallet.startEmailLink({ email: 'second@example.com' });
    await wallet.useWallet({ walletId: other.id });

    await expect(
      wallet.completeEmailLink({ code: waas.sentCodes.get('second@example.com')! })
    ).rejects.toMatchObject({
      code: 'OMS_SESSION_MISSING',
      message: 'The active wallet changed since the link started'
    });
    expect(waas.requestsOf('LinkAccount')).toHaveLength(0);
  });

  it('reports a stale sign-in as StepUpRequired', async () => {
    const { waas, wallet } = await signedInWallet();
    waas.fail('CommitVerifier', 'StepUpRequired');

    await expect(wallet.startEmailLink({ email: 'second@example.com' })).rejects.toMatchObject({
      code: 'OMS_STEP_UP_REQUIRED',
      retryable: false
    });
  });

  it('links an X account through a redirect that sign-in completion ignores', async () => {
    const { waas, wallet, owned } = await signedInWallet();
    const { state, callbackUrl } = await linkX(wallet);

    expect(decodeOidcState(state).scope).toBe('project-id');
    expect(waas.requestsOf('CommitVerifier').at(-1)?.body.purpose).toBe('link');
    await expect(wallet.completeOidcRedirectAuth({ callbackUrl })).resolves.toBeUndefined();
    await expect(wallet.completeOidcRedirectLink({ callbackUrl })).resolves.toBe(true);

    expect(waas.ownersOf(owned.id)).toContainEqual(xIdentity);
    expect(wallet.activeWallet?.id).toBe(owned.id);
  });

  it('unlinks an identity from the active wallet, but not the caller itself', async () => {
    const { waas, wallet, owned } = await signedInWallet();
    const { callbackUrl } = await linkX(wallet);
    await wallet.completeOidcRedirectLink({ callbackUrl });

    await wallet.unlinkAccount({
      identity: { type: 'oauth2', issuer: 'https://x.com', subject: 'x-code' }
    });
    expect(waas.ownersOf(owned.id)).toEqual([waas.emailIdentity('user@example.com')]);

    await expect(
      wallet.unlinkAccount({ identity: { type: 'email', subject: 'user@example.com' } })
    ).rejects.toMatchObject({ operation: 'wallet.unlinkAccount' });
  });

  it('refuses an unknown identity type before any request', async () => {
    const { waas, wallet } = await signedInWallet();
    const before = waas.requests.length;

    await expect(
      wallet.unlinkAccount({ identity: { type: 'carrier-pigeon', subject: '1' } })
    ).rejects.toMatchObject({ code: 'OMS_VALIDATION_ERROR' });
    expect(waas.requests).toHaveLength(before);
  });
});
