import { afterEach, describe, expect, it, vi } from 'vitest';

import type { WalletClientImpl } from '../src/clients/walletClient';
import { Networks } from '../src/networks';
import { WalletType } from '../src/types/waas';
import { FakeWaas } from './fixtures/fakeWaas.js';
import { createWalletWithSession, jsonResponse } from './fixtures/helpers.js';
import { BAD_CHECKSUM_ADDRESS, checksumError } from './fixtures/addresses.js';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const ADDRESS_1 = '0x1111111111111111111111111111111111111111';
const ADDRESS_2 = '0x2222222222222222222222222222222222222222';
const EXPIRES_AT = '2099-01-01T00:00:00Z';
const METADATA = {
  appUrl: 'https://app.example',
  appName: 'Example App',
  appLogoUrl: 'https://app.example/logo.png',
  custom: { environment: 'test' }
};

async function setup() {
  const waas = new FakeWaas();
  const fetchMock = waas.install();
  return { waas, fetchMock, wallet: await createWalletWithSession() };
}

function direct(seed = '11', isCaller = true) {
  return {
    type: 'direct',
    credentialId: '0x' + seed.repeat(32),
    expiresAt: EXPIRES_AT,
    isCaller
  };
}

const authorizeParams = (
  grants: unknown[] = [{ kind: 'nativeTransfer', to: ADDRESS_1, limit: 1n }]
) =>
  ({
    credentialId: 'credential-id',
    network: Networks.polygon,
    grants,
    expiresAt: EXPIRES_AT
  }) as Parameters<WalletClientImpl['authorizeRemoteAccess']>[0];

const session = (walletId = 'wallet-id') => ({
  session: {
    sessionId: 'session-1',
    walletId,
    signerAddress: ADDRESS_1,
    grants: { entries: [] },
    chainId: '80002',
    expiresAt: EXPIRES_AT
  }
});

describe('WalletClient access listing', () => {
  it('flattens every access page and forwards the cursor', async () => {
    const { waas, wallet } = await setup();
    waas.on('ListAccess', (request) =>
      request.body.page.cursor
        ? jsonResponse({ credentials: [direct('22', false)], page: {} })
        : jsonResponse({ credentials: [direct('11')], page: { cursor: 'cursor-2' } })
    );

    await expect(wallet.listAccess({ pageSize: 2 })).resolves.toEqual([
      direct('11'),
      direct('22', false)
    ]);
    expect(waas.requestsOf('ListAccess').map((request) => request.body)).toEqual([
      { walletId: 'wallet-id', page: { limit: 2 } },
      { walletId: 'wallet-id', page: { limit: 2, cursor: 'cursor-2' } }
    ]);
  });

  it('reads one page, resumes from its cursor and yields pages', async () => {
    const { waas, wallet } = await setup();
    waas.on('ListAccess', (request) =>
      request.body.page.cursor
        ? jsonResponse({ credentials: [direct('22', false)], page: { limit: 1, cursor: '' } })
        : jsonResponse({ credentials: [direct('11')], page: { limit: 1, cursor: 'cursor-2' } })
    );

    const first = await wallet.listAccessPage({ pageSize: 1, type: 'direct' });
    expect(first).toEqual({ grants: [direct('11')], page: { limit: 1, cursor: 'cursor-2' } });
    await expect(
      wallet.listAccessPage({ pageSize: 1, type: 'direct', cursor: first.page?.cursor })
    ).resolves.toEqual({ grants: [direct('22', false)], page: { limit: 1 } });
    expect(waas.requestsOf('ListAccess')[1].body).toMatchObject({
      type: 'direct',
      page: { cursor: 'cursor-2' }
    });

    const pages = [];
    for await (const page of wallet.listAccessPages({ pageSize: 25 })) pages.push(page);
    expect(pages.map((page) => page.grants.length)).toEqual([1, 1]);
  });

  it('maps remote session entries and filters them by type', async () => {
    const { waas, wallet } = await setup();
    waas.on('ListAccess', () =>
      jsonResponse({
        credentials: [
          {
            credentialId: '0x' + '44'.repeat(32),
            type: 'remote',
            sessionId: 'sess_01',
            metadata: METADATA,
            grants: {
              entries: [
                {
                  kind: 'nativeTransfer',
                  nativeTransfer: { to: [ADDRESS_1], limit: '1000000000000000000' }
                },
                {
                  kind: 'erc20Transfer',
                  erc20Transfer: { token: ADDRESS_2, to: null, limit: '42', cumulative: true }
                }
              ]
            },
            expiresAt: EXPIRES_AT,
            isCaller: false
          }
        ],
        page: {}
      })
    );

    await expect(wallet.listAccess({ type: 'remote' })).resolves.toEqual([
      {
        type: 'remote',
        credentialId: '0x' + '44'.repeat(32),
        sessionId: 'sess_01',
        metadata: METADATA,
        grants: [
          { kind: 'nativeTransfer', to: [ADDRESS_1], limit: 1000000000000000000n },
          { kind: 'erc20Transfer', token: ADDRESS_2, limit: 42n, cumulative: true }
        ],
        expiresAt: EXPIRES_AT,
        isCaller: false
      }
    ]);
    expect(waas.requestsOf('ListAccess')[0].body).toMatchObject({ type: 'remote' });
  });

  it('rejects page iteration when the active session changes mid-page', async () => {
    const { waas, wallet } = await setup();
    let resolveSecondPage!: (response: Response) => void;
    waas.on('ListAccess', (request) => {
      if (!request.body.page?.cursor) {
        return jsonResponse({ credentials: [direct('11')], page: { cursor: 'cursor-2' } });
      }
      return new Promise<Response>((resolve) => {
        resolveSecondPage = resolve;
      }) as unknown as Response;
    });
    const iterator = wallet.listAccessPages({ pageSize: 25 })[Symbol.asyncIterator]();
    await iterator.next();

    const secondPage = iterator.next();
    await vi.waitFor(() => expect(waas.requestsOf('ListAccess')).toHaveLength(2));
    await wallet.signOut();
    resolveSecondPage(jsonResponse({ credentials: [direct('22')], page: {} }));

    await expect(secondPage).rejects.toMatchObject({
      code: 'OMS_SESSION_MISSING',
      operation: 'wallet.listAccessPages'
    });
  });

  it.each([
    {
      label: 'an unsupported credential type',
      credential: {
        ...direct(),
        type: 'delegated',
        sessionId: 'session-1',
        metadata: METADATA,
        grants: { entries: [] }
      }
    },
    {
      label: 'incomplete remote session data',
      credential: { ...direct(), type: 'remote', sessionId: 'session-1' }
    }
  ])('classifies access entries with $label as invalid responses', async ({ credential }) => {
    const { waas, wallet } = await setup();
    waas.on('ListAccess', () => jsonResponse({ credentials: [credential], page: {} }));

    await expect(wallet.listAccess()).rejects.toMatchObject({
      code: 'OMS_INVALID_RESPONSE',
      operation: 'wallet.listAccess'
    });
  });
});

describe('WalletClient remote access', () => {
  it('inspects a remote credential and authorizes it for the active wallet', async () => {
    const { waas, wallet } = await setup();
    waas.on('InspectCredential', () => jsonResponse({ metadata: METADATA }));
    waas.on('AuthorizeRemoteAccess', () =>
      jsonResponse({ sessionId: 'sess_01', expiry: EXPIRES_AT })
    );

    await expect(
      wallet.inspectRemoteCredential({ credentialId: 'credential-id' })
    ).resolves.toEqual(METADATA);
    await expect(
      wallet.authorizeRemoteAccess(
        authorizeParams([{ kind: 'erc20Transfer', token: ADDRESS_2, limit: 42n, cumulative: true }])
      )
    ).resolves.toEqual({ walletId: 'wallet-id', sessionId: 'sess_01', expiresAt: EXPIRES_AT });
    expect(waas.requestsOf('InspectCredential')[0].body).toEqual({
      scope: 'project-id',
      credentialId: 'credential-id'
    });
    expect(waas.requestsOf('AuthorizeRemoteAccess')[0].body).toMatchObject({
      credentialId: 'credential-id',
      walletId: 'wallet-id',
      chainId: '137',
      expiry: EXPIRES_AT
    });
  });

  it('refuses a grant address with a wrong checksum before any request', async () => {
    const { waas, wallet } = await setup();
    const bad = BAD_CHECKSUM_ADDRESS;
    const transfer = { kind: 'erc20Transfer', token: ADDRESS_2, limit: 1n };
    const call = { kind: 'contractCall', to: ADDRESS_2, signature: 'mint(address to)' };
    const cases: Array<[object, string]> = [
      [{ kind: 'nativeTransfer', to: bad, limit: 1n }, 'to'],
      [{ kind: 'nativeTransfer', to: [ADDRESS_1, bad], limit: 1n }, 'to[1]'],
      [{ ...transfer, token: bad }, 'token'],
      [{ ...transfer, to: bad }, 'to'],
      [{ ...call, to: bad }, 'to'],
      [
        { ...call, params: [{ name: 'to', type: 'address', operation: 'equal', value: bad }] },
        'params[0].value'
      ]
    ];

    for (const [grant, field] of cases) {
      await expect(wallet.authorizeRemoteAccess(authorizeParams([grant]))).rejects.toMatchObject(
        checksumError(`grants[0].${field}`)
      );
    }
    expect(waas.requests).toHaveLength(0);
  });

  it('refuses a grant field it does not know, naming it, before any request', async () => {
    const { waas, wallet } = await setup();
    const transfer = { kind: 'nativeTransfer', limit: 1n };
    const call = { kind: 'contractCall', to: ADDRESS_2, signature: 'mint(address to)' };
    const typed = { kind: 'typedDataSign', domain: { chainId: 137 }, types: {}, primaryType: 'X' };
    const constraint = { operation: 'equal', value: '1' };
    const window = { start: EXPIRES_AT, duration: 60, maxUses: 1 };
    const cases: Array<[object, string]> = [
      [{ ...transfer, recipient: ADDRESS_1 }, 'recipient'],
      [{ kind: 'erc20Transfer', token: ADDRESS_2, limit: 1n, cummulative: true }, 'cummulative'],
      [{ ...call, param: [] }, 'param'],
      [
        { ...call, params: [{ ...constraint, name: 'to', type: 'uint8', op: 'x' }] },
        'params[0].op'
      ],
      [{ ...typed, maxUse: 1 }, 'maxUse'],
      [{ ...typed, domain: { chainId: 137, contract: ADDRESS_1 } }, 'domain.contract'],
      [{ ...typed, fields: [{ ...constraint, path: 'a', total: true }] }, 'fields[0].total'],
      [{ ...typed, window: { ...window, uses: 1 } }, 'window.uses']
    ];

    for (const [grant, field] of cases) {
      await expect(wallet.authorizeRemoteAccess(authorizeParams([grant]))).rejects.toMatchObject({
        code: 'OMS_VALIDATION_ERROR',
        message: `grants[0].${field} is not a grant field`
      });
    }
    expect(waas.requests).toHaveLength(0);
  });

  it('refuses a number JSON would turn into null, naming it, before any request', async () => {
    const { waas, wallet } = await setup();
    const typed = { kind: 'typedDataSign', domain: { chainId: 137 }, types: {}, primaryType: 'X' };
    const window = { start: EXPIRES_AT, duration: Number.POSITIVE_INFINITY, maxUses: 1 };
    const cases: Array<[() => Promise<unknown>, string]> = [
      [
        () => wallet.authorizeRemoteAccess(authorizeParams([{ ...typed, maxUses: Number.NaN }])),
        'grants[0].typedDataSign.maxUses'
      ],
      [
        () => wallet.authorizeRemoteAccess(authorizeParams([{ ...typed, window }])),
        'grants[0].typedDataSign.window.duration'
      ],
      [() => wallet.getIdToken({ customClaims: { quota: Number.NaN } }), 'customClaims.quota'],
      [
        () =>
          wallet.callContract({
            network: Networks.polygon,
            contractAddress: ADDRESS_2,
            method: 'mint',
            args: [{ type: 'uint256', value: Number.NaN }]
          }),
        'args[0].value'
      ]
    ];

    for (const [call, field] of cases) {
      await expect(call()).rejects.toMatchObject({
        code: 'OMS_VALIDATION_ERROR',
        message: `${field} must be a finite number`
      });
    }
    expect(waas.requests).toHaveLength(0);
  });

  it('sends every grant kind in its v1.3.0 wire shape', async () => {
    const { waas, wallet } = await setup();
    waas.on('AuthorizeRemoteAccess', () =>
      jsonResponse({ sessionId: 'sess_01', expiry: EXPIRES_AT })
    );
    const types = { Order: [{ name: 'amount', type: 'uint256' }] };
    const params = [
      { name: 'amount', type: 'uint256', operation: 'lte', value: '10', cumulative: true }
    ];
    const typedFields = {
      types,
      primaryType: 'Order',
      fields: [{ path: 'amount', operation: 'lte', value: '5' }],
      maxUses: 3,
      window: { start: EXPIRES_AT, duration: 3600, maxUses: 1 }
    };

    await wallet.authorizeRemoteAccess(
      authorizeParams([
        { kind: 'nativeTransfer', to: ADDRESS_1, limit: 1n },
        { kind: 'nativeTransfer', to: [ADDRESS_1, ADDRESS_2], limit: 2n },
        { kind: 'nativeTransfer', limit: 3n },
        {
          kind: 'contractCall',
          to: ADDRESS_1,
          signature: 'transfer(address to,uint256 amount)',
          params
        },
        {
          kind: 'typedDataSign',
          domain: { name: 'Example', chainId: 137, verifyingContract: ADDRESS_2 },
          ...typedFields
        }
      ])
    );

    expect(waas.requestsOf('AuthorizeRemoteAccess')[0].body.grants.entries).toEqual([
      { kind: 'nativeTransfer', nativeTransfer: { to: [ADDRESS_1], limit: '1' } },
      { kind: 'nativeTransfer', nativeTransfer: { to: [ADDRESS_1, ADDRESS_2], limit: '2' } },
      { kind: 'nativeTransfer', nativeTransfer: { limit: '3' } },
      {
        kind: 'contractCall',
        contractCall: { to: ADDRESS_1, signature: 'transfer(address to,uint256 amount)', params }
      },
      {
        kind: 'typedDataSign',
        typedDataSign: {
          domain: { name: 'Example', chainId: '137', verifyingContract: ADDRESS_2 },
          ...typedFields
        }
      }
    ]);
  });

  it('refuses to authorize a grant kind it read back as unknown', async () => {
    const { waas, wallet } = await setup();

    await expect(
      wallet.authorizeRemoteAccess(authorizeParams([{ kind: 'unknown', wireKind: 'futureKind' }]))
    ).rejects.toMatchObject({ code: 'OMS_VALIDATION_ERROR' });
    expect(waas.requests).toHaveLength(0);
  });

  it('surfaces the per-wallet session cap as a request error', async () => {
    const { waas, wallet } = await setup();
    waas.on('AuthorizeRemoteAccess', () =>
      jsonResponse(
        {
          code: 7208,
          name: 'SessionCapExceeded',
          message: 'Too many active sessions',
          status: 409
        },
        409
      )
    );

    await expect(wallet.authorizeRemoteAccess(authorizeParams())).rejects.toMatchObject({
      name: 'OMSWalletRequestError',
      code: 'OMS_REQUEST_FAILED',
      operation: 'wallet.authorizeRemoteAccess',
      status: 409,
      retryable: false,
      upstreamError: { service: 'waas', name: 'SessionCapExceeded', code: '7208', status: 409 }
    });
    expect(waas.requestsOf('AuthorizeRemoteAccess')).toHaveLength(1);
    expect(wallet.session).toBeDefined();
  });

  it('rejects an authorization result after the active wallet session changes', async () => {
    const { waas, wallet } = await setup();
    let resolveAuthorize!: (response: Response) => void;
    waas.on(
      'AuthorizeRemoteAccess',
      () =>
        new Promise<Response>((resolve) => {
          resolveAuthorize = resolve;
        }) as unknown as Response
    );
    const authorization = wallet.authorizeRemoteAccess(authorizeParams());

    await vi.waitFor(() => expect(waas.requestsOf('AuthorizeRemoteAccess')).toHaveLength(1));
    await wallet.signOut();
    resolveAuthorize(jsonResponse({ sessionId: 'sess_01', expiry: EXPIRES_AT }));

    await expect(authorization).rejects.toMatchObject({
      code: 'OMS_SESSION_MISSING',
      operation: 'wallet.authorizeRemoteAccess'
    });
  });

  it('reads a remote session and its grant usage, including typed-data and unknown kinds', async () => {
    const { waas, wallet } = await setup();
    waas.on('GetSession', () => jsonResponse(session()));
    waas.on('GetSessionUsage', () =>
      jsonResponse({
        entries: [
          {
            grant: { kind: 'nativeTransfer', nativeTransfer: { to: [ADDRESS_2], limit: '100' } },
            used: '25'
          },
          {
            grant: {
              kind: 'typedDataSign',
              typedDataSign: {
                domain: { name: 'Example', chainId: '137' },
                types: { Login: [{ name: 'nonce', type: 'uint256' }] },
                primaryType: 'Login',
                window: { start: EXPIRES_AT, duration: 60, maxUses: 2 }
              }
            },
            uses: 4,
            window: { index: 1, uses: 2 }
          },
          { grant: { kind: 'futureKind', futureKind: { anything: true } } }
        ]
      })
    );

    await expect(wallet.getRemoteAccessSession({ sessionId: 'session-1' })).resolves.toMatchObject({
      sessionId: 'session-1',
      walletId: 'wallet-id',
      chainId: 80002
    });
    await expect(
      wallet.getRemoteAccessSessionUsage({ sessionId: 'session-1', network: Networks.amoy })
    ).resolves.toEqual([
      { grant: { kind: 'nativeTransfer', to: [ADDRESS_2], limit: 100n }, used: 25n },
      {
        grant: {
          kind: 'typedDataSign',
          domain: { name: 'Example', chainId: 137 },
          types: { Login: [{ name: 'nonce', type: 'uint256' }] },
          primaryType: 'Login',
          window: { start: EXPIRES_AT, duration: 60, maxUses: 2 }
        },
        uses: 4,
        window: { index: 1, uses: 2 }
      },
      { grant: { kind: 'unknown', wireKind: 'futureKind' } }
    ]);
    expect(waas.requestsOf('GetSessionUsage')[0].body).toEqual({
      sessionId: 'session-1',
      network: '80002'
    });
  });

  it('rejects a remote session that belongs to another wallet', async () => {
    const { waas, wallet } = await setup();
    waas.on('GetSession', () => jsonResponse(session('other-wallet-id')));

    await expect(wallet.getRemoteAccessSession({ sessionId: 'session-1' })).rejects.toMatchObject({
      code: 'OMS_VALIDATION_ERROR',
      operation: 'wallet.getRemoteAccessSession',
      message: 'Session does not belong to the active wallet'
    });
  });

  it('revokes one remote session for a credential', async () => {
    const { waas, wallet } = await setup();
    waas.on('RevokeAccess', () => jsonResponse({ ok: true }));

    await expect(
      wallet.revokeAccess({ credentialId: 'credential-id', sessionId: 'sess_01' })
    ).resolves.toBeUndefined();
    expect(waas.requestsOf('RevokeAccess')[0].body).toEqual({
      targetCredentialId: 'credential-id',
      walletId: 'wallet-id',
      sessionId: 'sess_01'
    });
  });
});

describe('WalletClient Solana wallets', () => {
  it('creates a Solana wallet and signs a message with it, but not an Ethereum one', async () => {
    const { waas, wallet } = await setup();
    const address = '9xQeWvG816bUx9EPjHmaT23yvVMuZwHngkQF5JC9YjCy';
    waas.on('CreateWallet', () =>
      jsonResponse({
        wallet: { id: 'solana-wallet-id', networkFamily: 'solana', keyOrigin: 'enclave', address }
      })
    );
    waas.on('SignMessage', () => jsonResponse({ signature: 'solana-signature' }));

    await expect(wallet.createWallet({ walletType: WalletType.Solana })).resolves.toEqual({
      wallet: { id: 'solana-wallet-id', type: 'solana', address, keyOrigin: 'enclave' }
    });
    await expect(wallet.signSolanaMessage({ message: 'hello solana' })).resolves.toBe(
      'solana-signature'
    );
    expect(waas.requestsOf('CreateWallet')[0].body).toEqual({ networkFamily: 'solana' });
    expect(waas.requestsOf('SignMessage')[0].body).toMatchObject({ walletId: 'solana-wallet-id' });
    await expect(
      wallet.signMessage({ network: Networks.polygon, message: 'hello ethereum' })
    ).rejects.toMatchObject({ code: 'OMS_VALIDATION_ERROR', operation: 'wallet.signMessage' });
    expect(waas.requestsOf('SignMessage')).toHaveLength(1);
  });

  it('refuses Solana message signing for an Ethereum wallet without sending a request', async () => {
    const { waas, wallet } = await setup();

    await expect(wallet.signSolanaMessage({ message: 'hello solana' })).rejects.toMatchObject({
      code: 'OMS_VALIDATION_ERROR',
      operation: 'wallet.signSolanaMessage'
    });
    expect(waas.requests).toHaveLength(0);
  });

  it.each([
    {
      label: 'a missing network family',
      wallet: { id: 'w', keyOrigin: 'enclave', address: ADDRESS_1 }
    },
    {
      label: 'an unsupported network family',
      wallet: { id: 'w', networkFamily: 'bitcoin', keyOrigin: 'enclave', address: 'bc1invalid' }
    },
    {
      label: 'an Ethereum wallet without a hex address',
      wallet: {
        id: 'w',
        networkFamily: 'evm',
        keyOrigin: 'enclave',
        address: 'TNPeeaaFB7K9cmo4uQpcU32zGK8G1NYqeL'
      }
    },
    {
      label: 'a missing key origin',
      wallet: { id: 'w', networkFamily: 'evm', address: ADDRESS_1 }
    },
    {
      label: 'an unsupported key origin',
      wallet: { id: 'w', networkFamily: 'evm', keyOrigin: 'custodial', address: ADDRESS_1 }
    }
  ])('classifies wallet responses with $label as invalid responses', async ({ wallet: result }) => {
    const { waas, wallet } = await setup();
    waas.on('UseWallet', () => jsonResponse({ wallet: result }));

    await expect(wallet.useWallet({ walletId: 'w' })).rejects.toMatchObject({
      code: 'OMS_INVALID_RESPONSE',
      operation: 'wallet.useWallet'
    });
  });
});
