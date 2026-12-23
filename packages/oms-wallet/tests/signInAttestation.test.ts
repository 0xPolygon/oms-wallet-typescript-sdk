import { afterEach, describe, expect, it, vi } from 'vitest';

import { WalletClientImpl } from '../src/clients/walletClient';
import { verifyAttestationDocument } from '../src/internal/protocol/attestation';
import { MemoryStorageManager } from '../src/storageManager';
import { FakeWaas } from './fixtures/fakeWaas.js';
import { MockSigner, testEnvironment, fakeJwt } from './fixtures/helpers.js';

vi.mock('../src/internal/protocol/attestation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/internal/protocol/attestation')>()),
  verifyAttestationDocument: vi.fn(async () => undefined)
}));

const verify = vi.mocked(verifyAttestationDocument);

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

/** A fake WaaS whose responses carry an attestation document, except for `unattested` methods. */
function attestedWaas(unattested: string[] = []) {
  const waas = new FakeWaas();
  const fake = waas.install() as unknown as typeof fetch;
  const sentHeaders: Record<string, Headers> = {};
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const method = input.toString().split('/').pop()!;
    sentHeaders[method] = new Headers(init?.headers as HeadersInit);
    const response = await fake(input, init);
    if (unattested.includes(method)) return response;
    const headers = new Headers(response.headers);
    headers.set('X-Attestation-Document', 'document');
    return new Response(response.body, { status: response.status, headers });
  });
  waas.addWallet(waas.emailIdentity('user@example.com'));
  return { waas, sentHeaders };
}

function createWallet(): WalletClientImpl {
  return new WalletClientImpl({
    publishableKey: 'publishable-key',
    projectId: 'project-id',
    environment: testEnvironment(),
    storage: new MemoryStorageManager(),
    credentialSigner: new MockSigner(),
    guestCredentialSigner: new MockSigner('0x04' + '33'.repeat(64)),
    trustedPcr0s: ['1'.repeat(96)]
  });
}

const signInCalls = () =>
  verify.mock.calls.filter(([call]) => /\/(CommitVerifier|CompleteAuth)$/.test(call.path));

describe('sign-in attestation', () => {
  it.each([
    [
      'email',
      async (wallet: WalletClientImpl, waas: FakeWaas) => {
        await wallet.startEmailAuth({ email: 'user@example.com' });
        await wallet.completeEmailAuth({ code: waas.sentCodes.get('user@example.com')! });
      }
    ],
    [
      'OIDC ID token',
      async (wallet: WalletClientImpl) => {
        await wallet.signInWithOidcIdToken({
          idToken: fakeJwt({
            iss: 'https://issuer.example.com',
            sub: 'user-1',
            exp: 4_102_444_800
          }),
          issuer: 'https://issuer.example.com',
          audience: 'client-id'
        });
      }
    ]
  ])('requires Sequence/2 bound to the request on %s sign-in', async (_label, signIn) => {
    const { waas, sentHeaders } = attestedWaas();

    await signIn(createWallet(), waas);

    const calls = signInCalls();
    expect(calls.map(([call]) => call.path.split('/').pop())).toEqual([
      'CommitVerifier',
      'CompleteAuth'
    ]);
    for (const [call] of calls) {
      const sent = sentHeaders[call.path.split('/').pop()!];
      expect(call).toMatchObject({
        boundHeader: sent.get('OMS-Wallet-Signature'),
        nonce: sent.get('X-Attestation-Nonce'),
        minimumVersion: 2
      });
    }
  });

  it('sends no code when the CommitVerifier response is not attested', async () => {
    const { waas } = attestedWaas(['CommitVerifier']);
    const wallet = createWallet();

    await expect(wallet.startEmailAuth({ email: 'user@example.com' })).rejects.toMatchObject({
      code: 'OMS_ATTESTATION_VERIFICATION_FAILED',
      operation: 'wallet.startEmailAuth'
    });
    await expect(wallet.completeEmailAuth({ code: '123456' })).rejects.toMatchObject({
      message: 'No email sign-in in progress. Call startEmailAuth first.'
    });
    expect(waas.requestsOf('CompleteAuth')).toHaveLength(0);
  });

  const missing = 'WaaS response is missing its attestation document';
  it.each([
    [200, missing],
    [
      401,
      `${missing} (HTTP 401). Check the publishable key and, for web apps, that this origin is in its allowed origins in the OMS Dashboard.`
    ],
    [502, `${missing} (HTTP 502). The request failed before it reached the wallet service.`]
  ])('reports an unattested HTTP %i without trusting its body', async (status, message) => {
    vi.stubGlobal('fetch', async () => new Response('{"cause":"not proven"}', { status }));

    await expect(
      createWallet().startEmailAuth({ email: 'user@example.com' })
    ).rejects.toMatchObject({
      code: 'OMS_ATTESTATION_VERIFICATION_FAILED',
      retryable: false,
      message
    });
  });

  it('ends the email attempt when the CompleteAuth attestation fails', async () => {
    const { waas } = attestedWaas();
    const wallet = createWallet();
    await wallet.startEmailAuth({ email: 'user@example.com' });
    const code = waas.sentCodes.get('user@example.com')!;
    verify.mockRejectedValueOnce(new Error('WaaS attestation is not bound to the request'));

    await expect(wallet.completeEmailAuth({ code })).rejects.toMatchObject({
      code: 'OMS_ATTESTATION_VERIFICATION_FAILED',
      operation: 'wallet.completeEmailAuth'
    });
    // The answer may already be used, so a retry must restart sign-in instead of resending it.
    await expect(wallet.completeEmailAuth({ code })).rejects.toMatchObject({
      message: 'No email sign-in in progress. Call startEmailAuth first.'
    });
    expect(waas.requestsOf('CompleteAuth')).toHaveLength(1);
  });

  it.each([
    ['LinkAccount', 'an account', 'email'],
    ['LinkAndSwitchAccount', 'a guest', 'guest']
  ])('does not take an unattested %s answer when linking from %s', async (method, _, type) => {
    const { waas } = attestedWaas([method]);
    const wallet = createWallet();
    if (type === 'guest') {
      await wallet.signInAsGuest();
    } else {
      await wallet.startEmailAuth({ email: 'user@example.com' });
      await wallet.completeEmailAuth({ code: waas.sentCodes.get('user@example.com')! });
    }
    await wallet.startEmailLink({ email: 'second@example.com' });

    await expect(
      wallet.completeEmailLink({ code: waas.sentCodes.get('second@example.com')! })
    ).rejects.toMatchObject({ code: 'OMS_ATTESTATION_VERIFICATION_FAILED' });

    expect(wallet.session?.auth.type).toBe(type);
  });

  it.each([
    ['ListWallets', 'OMS_ATTESTATION_VERIFICATION_FAILED'],
    ['UseWallet', 'OMS_ATTESTATION_VERIFICATION_FAILED'],
    ['CreateWallet', 'OMS_WALLET_OUTCOME_UNCONFIRMED'],
    ['ClaimWallet', 'OMS_WALLET_OUTCOME_UNCONFIRMED']
  ])('does not take an unattested %s answer', async (method, code) => {
    const unattested: string[] = [];
    const { waas } = attestedWaas(unattested);
    const other = waas.addWallet(waas.emailIdentity('user@example.com'));
    const wallet = createWallet();
    await wallet.startEmailAuth({ email: 'user@example.com' });
    await wallet.completeEmailAuth({
      code: waas.sentCodes.get('user@example.com')!,
      walletSelection: 'automatic'
    });
    const active = wallet.activeWallet;
    unattested.push(method);

    const calls: Record<string, () => Promise<unknown>> = {
      ListWallets: () => wallet.listWallets(),
      UseWallet: () => wallet.useWallet({ walletId: other.id }),
      CreateWallet: () => wallet.createWallet(),
      ClaimWallet: () => wallet.claimWallet({ walletId: other.id })
    };
    await expect(calls[method]()).rejects.toMatchObject({ code });

    expect(wallet.activeWallet).toEqual(active);
  });

  it('keeps the email attempt after an attested error such as a wrong code', async () => {
    const { waas } = attestedWaas();
    const wallet = createWallet();
    await wallet.startEmailAuth({ email: 'user@example.com' });
    const code = waas.sentCodes.get('user@example.com')!;

    await expect(
      wallet.completeEmailAuth({ code: code === '000000' ? '111111' : '000000' })
    ).rejects.toMatchObject({ code: 'OMS_CODE_INCORRECT' });

    await expect(wallet.completeEmailAuth({ code })).resolves.toBeDefined();
    expect(waas.requestsOf('CompleteAuth')).toHaveLength(2);
  });
});
