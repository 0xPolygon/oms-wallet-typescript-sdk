import { afterEach, describe, expect, it, vi } from 'vitest';

import { Networks } from '../src/networks';
import { WalletType } from '../src/types/waas';
import {
  createWalletWithSession,
  jsonResponse,
  requestCount,
  waitForRequest
} from './fixtures/helpers.js';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('WalletClient access management', () => {
  it('lists all wallet access pages as a flattened grant array', async () => {
    const requests: unknown[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input.toString();
      const body = JSON.parse(init?.body as string);

      if (url.endsWith('/ListAccess')) {
        requests.push(body);
        if (requests.length === 1) {
          return jsonResponse({
            credentials: [testCredential('11')],
            page: { cursor: 'cursor-2' }
          });
        }
        return jsonResponse({
          credentials: [testCredential('22', false)],
          page: {}
        });
      }

      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const wallet = createWalletWithSession();

    await expect(wallet.listAccess({ pageSize: 2 })).resolves.toEqual([
      testCredential('11'),
      testCredential('22', false)
    ]);
    expect(requests).toEqual([
      { walletId: 'wallet-id', page: { limit: 2 } },
      { walletId: 'wallet-id', page: { limit: 2, cursor: 'cursor-2' } }
    ]);
  });

  it('reads one access page and resumes from its cursor', async () => {
    const requests: unknown[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input.toString();

      if (url.endsWith('/ListAccess')) {
        requests.push(JSON.parse(init?.body as string));
        if (requests.length === 1) {
          return jsonResponse({
            credentials: [testCredential('11')],
            page: { limit: 1, cursor: 'cursor-2' }
          });
        }
        return jsonResponse({
          credentials: [testCredential('22', false)],
          page: { limit: 1, cursor: '' }
        });
      }

      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const wallet = createWalletWithSession();

    const first = await wallet.listAccessPage({ pageSize: 1, type: 'direct' });
    expect(first).toEqual({
      grants: [testCredential('11')],
      page: { limit: 1, cursor: 'cursor-2' }
    });

    const second = await wallet.listAccessPage({
      pageSize: 1,
      type: 'direct',
      cursor: first.page?.cursor
    });
    expect(second).toEqual({
      grants: [testCredential('22', false)],
      page: { limit: 1 }
    });
    expect(requests).toEqual([
      { walletId: 'wallet-id', page: { limit: 1 }, type: 'direct' },
      { walletId: 'wallet-id', page: { limit: 1, cursor: 'cursor-2' }, type: 'direct' }
    ]);
  });

  it('yields wallet access pages for paginated callers', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = input.toString();

      if (url.endsWith('/ListAccess')) {
        return jsonResponse({
          credentials: [testCredential()],
          page: {}
        });
      }

      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const wallet = createWalletWithSession();
    const pages = [];
    for await (const page of wallet.listAccessPages({ pageSize: 25 })) {
      pages.push(page);
    }

    expect(pages).toEqual([{ grants: [testCredential()] }]);
  });

  it('maps remote session access entries and filters them by type', async () => {
    const requests: unknown[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input.toString();
      if (url.endsWith('/ListAccess')) {
        requests.push(JSON.parse(init?.body as string));
        return jsonResponse({
          credentials: [
            {
              credentialId: '0x' + '44'.repeat(32),
              type: 'remote',
              sessionId: 'sess_01',
              metadata: {
                appUrl: 'https://app.example',
                appName: 'Example App',
                appLogoUrl: 'https://app.example/logo.png',
                custom: { environment: 'test' }
              },
              grants: {
                entries: [
                  {
                    kind: 'nativeTransfer',
                    nativeTransfer: {
                      to: ['0x1111111111111111111111111111111111111111'],
                      limit: '1000000000000000000'
                    }
                  },
                  {
                    kind: 'erc20Transfer',
                    erc20Transfer: {
                      token: '0x2222222222222222222222222222222222222222',
                      to: null,
                      limit: '42',
                      cumulative: true
                    }
                  }
                ]
              },
              expiresAt: '2099-01-01T00:00:00Z',
              isCaller: false
            }
          ],
          page: {}
        });
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const wallet = createWalletWithSession();

    await expect(wallet.listAccess({ type: 'remote' })).resolves.toEqual([
      {
        type: 'remote',
        credentialId: '0x' + '44'.repeat(32),
        sessionId: 'sess_01',
        metadata: {
          appUrl: 'https://app.example',
          appName: 'Example App',
          appLogoUrl: 'https://app.example/logo.png',
          custom: { environment: 'test' }
        },
        grants: [
          {
            kind: 'nativeTransfer',
            to: ['0x1111111111111111111111111111111111111111'],
            limit: 1000000000000000000n
          },
          {
            kind: 'erc20Transfer',
            token: '0x2222222222222222222222222222222222222222',
            limit: 42n,
            cumulative: true
          }
        ],
        expiresAt: '2099-01-01T00:00:00Z',
        isCaller: false
      }
    ]);
    expect(requests).toEqual([{ walletId: 'wallet-id', type: 'remote' }]);
  });

  it('inspects and authorizes a remote credential for the active wallet', async () => {
    const requests: Array<{ url: string; body: unknown }> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input.toString();
      const body = JSON.parse(init?.body as string);
      requests.push({ url, body });
      if (url.endsWith('/InspectCredential')) {
        return jsonResponse({
          metadata: {
            appUrl: 'https://app.example',
            appName: 'Example App',
            appLogoUrl: 'https://app.example/logo.png',
            custom: { environment: 'test' }
          }
        });
      }
      if (url.endsWith('/AuthorizeRemoteAccess')) {
        return jsonResponse({ sessionId: 'sess_01', expiry: '2099-01-01T00:00:00Z' });
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const wallet = createWalletWithSession();

    await expect(
      wallet.inspectRemoteCredential({ credentialId: 'credential-id' })
    ).resolves.toEqual({
      appUrl: 'https://app.example',
      appName: 'Example App',
      appLogoUrl: 'https://app.example/logo.png',
      custom: { environment: 'test' }
    });
    await expect(
      wallet.authorizeRemoteAccess({
        credentialId: 'credential-id',
        network: Networks.polygon,
        grants: [
          {
            kind: 'erc20Transfer',
            token: '0x2222222222222222222222222222222222222222',
            limit: 42n,
            cumulative: true
          }
        ],
        expiresAt: '2099-01-01T00:00:00Z'
      })
    ).resolves.toEqual({
      walletId: 'wallet-id',
      sessionId: 'sess_01',
      expiresAt: '2099-01-01T00:00:00Z'
    });
    expect(requests).toEqual([
      {
        url: 'https://wallet.example/v1/WaasPublic/InspectCredential',
        body: { scope: 'project-id', credentialId: 'credential-id' }
      },
      {
        url: 'https://wallet.example/v1/Waas/AuthorizeRemoteAccess',
        body: {
          credentialId: 'credential-id',
          walletId: 'wallet-id',
          grants: {
            entries: [
              {
                kind: 'erc20Transfer',
                erc20Transfer: {
                  token: '0x2222222222222222222222222222222222222222',
                  limit: '42',
                  cumulative: true
                }
              }
            ]
          },
          expiry: '2099-01-01T00:00:00Z',
          chainId: '137'
        }
      }
    ]);
  });

  it('surfaces the per-wallet session cap as a request error from authorizeRemoteAccess', async () => {
    const message =
      'Too many active sessions for this wallet; revoke one before authorizing another';
    const fetchMock = vi.fn(async () =>
      jsonResponse({ code: 7208, name: 'SessionCapExceeded', message, status: 409 }, 409)
    );
    vi.stubGlobal('fetch', fetchMock);
    const wallet = createWalletWithSession();

    const error = await wallet
      .authorizeRemoteAccess({
        credentialId: 'credential-id',
        network: Networks.polygon,
        grants: [
          { kind: 'nativeTransfer', to: '0x1111111111111111111111111111111111111111', limit: 1n }
        ],
        expiresAt: '2099-01-01T00:00:00Z'
      })
      .catch((reason: unknown) => reason);

    expect(error).toMatchObject({
      name: 'OMSWalletRequestError',
      code: 'OMS_REQUEST_FAILED',
      operation: 'wallet.authorizeRemoteAccess',
      status: 409,
      retryable: false,
      upstreamError: { service: 'waas', name: 'SessionCapExceeded', code: '7208', status: 409 }
    });
    expect(requestCount(fetchMock, '/AuthorizeRemoteAccess')).toBe(1);
    expect(wallet.session).toBeDefined();
  });

  it('creates, activates, and signs a message with a Solana wallet', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input.toString();
      if (url.endsWith('/CreateWallet')) {
        expect(JSON.parse(init?.body as string)).toEqual({ networkFamily: 'solana' });
        return jsonResponse({
          wallet: {
            id: 'solana-wallet-id',
            networkFamily: 'solana',
            keyOrigin: 'enclave',
            address: '9xQeWvG816bUx9EPjHmaT23yvVMuZwHngkQF5JC9YjCy'
          }
        });
      }
      if (url.endsWith('/SignMessage')) {
        expect(JSON.parse(init?.body as string)).toEqual({
          network: '',
          walletId: 'solana-wallet-id',
          message: 'hello solana'
        });
        return jsonResponse({ signature: 'solana-signature' });
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const wallet = createWalletWithSession();

    await expect(wallet.createWallet({ walletType: WalletType.Solana })).resolves.toEqual({
      wallet: {
        id: 'solana-wallet-id',
        type: 'solana',
        address: '9xQeWvG816bUx9EPjHmaT23yvVMuZwHngkQF5JC9YjCy',
        keyOrigin: 'enclave'
      }
    });
    await expect(wallet.signSolanaMessage({ message: 'hello solana' })).resolves.toBe(
      'solana-signature'
    );
    await expect(
      wallet.signMessage({ network: Networks.polygon, message: 'hello ethereum' })
    ).rejects.toMatchObject({
      code: 'OMS_VALIDATION_ERROR',
      operation: 'wallet.signMessage'
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('reads an active wallet remote session and its grant usage', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input.toString();
      const body = JSON.parse(init?.body as string);
      if (url.endsWith('/GetSessionUsage')) {
        expect(body).toEqual({ sessionId: 'session-1', network: '80002' });
        return jsonResponse({
          entries: [
            {
              grant: {
                kind: 'nativeTransfer',
                nativeTransfer: {
                  to: ['0x2222222222222222222222222222222222222222'],
                  limit: '100'
                }
              },
              used: '25'
            }
          ]
        });
      }
      if (url.endsWith('/GetSession')) {
        expect(body).toEqual({ sessionId: 'session-1' });
        return jsonResponse({
          session: {
            sessionId: 'session-1',
            walletId: 'wallet-id',
            signerAddress: '0x1111111111111111111111111111111111111111',
            grants: { entries: [] },
            chainId: '80002',
            expiresAt: '2099-01-01T00:00:00Z'
          }
        });
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const wallet = createWalletWithSession();
    await expect(wallet.getRemoteAccessSession({ sessionId: 'session-1' })).resolves.toMatchObject({
      sessionId: 'session-1',
      walletId: 'wallet-id',
      chainId: 80002
    });
    await expect(
      wallet.getRemoteAccessSessionUsage({ sessionId: 'session-1', network: Networks.amoy })
    ).resolves.toEqual([
      {
        grant: {
          kind: 'nativeTransfer',
          to: ['0x2222222222222222222222222222222222222222'],
          limit: 100n
        },
        used: 25n
      }
    ]);
  });

  it('sends every grant kind in its v1.3.0 wire shape', async () => {
    let body: any;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (!input.toString().endsWith('/AuthorizeRemoteAccess')) throw new Error('unexpected');
        body = JSON.parse(init?.body as string);
        return jsonResponse({ sessionId: 'sess_01', expiry: '2099-01-01T00:00:00Z' });
      })
    );
    const types = { Order: [{ name: 'amount', type: 'uint256' }] };

    await createWalletWithSession().authorizeRemoteAccess({
      credentialId: 'credential-id',
      network: Networks.polygon,
      grants: [
        { kind: 'nativeTransfer', to: '0x1111111111111111111111111111111111111111', limit: 1n },
        {
          kind: 'nativeTransfer',
          to: [
            '0x1111111111111111111111111111111111111111',
            '0x2222222222222222222222222222222222222222'
          ],
          limit: 2n
        },
        { kind: 'nativeTransfer', limit: 3n },
        {
          kind: 'contractCall',
          to: '0x3333333333333333333333333333333333333333',
          signature: 'transfer(address to,uint256 amount)',
          params: [
            { name: 'amount', type: 'uint256', operation: 'lte', value: '10', cumulative: true }
          ]
        },
        {
          kind: 'typedDataSign',
          domain: {
            name: 'Example',
            chainId: 137,
            verifyingContract: '0x4444444444444444444444444444444444444444'
          },
          types,
          primaryType: 'Order',
          fields: [{ path: 'amount', operation: 'lte', value: '5' }],
          maxUses: 3,
          window: { start: '2099-01-01T00:00:00Z', duration: 3600, maxUses: 1 }
        }
      ],
      expiresAt: '2099-01-01T00:00:00Z'
    });

    expect(body.grants.entries).toEqual([
      {
        kind: 'nativeTransfer',
        nativeTransfer: { to: ['0x1111111111111111111111111111111111111111'], limit: '1' }
      },
      {
        kind: 'nativeTransfer',
        nativeTransfer: {
          to: [
            '0x1111111111111111111111111111111111111111',
            '0x2222222222222222222222222222222222222222'
          ],
          limit: '2'
        }
      },
      { kind: 'nativeTransfer', nativeTransfer: { limit: '3' } },
      {
        kind: 'contractCall',
        contractCall: {
          to: '0x3333333333333333333333333333333333333333',
          signature: 'transfer(address to,uint256 amount)',
          params: [
            { name: 'amount', type: 'uint256', operation: 'lte', value: '10', cumulative: true }
          ]
        }
      },
      {
        kind: 'typedDataSign',
        typedDataSign: {
          domain: {
            name: 'Example',
            chainId: '137',
            verifyingContract: '0x4444444444444444444444444444444444444444'
          },
          types,
          primaryType: 'Order',
          fields: [{ path: 'amount', operation: 'lte', value: '5' }],
          maxUses: 3,
          window: { start: '2099-01-01T00:00:00Z', duration: 3600, maxUses: 1 }
        }
      }
    ]);
  });

  it('refuses to authorize a grant kind it read back as unknown', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      createWalletWithSession().authorizeRemoteAccess({
        credentialId: 'credential-id',
        network: Networks.polygon,
        grants: [{ kind: 'unknown', wireKind: 'futureKind' }],
        expiresAt: '2099-01-01T00:00:00Z'
      })
    ).rejects.toMatchObject({ code: 'OMS_VALIDATION_ERROR' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('reads new grant kinds, unknown kinds, and typed-data usage', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        if (!input.toString().endsWith('/GetSessionUsage')) throw new Error('unexpected');
        return jsonResponse({
          entries: [
            { grant: { kind: 'nativeTransfer', nativeTransfer: { limit: '100' } }, used: '1' },
            {
              grant: {
                kind: 'typedDataSign',
                typedDataSign: {
                  domain: { name: 'Example', chainId: '137' },
                  types: { Login: [{ name: 'nonce', type: 'uint256' }] },
                  primaryType: 'Login',
                  window: { start: '2099-01-01T00:00:00Z', duration: 60, maxUses: 2 }
                }
              },
              uses: 4,
              window: { index: 1, uses: 2 }
            },
            { grant: { kind: 'futureKind', futureKind: { anything: true } } }
          ]
        });
      })
    );

    await expect(
      createWalletWithSession().getRemoteAccessSessionUsage({
        sessionId: 'session-1',
        network: Networks.amoy
      })
    ).resolves.toEqual([
      { grant: { kind: 'nativeTransfer', limit: 100n }, used: 1n },
      {
        grant: {
          kind: 'typedDataSign',
          domain: { name: 'Example', chainId: 137 },
          types: { Login: [{ name: 'nonce', type: 'uint256' }] },
          primaryType: 'Login',
          window: { start: '2099-01-01T00:00:00Z', duration: 60, maxUses: 2 }
        },
        uses: 4,
        window: { index: 1, uses: 2 }
      },
      { grant: { kind: 'unknown', wireKind: 'futureKind' } }
    ]);
  });

  it('rejects a remote session that belongs to another wallet', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = input.toString();
      if (url.endsWith('/GetSession')) {
        return jsonResponse({
          session: {
            sessionId: 'session-1',
            walletId: 'other-wallet-id',
            signerAddress: '0x1111111111111111111111111111111111111111',
            grants: { entries: [] },
            chainId: '80002',
            expiresAt: '2099-01-01T00:00:00Z'
          }
        });
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const wallet = createWalletWithSession();
    await expect(wallet.getRemoteAccessSession({ sessionId: 'session-1' })).rejects.toMatchObject({
      code: 'OMS_VALIDATION_ERROR',
      operation: 'wallet.getRemoteAccessSession',
      message: 'Session does not belong to the active wallet'
    });
    expect(requestCount(fetchMock, '/GetSession')).toBe(1);
  });

  it('rejects Solana message signing for an active Ethereum wallet', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const wallet = createWalletWithSession();
    await expect(wallet.signSolanaMessage({ message: 'hello solana' })).rejects.toMatchObject({
      code: 'OMS_VALIDATION_ERROR',
      operation: 'wallet.signSolanaMessage'
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects a remote authorization result after the active wallet session changes', async () => {
    let resolveAuthorize!: (response: Response) => void;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = input.toString();
      if (url.endsWith('/AuthorizeRemoteAccess')) {
        return new Promise<Response>((resolve) => {
          resolveAuthorize = resolve;
        });
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const wallet = createWalletWithSession();
    const authorization = wallet.authorizeRemoteAccess({
      credentialId: 'credential-id',
      network: Networks.polygon,
      grants: [
        {
          kind: 'nativeTransfer',
          to: '0x1111111111111111111111111111111111111111',
          limit: 1n
        }
      ],
      expiresAt: '2099-01-01T00:00:00Z'
    });

    await waitForRequest(fetchMock, '/AuthorizeRemoteAccess');
    await wallet.signOut();
    resolveAuthorize(jsonResponse({ sessionId: 'sess_01', expiry: '2099-01-01T00:00:00Z' }));

    await expect(authorization).rejects.toMatchObject({
      code: 'OMS_SESSION_MISSING',
      operation: 'wallet.authorizeRemoteAccess'
    });
  });

  it('revokes one remote session for a credential', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input.toString();
      if (url.endsWith('/RevokeAccess')) {
        expect(JSON.parse(init?.body as string)).toEqual({
          targetCredentialId: 'credential-id',
          walletId: 'wallet-id',
          sessionId: 'sess_01'
        });
        return jsonResponse({ ok: true });
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const wallet = createWalletWithSession();
    await expect(
      wallet.revokeAccess({ credentialId: 'credential-id', sessionId: 'sess_01' })
    ).resolves.toBeUndefined();
  });

  it('rejects access page iteration when the active session changes mid-page', async () => {
    let resolveSecondPage!: (response: Response) => void;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = input.toString();

      if (url.endsWith('/ListAccess')) {
        if (requestCount(fetchMock, '/ListAccess') === 1) {
          return jsonResponse({
            credentials: [testCredential('11')],
            page: { cursor: 'cursor-2' }
          });
        }

        return new Promise<Response>((resolve) => {
          resolveSecondPage = resolve;
        });
      }

      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const wallet = createWalletWithSession();
    const iterator = wallet.listAccessPages({ pageSize: 25 })[Symbol.asyncIterator]();

    await expect(iterator.next()).resolves.toEqual({
      done: false,
      value: { grants: [testCredential('11')], page: { cursor: 'cursor-2' } }
    });

    const secondPage = iterator.next();
    await waitForRequest(fetchMock, '/ListAccess', 2);
    await wallet.signOut();
    resolveSecondPage(
      jsonResponse({
        credentials: [testCredential('22')],
        page: {}
      })
    );

    await expect(secondPage).rejects.toMatchObject({
      code: 'OMS_SESSION_MISSING',
      operation: 'wallet.listAccessPages'
    });
  });

  it.each([
    {
      label: 'a missing network family',
      wallet: {
        id: 'wallet-invalid',
        keyOrigin: 'enclave',
        address: '0x1111111111111111111111111111111111111111'
      }
    },
    {
      label: 'an unsupported network family',
      wallet: {
        id: 'wallet-invalid',
        networkFamily: 'bitcoin',
        keyOrigin: 'enclave',
        address: 'bc1invalid'
      }
    },
    {
      label: 'an Ethereum wallet without a hex address',
      wallet: {
        id: 'wallet-invalid',
        networkFamily: 'evm',
        keyOrigin: 'enclave',
        address: 'TNPeeaaFB7K9cmo4uQpcU32zGK8G1NYqeL'
      }
    },
    {
      label: 'a missing key origin',
      wallet: {
        id: 'wallet-invalid',
        networkFamily: 'evm',
        address: '0x1111111111111111111111111111111111111111'
      }
    },
    {
      label: 'an unsupported key origin',
      wallet: {
        id: 'wallet-invalid',
        networkFamily: 'evm',
        keyOrigin: 'custodial',
        address: '0x1111111111111111111111111111111111111111'
      }
    }
  ])('classifies wallet responses with $label as invalid responses', async ({ wallet: result }) => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        if (input.toString().endsWith('/CreateWallet')) {
          return jsonResponse({ wallet: result });
        }
        throw new Error(`Unexpected request: ${input.toString()}`);
      })
    );

    await expect(createWalletWithSession().createWallet()).rejects.toMatchObject({
      code: 'OMS_INVALID_RESPONSE',
      operation: 'wallet.createWallet'
    });
  });

  it.each([
    {
      label: 'an unsupported credential type',
      credential: {
        ...testCredential(),
        type: 'delegated',
        sessionId: 'session-1',
        metadata: {
          appUrl: 'https://app.example',
          appName: 'Example App',
          appLogoUrl: 'https://app.example/logo.png',
          custom: {}
        },
        grants: { entries: [] }
      }
    },
    {
      label: 'incomplete remote session data',
      credential: {
        ...testCredential(),
        type: 'remote',
        sessionId: 'session-1'
      }
    }
  ])('classifies access entries with $label as invalid responses', async ({ credential }) => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        if (input.toString().endsWith('/ListAccess')) {
          return jsonResponse({ credentials: [credential], page: {} });
        }
        throw new Error(`Unexpected request: ${input.toString()}`);
      })
    );

    await expect(createWalletWithSession().listAccess()).rejects.toMatchObject({
      code: 'OMS_INVALID_RESPONSE',
      operation: 'wallet.listAccess'
    });
  });
});

function testCredential(seed = '11', isCaller = true) {
  return {
    type: 'direct',
    credentialId: '0x' + seed.repeat(32),
    expiresAt: '2099-01-01T00:00:00Z',
    isCaller
  };
}
