import { afterEach, describe, expect, it, vi } from 'vitest';

import { RemoteAccessClient } from '../src/clients/remoteAccessClient';
import type { CredentialSigner } from '../src/credentialSigner';
import { Networks } from '../src/networks';
import { feeOptionSelection } from '../src/types/transactionTypes';
import { TransactionStatus } from '../src/types/waas';
import { FakeWaas } from './fixtures/fakeWaas.js';
import { jsonResponse } from './fixtures/helpers.js';
import { BAD_CHECKSUM_ADDRESS, checksumError } from './fixtures/addresses.js';

const SIGNER_ADDRESS = '0x1111111111111111111111111111111111111111';
const RECIPIENT = '0x2222222222222222222222222222222222222222';
const CREDENTIAL_ID = `0x${'33'.repeat(32)}`;

class MockSigner implements CredentialSigner {
  readonly signingAlgorithm = 'ecdsa-p256k-eip191';

  async credentialId(): Promise<string> {
    return SIGNER_ADDRESS;
  }

  async nextNonce(): Promise<string> {
    return '42';
  }

  async sign(): Promise<string> {
    return `0x${'22'.repeat(65)}`;
  }
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function setup() {
  const waas = new FakeWaas();
  const fetchMock = waas.install();
  const client = new RemoteAccessClient({
    publishableKey: 'pk_dev_sdbx_project_key',
    credentialSigner: new MockSigner()
  });
  return { waas, fetchMock, client };
}

function testSession(sessionId: string) {
  return {
    sessionId,
    walletId: 'wallet-1',
    signerAddress: SIGNER_ADDRESS,
    grants: {
      entries: [{ kind: 'nativeTransfer', nativeTransfer: { to: [RECIPIENT], limit: '100' } }]
    },
    chainId: '80002',
    expiresAt: '2099-01-01T00:00:00Z'
  };
}

const quote = {
  txnId: 'txn-1',
  status: 'quoted',
  feeOptions: [
    {
      token: {
        network: '80002',
        name: 'USD Coin',
        symbol: 'USDC',
        type: 'erc20',
        decimals: 6,
        logoURL: 'https://tokens.example/usdc.png',
        contractAddress: '0x3333333333333333333333333333333333333333',
        tokenID: 'usdc'
      },
      value: '2000',
      displayValue: '0.002'
    }
  ],
  sponsored: false,
  expiresAt: '2099-01-01T00:00:00Z'
};

describe('RemoteAccessClient', () => {
  it('registers its signed credential with remote-application metadata', async () => {
    const { waas, fetchMock, client } = setup();
    waas.on('RegisterCredential', () => jsonResponse({ credentialId: CREDENTIAL_ID }));
    const metadata = {
      appUrl: 'https://admin.example',
      appName: 'Example admin',
      appLogoUrl: 'https://admin.example/logo.svg',
      custom: { environment: 'demo' }
    };

    await expect(client.registerCredential({ lifetimeSeconds: 604800, metadata })).resolves.toEqual(
      {
        credentialId: CREDENTIAL_ID
      }
    );

    expect(waas.requestsOf('RegisterCredential')[0].body).toEqual({ lifetime: 604800, metadata });
    const headers = new Headers((fetchMock.mock.calls[0][1] as RequestInit).headers);
    expect(headers.get('Api-Key')).toBe('pk_dev_sdbx_project_key');
    expect(headers.get('OMS-Wallet-Signature')).toContain(SIGNER_ADDRESS);
  });

  it('prepares and executes a session transaction, then reads its status', async () => {
    const { waas, client } = setup();
    waas.on('PrepareEthereumTransaction', () => jsonResponse(quote));
    waas.on('Execute', () => jsonResponse({ status: 'pending' }));
    waas.on('TransactionStatus', () => jsonResponse({ status: 'executed', txnHash: '0xabc' }));

    const prepared = await client.prepareTransaction({
      walletId: 'wallet-1',
      sessionId: 'session-1',
      network: Networks.amoy,
      to: RECIPIENT,
      value: 10_000_000_000_000_000n
    });

    expect(prepared).toMatchObject({
      txnId: 'txn-1',
      status: TransactionStatus.Quoted,
      sponsored: false
    });
    expect(prepared.feeOptions[0].token).toStrictEqual({
      network: '80002',
      name: 'USD Coin',
      symbol: 'USDC',
      type: 'erc20',
      decimals: 6,
      logoUrl: 'https://tokens.example/usdc.png',
      contractAddress: '0x3333333333333333333333333333333333333333',
      tokenId: 'usdc'
    });
    await expect(
      client.executeTransaction({
        txnId: prepared.txnId,
        feeOption: feeOptionSelection(prepared.feeOptions[0], 0)
      })
    ).resolves.toEqual({ status: TransactionStatus.Pending });
    await expect(client.getTransactionStatus({ txnId: prepared.txnId })).resolves.toEqual({
      status: TransactionStatus.Executed,
      txnHash: '0xabc'
    });
    expect(waas.requestsOf('PrepareEthereumTransaction')[0].body).toMatchObject({
      network: '80002',
      walletId: 'wallet-1',
      sessionId: 'session-1',
      value: '10000000000000000'
    });
    expect(waas.requestsOf('Execute')[0].body).toEqual({
      txnId: 'txn-1',
      feeOption: { token: 'usdc', index: 0 }
    });
  });

  it('reports a quote without its fee options as an invalid response', async () => {
    const { waas, client } = setup();
    waas.on('PrepareEthereumTransaction', () => jsonResponse({ ...quote, feeOptions: undefined }));

    await expect(
      client.prepareTransaction({
        walletId: 'wallet-1',
        sessionId: 'session-1',
        network: Networks.amoy,
        to: RECIPIENT
      })
    ).rejects.toMatchObject({ code: 'OMS_INVALID_RESPONSE' });
  });

  it('sends Execute again with the same txnId after a broadcast failure', async () => {
    vi.useFakeTimers();
    const { waas, client } = setup();
    waas.fail('Execute', 'TransactionBroadcastFailed');
    waas.on('Execute', () => jsonResponse({ status: 'pending' }));

    const executed = client.executeTransaction({ txnId: 'txn-1' });
    await vi.advanceTimersByTimeAsync(1000);

    await expect(executed).resolves.toEqual({ status: TransactionStatus.Pending });
    expect(waas.requestsOf('Execute').map((request) => request.body)).toEqual([
      { txnId: 'txn-1' },
      { txnId: 'txn-1' }
    ]);
  });

  it('reports an Execute that stays unanswered as unconfirmed with its txnId', async () => {
    vi.useFakeTimers();
    const { waas, client } = setup();
    waas.fail('Execute', 'TransactionBroadcastFailed', 100);

    const executed = client.executeTransaction({ txnId: 'txn-1' }).catch((caught) => caught);
    await vi.advanceTimersByTimeAsync(7000);

    await expect(executed).resolves.toMatchObject({
      code: 'OMS_TRANSACTION_EXECUTION_UNCONFIRMED',
      txnId: 'txn-1'
    });
    expect(waas.requestsOf('Execute')).toHaveLength(4);
  });

  it.each([
    ['GuardRejected', 'OMS_GUARD_REJECTED'],
    ['GuardUnavailable', 'OMS_GUARD_UNAVAILABLE'],
    ['KeyExpired', 'OMS_REQUEST_FAILED'],
    ['KeyNotFound', 'OMS_REQUEST_FAILED']
  ] as const)('reports an Execute refused with %s without resending', async (name, code) => {
    const { waas, client } = setup();
    waas.fail('Execute', name, 100);

    const error = await client.executeTransaction({ txnId: 'txn-1' }).catch((caught) => caught);

    expect(error).toMatchObject({ code, operation: 'remoteAccess.executeTransaction' });
    expect((error as { txnId?: string }).txnId).toBeUndefined();
    expect(waas.requestsOf('Execute')).toHaveLength(1);
  });

  it('signs typed data under a session, sending it again after a reservation conflict', async () => {
    const { waas, client } = setup();
    waas.fail('SignTypedData', 'PreconditionFailed');
    waas.on('SignTypedData', () => jsonResponse({ signature: `0x${'44'.repeat(65)}` }));

    await expect(
      client.signTypedData({
        walletId: 'wallet-1',
        sessionId: 'session-1',
        network: Networks.polygon,
        typedData: {
          domain: { name: 'Orders', chainId: 137n },
          types: { Order: [{ name: 'amount', type: 'uint256' }] },
          primaryType: 'Order',
          message: { amount: 5n }
        }
      })
    ).resolves.toBe(`0x${'44'.repeat(65)}`);

    expect(waas.requestsOf('SignTypedData')).toHaveLength(2);
    const body = waas.requestsOf('SignTypedData')[1].body;
    expect(body).toMatchObject({ network: '137', walletId: 'wallet-1', sessionId: 'session-1' });
    expect(JSON.parse(body.typedData as string)).toMatchObject({
      domain: { chainId: '137' },
      message: { amount: '5' }
    });

    const text = '{"primaryType":"Order","message":{"amount":9007199254740993}}';
    await client.signTypedData({
      walletId: 'wallet-1',
      sessionId: 'session-1',
      network: Networks.polygon,
      typedData: text
    });
    expect(waas.requestsOf('SignTypedData')[2].body.typedData).toBe(text);
  });

  it('refuses invalid input locally with a validation error', async () => {
    const { waas, client } = setup();

    for (const typedData of [undefined, { amount: 2 ** 53 }, { amount: Number.NaN }]) {
      await expect(
        client.signTypedData({
          walletId: 'wallet-1',
          sessionId: 'session-1',
          network: Networks.polygon,
          typedData
        })
      ).rejects.toMatchObject({
        code: 'OMS_VALIDATION_ERROR',
        operation: 'remoteAccess.signTypedData'
      });
    }

    await expect(
      client.signTypedData({
        walletId: 'wallet-1',
        sessionId: ' ',
        network: Networks.polygon,
        typedData: {}
      })
    ).rejects.toMatchObject({
      code: 'OMS_VALIDATION_ERROR',
      operation: 'remoteAccess.signTypedData'
    });
    await expect(
      client.prepareTransaction({
        walletId: 'wallet-1',
        sessionId: 'session-1',
        network: Networks.amoy,
        to: RECIPIENT,
        value: -1n
      })
    ).rejects.toMatchObject({
      code: 'OMS_VALIDATION_ERROR',
      operation: 'remoteAccess.prepareTransaction'
    });
    expect(waas.requests).toHaveLength(0);
  });

  it('refuses a recipient with a wrong checksum before any request', async () => {
    const { waas, client } = setup();

    await expect(
      client.prepareTransaction({
        walletId: 'wallet-1',
        sessionId: 'session-1',
        network: Networks.amoy,
        to: BAD_CHECKSUM_ADDRESS
      })
    ).rejects.toMatchObject(checksumError('to'));
    expect(waas.requests).toHaveLength(0);
  });

  it('revokes a registered credential by its WaaS credential id', async () => {
    const { waas, client } = setup();
    waas.on('RevokeCredential', () => jsonResponse({ ok: true }));

    await expect(client.revokeCredential({ credentialId: CREDENTIAL_ID })).resolves.toBeUndefined();
    expect(waas.requestsOf('RevokeCredential')[0].body).toEqual({ credentialId: CREDENTIAL_ID });
  });

  it('lists, reads, and reports usage for its authorized sessions', async () => {
    const { waas, client } = setup();
    waas.on('ListSessions', (request) =>
      request.body.page?.cursor
        ? jsonResponse({ sessions: [testSession('session-2')] })
        : jsonResponse({ sessions: [testSession('session-1')], page: { cursor: 'next' } })
    );
    waas.on('GetSession', () => jsonResponse({ session: testSession('session-1') }));
    waas.on('GetSessionUsage', () =>
      jsonResponse({ entries: [{ grant: testSession('session-1').grants.entries[0], used: '25' }] })
    );
    const grant = { kind: 'nativeTransfer', to: [RECIPIENT], limit: 100n };

    await expect(client.listSessions({ pageSize: 1 })).resolves.toHaveLength(2);
    expect(waas.requestsOf('ListSessions')[1].body).toEqual({ page: { limit: 1, cursor: 'next' } });
    await expect(client.getSession({ sessionId: 'session-1' })).resolves.toEqual({
      sessionId: 'session-1',
      walletId: 'wallet-1',
      signerAddress: SIGNER_ADDRESS,
      grants: [grant],
      chainId: 80002,
      expiresAt: '2099-01-01T00:00:00Z'
    });
    await expect(
      client.getSessionUsage({ sessionId: 'session-1', network: Networks.amoy })
    ).resolves.toEqual([{ grant, used: 25n }]);
    expect(waas.requestsOf('GetSessionUsage')[0].body).toEqual({
      sessionId: 'session-1',
      network: '80002'
    });
  });

  it('maps malformed session payloads to a public response error', async () => {
    const { waas, client } = setup();
    waas.on('GetSession', () =>
      jsonResponse({ session: { ...testSession('session-1'), chainId: '8.2' } })
    );

    await expect(client.getSession({ sessionId: 'session-1' })).rejects.toMatchObject({
      code: 'OMS_INVALID_RESPONSE',
      operation: 'remoteAccess.getSession'
    });
  });
});
