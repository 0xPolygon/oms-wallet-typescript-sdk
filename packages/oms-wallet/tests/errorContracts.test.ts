import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  LocalStorageManager,
  MemoryStorageManager,
  Networks,
  OMSWallet,
  OMSWalletError,
  OMSWalletRequestError,
  OmsRelayOidcProviders,
  SessionStorageManager,
  WalletImportCipherSuite,
  WebCryptoP256CredentialSigner,
  isOMSWalletError,
  type CredentialSigner,
  type StorageManager
} from '../src';
import { FakeWaas } from './fixtures/fakeWaas.js';
import { MockSigner, jsonResponse, quoteResponse } from './fixtures/helpers.js';
import { testWalletAccount } from './fixtures/walletAccount.js';
vi.mock('../src/attestation', async (importOriginal) =>
  (await import('./fixtures/signInAttestation')).withoutSignInAttestation(importOriginal)
);

const walletAddress = '0x9999999999999999999999999999999999999999';
const otherAddress = '0x1111111111111111111111111111111111111111';

let waas: FakeWaas;

beforeEach(() => {
  waas = new FakeWaas();
  waas.install();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

type Action = () => Promise<unknown>;

const upstreamWaas = (name: string, code: string, status: number | null, message = name) => ({
  service: 'waas' as const,
  name,
  code,
  message,
  status
});
const upstreamIndexer = (
  code: string | null,
  name: string | null,
  status: number | null,
  message: string
) => ({
  service: 'indexer' as const,
  name,
  code,
  message,
  status
});
const transportFailure = upstreamWaas('WebrpcRequestFailed', '-1', null, 'request failed');

/** The shape of an error with no upstream details. */
const local = (name: string, code: string | null, operation: string | null, message: string) => ({
  name,
  code,
  operation,
  message,
  status: null,
  retryable: null as boolean | null,
  txnId: null,
  upstreamError: null
});

function throwTransportError(): never {
  throw new TypeError('fetch failed');
}

describe('public API error contracts', () => {
  describe('WaaS failures', () => {
    it.each([
      {
        title: 'a transport failure',
        respond: () => vi.stubGlobal('fetch', vi.fn(throwTransportError)),
        expected: {
          code: 'OMS_REQUEST_FAILED',
          message: 'request failed',
          retryable: true,
          status: null,
          upstreamError: transportFailure
        }
      },
      {
        title: 'a non-JSON HTTP response',
        respond: () =>
          vi.stubGlobal(
            'fetch',
            vi.fn(
              async () =>
                new Response('<html>Bad Gateway</html>', {
                  status: 502,
                  headers: { 'Content-Type': 'text/html' }
                })
            )
          ),
        expected: {
          code: 'OMS_HTTP_ERROR',
          message:
            'Unreadable response from the wallet service (HTTP 502). If this repeats, check the publishable key.',
          retryable: true,
          status: 502,
          upstreamError: upstreamWaas('WebrpcBadResponse', '-5', 502, 'bad response')
        }
      },
      {
        title: 'a rejected publishable key',
        respond: () =>
          waas.on('CommitVerifier', () =>
            jsonResponse(
              {
                code: 0,
                name: 'WebrpcEndpoint',
                message: 'endpoint error',
                cause: 'InvalidCredentials 1003',
                status: 401
              },
              401
            )
          ),
        expected: {
          code: 'OMS_HTTP_ERROR',
          message:
            'endpoint error: InvalidCredentials 1003. Check the publishable key and, for web apps, that this origin is in its allowed origins in the OMS Dashboard.',
          retryable: false,
          status: 401,
          upstreamError: {
            ...upstreamWaas('WebrpcEndpoint', '0', 401, 'endpoint error'),
            cause: 'InvalidCredentials 1003'
          }
        }
      }
    ])('maps $title with upstream details', async ({ respond, expected }) => {
      respond();

      await expect(
        publicError(() => createOmsClient().wallet.startEmailAuth({ email: 'user@example.com' }))
      ).resolves.toEqual({
        name: 'OMSWalletRequestError',
        operation: 'wallet.startEmailAuth',
        txnId: null,
        ...expected
      });
    });

    it('maps a WaaS domain error, keeping its cause', async () => {
      const cause = 'commitment was completed at 2026-01-01T00:00:00Z';
      waas.on('CompleteAuth', () =>
        jsonResponse(
          {
            code: 7008,
            name: 'CommitmentConsumed',
            message: 'The authentication commitment has already been used',
            cause,
            status: 400
          },
          400
        )
      );
      const oms = createOmsClient();
      await oms.wallet.startEmailAuth({ email: 'user@example.com' });
      const code = waas.sentCodes.get('user@example.com')!;

      await expect(publicError(() => oms.wallet.completeEmailAuth({ code }))).resolves.toEqual({
        name: 'OMSWalletRequestError',
        code: 'OMS_AUTH_COMMITMENT_CONSUMED',
        operation: 'wallet.completeEmailAuth',
        message: `The authentication commitment has already been used: ${cause}`,
        retryable: false,
        status: 400,
        txnId: null,
        upstreamError: {
          ...upstreamWaas(
            'CommitmentConsumed',
            '7008',
            400,
            'The authentication commitment has already been used'
          ),
          cause
        }
      });
      // The pending attempt is cleared, so the used answer is never sent again.
      await expect(oms.wallet.completeEmailAuth({ code })).rejects.toMatchObject({
        code: 'OMS_SESSION_MISSING',
        operation: 'wallet.completeEmailAuth',
        message: 'No email sign-in in progress. Call startEmailAuth first.'
      });
      expect(waas.requestsOf('CompleteAuth')).toHaveLength(1);
    });

    it('maps a missing wallet-import attestation document, for staging and development keys', async () => {
      const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        expect(new Headers(init?.headers).get('X-Attestation-Nonce')).toMatch(
          /^[A-Za-z0-9./+_=-]{24}$/
        );
        return jsonResponse({ keyId: 'key-1', publicKey: 'AQID' });
      });
      vi.stubGlobal('fetch', fetchMock);

      for (const publishableKey of ['pk_stg_sdbx_project_key', 'pk_dev_sdbx_project_key']) {
        const oms = createOmsClientWithSession({ publishableKey });

        await expect(
          publicError(() =>
            oms.wallet.getWalletImportRecipientKey({
              cipherSuite: WalletImportCipherSuite.P256Sha256Aes256Gcm
            })
          )
        ).resolves.toEqual({
          ...local(
            'OMSWalletResponseError',
            'OMS_ATTESTATION_VERIFICATION_FAILED',
            'wallet.getWalletImportRecipientKey',
            'WaaS response is missing its attestation document'
          ),
          retryable: false
        });
      }
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it('maps WaaS signature validation transport failures for each verification operation', async () => {
      vi.stubGlobal('fetch', vi.fn(throwTransportError));
      const oms = createOmsClient();
      const calls: Array<[string, Action]> = [
        [
          'wallet.isValidMessageSignature',
          () =>
            oms.wallet.isValidMessageSignature({
              network: Networks.polygon,
              walletAddress,
              message: 'hello',
              signature: '0xmessage'
            })
        ],
        [
          'wallet.isValidSolanaMessageSignature',
          () =>
            oms.wallet.isValidSolanaMessageSignature({
              walletAddress: '9xQeWvG816bUx9EPjHmaT23yvVMuZwHngkQF5JC9YjCy',
              message: 'hello',
              signature: 'base58-signature'
            })
        ],
        [
          'wallet.isValidTypedDataSignature',
          () =>
            oms.wallet.isValidTypedDataSignature({
              network: Networks.polygon,
              walletAddress,
              typedData: { types: {}, message: {}, primaryType: 'Message' },
              signature: '0xtyped'
            })
        ]
      ];

      for (const [operation, action] of calls) {
        await expect(publicError(action)).resolves.toMatchObject({
          code: 'OMS_REQUEST_FAILED',
          operation,
          retryable: true,
          upstreamError: transportFailure
        });
      }
    });

    it('maps transaction status lookups to a request error', async () => {
      waas.on('TransactionStatus', () => transactionNotFound());

      await expect(
        publicError(() => createOmsClient().wallet.getTransactionStatus({ txnId: 'txn-missing' }))
      ).resolves.toEqual({
        name: 'OMSWalletRequestError',
        code: 'OMS_REQUEST_FAILED',
        operation: 'wallet.getTransactionStatus',
        message: 'Transaction not found',
        retryable: false,
        status: 404,
        txnId: null,
        upstreamError: upstreamWaas('TransactionNotFound', '7308', 404, 'Transaction not found')
      });
    });

    it('maps access operation failures for each method', async () => {
      const oms = await signedInOms();
      waas.fail('ListAccess', 'Unauthorized', 3);
      waas.fail('RevokeAccess', 'Unauthorized');

      for (const [operation, action] of [
        ['wallet.listAccess', () => oms.wallet.listAccess()],
        ['wallet.listAccessPage', () => oms.wallet.listAccessPage()],
        ['wallet.listAccessPages', () => iterateAccessPages(oms.wallet.listAccessPages())],
        ['wallet.revokeAccess', () => oms.wallet.revokeAccess({ credentialId: 'credential-1' })]
      ] as Array<[string, Action]>) {
        await expect(publicError(action)).resolves.toMatchObject({
          name: 'OMSWalletRequestError',
          code: 'OMS_REQUEST_FAILED',
          operation,
          retryable: false,
          status: 401,
          upstreamError: upstreamWaas('Unauthorized', '7207', 401)
        });
      }
    });
  });

  describe('transactions', () => {
    async function sendSponsored(oms: OMSWallet) {
      return oms.wallet.sendTransaction({
        network: Networks.polygon,
        to: otherAddress,
        value: 0n
      });
    }

    it('refuses an unsponsored transaction without fee options before Execute', async () => {
      const oms = await signedInOms();
      quote(waas, { sponsored: false });

      await expect(
        publicError(() =>
          oms.wallet.sendTransaction({
            network: Networks.polygon,
            to: otherAddress,
            value: 0n,
            waitForStatus: false
          })
        )
      ).resolves.toEqual(
        local(
          'OMSWalletValidationError',
          'OMS_VALIDATION_ERROR',
          'wallet.sendTransaction',
          'No fee options available for unsponsored transaction'
        )
      );
      expect(waas.requestsOf('Execute')).toHaveLength(0);
    });

    it('maps an Execute failure to an unconfirmed write after retrying', async () => {
      const oms = await signedInOms();
      vi.useFakeTimers();
      quote(waas);
      waas.on('Execute', throwTransportError);

      const pending = publicError(() => sendSponsored(oms));
      await vi.advanceTimersByTimeAsync(7_000);

      await expect(pending).resolves.toEqual({
        name: 'OMSWalletTransactionError',
        code: 'OMS_TRANSACTION_EXECUTION_UNCONFIRMED',
        operation: 'wallet.execute',
        message: 'Transaction execution failed before status could be confirmed',
        retryable: false,
        status: null,
        txnId: 'txn-1',
        upstreamError: transportFailure
      });
      expect(waas.requestsOf('Execute')).toHaveLength(4);
    });

    it('maps a simulation-reverted Execute to a request error and keeps the session', async () => {
      const oms = await signedInOms();
      quote(waas);
      waas.on('Execute', () =>
        jsonResponse(
          {
            code: 7314,
            name: 'TransactionSimulationFailed',
            message: 'Transaction simulation failed; the call would revert on-chain',
            status: 400
          },
          400
        )
      );

      await expect(publicError(() => sendSponsored(oms))).resolves.toEqual({
        name: 'OMSWalletRequestError',
        code: 'OMS_REQUEST_FAILED',
        operation: 'wallet.execute',
        message: 'Transaction simulation failed; the call would revert on-chain',
        retryable: false,
        status: 400,
        txnId: null,
        upstreamError: upstreamWaas(
          'TransactionSimulationFailed',
          '7314',
          400,
          'Transaction simulation failed; the call would revert on-chain'
        )
      });
      expect(oms.wallet.session).toBeDefined();
    });

    it.each([
      {
        title: 'a transport failure',
        respond: throwTransportError,
        status: null,
        upstreamError: transportFailure
      },
      {
        title: 'a backend error',
        respond: transactionNotFound,
        status: 404,
        upstreamError: upstreamWaas('TransactionNotFound', '7308', 404, 'Transaction not found')
      }
    ])(
      'maps a status polling failure from $title to a retryable error with the txn ID',
      async ({ respond, status, upstreamError }) => {
        const oms = await signedInOms();
        quote(waas);
        waas.on('Execute', () => jsonResponse({ status: 'pending' }));
        waas.on('TransactionStatus', respond);

        await expect(publicError(() => sendSponsored(oms))).resolves.toEqual({
          name: 'OMSWalletTransactionError',
          code: 'OMS_TRANSACTION_STATUS_LOOKUP_FAILED',
          operation: 'wallet.transactionStatus',
          message: 'Transaction was submitted, but status polling failed',
          retryable: true,
          status,
          txnId: 'txn-1',
          upstreamError
        });
      }
    );
  });

  describe('local state', () => {
    it('refuses completing email auth with no pending attempt or one already in flight', async () => {
      await expect(
        publicError(() => createOmsClient().wallet.completeEmailAuth({ code: '123456' }))
      ).resolves.toEqual(
        local(
          'OMSWalletSessionError',
          'OMS_SESSION_MISSING',
          'wallet.completeEmailAuth',
          'No email sign-in in progress. Call startEmailAuth first.'
        )
      );

      const oms = createOmsClient();
      await oms.wallet.startEmailAuth({ email: 'user@example.com' });
      const code = waas.sentCodes.get('user@example.com')!;
      const held = holdRequest('CompleteAuth');
      const first = oms.wallet.completeEmailAuth({ code, walletSelection: 'manual' });
      await held.arrived;

      await expect(
        publicError(() =>
          oms.wallet.completeEmailAuth({ code: '654321', walletSelection: 'manual' })
        )
      ).resolves.toEqual(
        local(
          'OMSWalletSessionError',
          'OMS_SESSION_MISSING',
          'wallet.completeEmailAuth',
          'Email auth completion is already in flight'
        )
      );
      held.release();
      await first;
    });

    it('refuses a pending wallet selection that is unavailable, stale or already acting', async () => {
      const identity = waas.emailIdentity('user@example.com');
      waas.addWallet(identity, { id: 'wallet-1' });
      const selection = (code = 'unused') => ({ code, walletSelection: 'manual' as const });
      const signInPending = async (oms: OMSWallet, email: string) => {
        await oms.wallet.startEmailAuth({ email });
        return oms.wallet.completeEmailAuth(selection(waas.sentCodes.get(email)));
      };
      const selectionError = (code: string, message: string, method: string) =>
        local('OMSWalletSelectionError', code, `wallet.pendingWalletSelection.${method}`, message);
      const unavailable = await signInPending(createOmsClient(), 'user@example.com');
      await expect(
        publicError(() => unavailable.selectWallet({ walletId: 'wallet-missing' }))
      ).resolves.toEqual(
        selectionError(
          'OMS_WALLET_SELECTION_UNAVAILABLE',
          'Selected wallet is not one of the available options',
          'selectWallet'
        )
      );

      const staleOms = createOmsClient();
      const stale = await signInPending(staleOms, 'user@example.com');
      await signInPending(staleOms, 'user@example.com');
      const staleMessage = 'Pending wallet selection is no longer active';
      await expect(
        publicError(() => stale.selectWallet({ walletId: 'wallet-1' }))
      ).resolves.toEqual(
        selectionError('OMS_WALLET_SELECTION_STALE', staleMessage, 'selectWallet')
      );
      await expect(
        publicError(() => stale.createAndSelectWallet({ reference: 'stale' }))
      ).resolves.toEqual(
        selectionError('OMS_WALLET_SELECTION_STALE', staleMessage, 'createAndSelectWallet')
      );

      const busy = await signInPending(createOmsClient(), 'user@example.com');
      const held = holdRequest('UseWallet');
      const first = busy.selectWallet({ walletId: 'wallet-1' });
      await held.arrived;
      const inFlight = 'Pending wallet selection already has an action in flight';
      await expect(publicError(() => busy.selectWallet({ walletId: 'wallet-1' }))).resolves.toEqual(
        selectionError('OMS_WALLET_SELECTION_IN_FLIGHT', inFlight, 'selectWallet')
      );
      await expect(
        publicError(() => busy.createAndSelectWallet({ reference: 'fresh' }))
      ).resolves.toEqual(
        selectionError('OMS_WALLET_SELECTION_IN_FLIGHT', inFlight, 'createAndSelectWallet')
      );
      held.release();
      await first;
    });

    it('refuses every protected wallet method without a session, sending no request', async () => {
      const oms = createOmsClient();
      const calls: Array<[string, Action]> = [
        ['wallet.listWallets', () => oms.wallet.listWallets()],
        ['wallet.useWallet', () => oms.wallet.useWallet({ walletId: 'wallet-1' })],
        ['wallet.claimWallet', () => oms.wallet.claimWallet({ walletId: 'wallet-1' })],
        ['wallet.createWallet', () => oms.wallet.createWallet()],
        ['wallet.getIdToken', () => oms.wallet.getIdToken()],
        [
          'wallet.signMessage',
          () => oms.wallet.signMessage({ network: Networks.polygon, message: 'hello' })
        ],
        [
          'wallet.signTypedData',
          () => oms.wallet.signTypedData({ network: Networks.polygon, typedData: {} })
        ],
        [
          'wallet.sendTransaction',
          () =>
            oms.wallet.sendTransaction({ network: Networks.polygon, to: otherAddress, value: 1n })
        ],
        [
          'wallet.callContract',
          () =>
            oms.wallet.callContract({
              network: Networks.polygon,
              contractAddress: otherAddress,
              method: 'transfer',
              args: [{ type: 'uint256', value: '1' }]
            })
        ],
        ['wallet.listAccess', () => oms.wallet.listAccess()],
        ['wallet.listAccessPage', () => oms.wallet.listAccessPage()],
        ['wallet.listAccessPages', () => iterateAccessPages(oms.wallet.listAccessPages())],
        ['wallet.revokeAccess', () => oms.wallet.revokeAccess({ credentialId: 'credential-1' })]
      ];

      for (const [operation, action] of calls) {
        await expect(publicError(action)).resolves.toEqual(
          local(
            'OMSWalletSessionError',
            'OMS_SESSION_MISSING',
            operation,
            operation === 'wallet.listWallets'
              ? 'No active wallet session. Sign in first with startEmailAuth or signInAsGuest.'
              : 'No active wallet session. Sign in first with startEmailAuth or signInAsGuest.'
          )
        );
      }
      expect(waas.requests).toHaveLength(0);
    });
  });

  describe('OIDC', () => {
    const callback = 'https://app.example/auth/callback';
    const validation = (operation: string, message: string) =>
      local('OMSWalletValidationError', 'OMS_VALIDATION_ERROR', operation, message);

    it('maps local OIDC errors without upstream details', async () => {
      const oms = createOmsClient();
      const cases: Array<[Action, ReturnType<typeof local>]> = [
        [
          () =>
            createOmsClient({ redirectAuthStorage: null }).wallet.startOidcRedirectAuth({
              provider: testOidcProvider()
            }),
          validation(
            'wallet.startOidcRedirectAuth',
            'OIDC redirect auth requires redirectAuthStorage or browser sessionStorage'
          )
        ],
        [
          () =>
            createOmsClient({
              redirectAuthStorage: new ThrowingSetStorage()
            }).wallet.startOidcRedirectAuth({ provider: testOidcProvider() }),
          local(
            'OMSWalletStorageError',
            'OMS_STORAGE_ERROR',
            'wallet.startOidcRedirectAuth',
            'OIDC redirect auth state persistence failed'
          )
        ],
        [
          () => oms.wallet.completeOidcRedirectAuth({ callbackUrl: callback }),
          validation(
            'wallet.completeOidcRedirectAuth',
            'OIDC callback URL is missing code or state'
          )
        ],
        [
          async () => {
            const started = await oms.wallet.startOidcRedirectAuth({
              provider: testOidcProvider()
            });
            return oms.wallet.completeOidcRedirectAuth({
              callbackUrl: `${callback}?error=access_denied&error_description=User%20cancelled&state=${authorizationState(started)}`
            });
          },
          {
            name: 'OMSWalletSessionError',
            code: 'OMS_SIGN_IN_CANCELLED',
            operation: 'wallet.completeOidcRedirectAuth',
            message: 'The sign-in was cancelled.',
            status: null,
            retryable: false,
            txnId: null,
            upstreamError: null
          }
        ],
        [
          () =>
            createOmsClient().wallet.completeOidcRedirectAuth({
              callbackUrl: `${callback}?code=code-1&state=state-1`
            }),
          validation('wallet.completeOidcRedirectAuth', 'No pending OIDC redirect auth found')
        ],
        [
          async () => {
            const started = await oms.wallet.startOidcRedirectAuth({
              provider: testOidcProvider()
            });
            return oms.wallet.completeOidcRedirectAuth({
              callbackUrl: `${callback}?code=code-1&state=${authorizationState(started)}`,
              cleanUrl: true
            });
          },
          validation(
            'wallet.completeOidcRedirectAuth',
            'cleanUrl requires replaceUrl or browser history support'
          )
        ],
        [
          () => oms.wallet.signInWithOidcRedirect({ provider: OmsRelayOidcProviders.google }),
          validation(
            'wallet.signInWithOidcRedirect',
            'signInWithOidcRedirect requires currentUrl outside a browser'
          )
        ],
        [
          () =>
            oms.wallet.signInWithOidcRedirect({
              provider: testOidcProvider(),
              currentUrl: 'https://app.example/login'
            }),
          validation(
            'wallet.signInWithOidcRedirect',
            'signInWithOidcRedirect requires assignUrl outside a browser'
          )
        ],
        [
          () => oms.wallet.signMessage({ network: 'amoy' as never, message: 'hello' }),
          validation(
            'wallet.signMessage',
            'network must be a value from Networks, for example Networks.amoy.'
          )
        ],
        [
          () =>
            oms.wallet.sendTransaction({
              network: Networks.polygon,
              to: otherAddress,
              value: '1' as never
            }),
          validation(
            'wallet.sendTransaction',
            "value must be a bigint in wei, for example parseUnits('0.001', 18) from viem."
          )
        ],
        [
          () => oms.indexer.getBalances({ walletAddress: '0x1234' }),
          validation('indexer.getBalances', 'walletAddress is not a valid EVM address: 0x1234')
        ],
        [
          () =>
            oms.wallet.isValidMessageSignature({
              walletAddress: '0x1234',
              message: 'hello',
              signature: '0xsig'
            }),
          validation(
            'wallet.isValidMessageSignature',
            'walletAddress is not a valid EVM address: 0x1234'
          )
        ],
        [
          () =>
            oms.wallet.signInWithOidcIdToken({
              idToken: 'not-a-jwt',
              issuer: 'https://accounts.google.com',
              audience: 'google-client-id'
            }),
          validation(
            'wallet.signInWithOidcIdToken',
            'OIDC ID token must contain header and payload sections'
          )
        ]
      ];

      for (const [action, expected] of cases) {
        await expect(publicError(action)).resolves.toEqual(expected);
      }
    });

    it('maps a redirect whose state nonce or signer no longer matches', async () => {
      const nonceOms = createOmsClient();
      await nonceOms.wallet.startOidcRedirectAuth({ provider: testOidcProvider() });
      await expect(
        publicError(() =>
          nonceOms.wallet.completeOidcRedirectAuth({
            callbackUrl: `${callback}?code=auth-code&state=${encodeTestOidcState({ nonce: 'bad-nonce', scope: 'project-id' })}`
          })
        )
      ).resolves.toEqual(
        validation('wallet.completeOidcRedirectAuth', 'OIDC state nonce mismatch')
      );

      const signer = new MockSigner();
      const signerOms = createOmsClient({ credentialSigner: signer });
      const started = await signerOms.wallet.startOidcRedirectAuth({
        provider: testOidcProvider()
      });
      signer.setCredential('0x04' + '99'.repeat(64));
      await expect(
        publicError(() =>
          signerOms.wallet.completeOidcRedirectAuth({
            callbackUrl: `${callback}?code=auth-code&state=${authorizationState(started)}`
          })
        )
      ).resolves.toEqual(
        local(
          'OMSWalletSessionError',
          'OMS_SESSION_MISSING',
          'wallet.completeOidcRedirectAuth',
          'OIDC redirect auth signer mismatch'
        )
      );
    });
  });

  describe('indexer', () => {
    const getBalances = () =>
      createOmsClient().indexer.getBalances({
        networks: [Networks.polygon],
        walletAddress,
        includeMetadata: false
      });

    it.each([
      {
        title: 'a backend error with a cause',
        respond: () =>
          jsonResponse(
            {
              error: 'Unavailable',
              code: 'INDEXER_UNAVAILABLE',
              message: 'Indexer is unavailable',
              cause: 'upstream node timed out'
            },
            503
          ),
        expected: {
          code: 'OMS_HTTP_ERROR',
          message: 'Indexer is unavailable',
          retryable: true,
          status: 503,
          upstreamError: {
            ...upstreamIndexer('INDEXER_UNAVAILABLE', 'Unavailable', 503, 'Indexer is unavailable'),
            cause: 'upstream node timed out'
          }
        }
      },
      {
        title: 'a non-JSON HTTP error without the raw body',
        respond: () =>
          new Response('<html>Bad Gateway</html>', {
            status: 502,
            headers: { 'Content-Type': 'text/html' }
          }),
        expected: {
          code: 'OMS_HTTP_ERROR',
          message:
            'Unreadable response from the wallet service (HTTP 502). If this repeats, check the publishable key.',
          retryable: true,
          status: 502,
          upstreamError: upstreamIndexer(
            null,
            null,
            502,
            'indexer.getBalances failed with HTTP 502'
          )
        }
      },
      {
        title: 'a transport failure',
        respond: throwTransportError,
        expected: {
          code: 'OMS_REQUEST_FAILED',
          message: 'fetch failed',
          retryable: true,
          status: null,
          upstreamError: upstreamIndexer(null, 'TypeError', null, 'fetch failed')
        }
      },
      {
        title: 'a malformed response',
        respond: () => new Response('not-json', { status: 200 }),
        expected: {
          name: 'OMSWalletResponseError',
          code: 'OMS_INVALID_RESPONSE',
          message: 'Invalid JSON response from indexer.getBalances',
          retryable: null,
          status: 200,
          upstreamError: upstreamIndexer(
            null,
            null,
            200,
            'Invalid JSON response from indexer.getBalances'
          )
        }
      }
    ])('maps $title', async ({ respond, expected }) => {
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => respond())
      );

      await expect(publicError(getBalances)).resolves.toEqual({
        name: 'OMSWalletRequestError',
        operation: 'indexer.getBalances',
        txnId: null,
        ...expected
      });
    });

    it.each([
      [
        'indexer.getSolanaBalances',
        (oms: OMSWallet) => oms.indexer.getSolanaBalances({ walletAddress: 'solana-wallet' })
      ],
      [
        'indexer.getTransactionHistory',
        (oms: OMSWallet) =>
          oms.indexer.getTransactionHistory({ networks: [Networks.polygon], walletAddress })
      ]
    ] as const)('names %s as the operation of a backend error', async (operation, call) => {
      vi.stubGlobal(
        'fetch',
        vi.fn(async () =>
          jsonResponse(
            { error: 'Unavailable', code: 'INDEXER_UNAVAILABLE', message: 'unavailable' },
            503
          )
        )
      );

      await expect(publicError(() => call(createOmsClient()))).resolves.toMatchObject({
        code: 'OMS_HTTP_ERROR',
        operation,
        status: 503,
        retryable: true,
        upstreamError: { service: 'indexer', code: 'INDEXER_UNAVAILABLE' }
      });
    });
  });

  describe('exported helpers', () => {
    it('keeps storage and signer runtime failures plain errors', async () => {
      vi.stubGlobal('localStorage', undefined);
      vi.stubGlobal('sessionStorage', undefined);
      vi.stubGlobal('crypto', undefined);

      const cases: Array<[Action, string]> = [
        [
          () => Promise.resolve(new LocalStorageManager().get('key')),
          'LocalStorageManager requires globalThis.localStorage'
        ],
        [
          () => Promise.resolve(new SessionStorageManager().get('key')),
          'SessionStorageManager requires globalThis.sessionStorage'
        ],
        [
          () => new WebCryptoP256CredentialSigner().credentialId(),
          'WebCrypto SubtleCrypto is required for the default OMS credential signer'
        ]
      ];
      for (const [action, message] of cases) {
        await expect(publicError(action)).resolves.toEqual(local('Error', null, null, message));
      }
    });

    it('exposes the error helper and subclass fields', () => {
      const upstreamError = upstreamWaas('WebrpcBadResponse', '-5', 502, 'bad response');
      const error = new OMSWalletRequestError({
        code: 'OMS_HTTP_ERROR',
        operation: 'wallet.startEmailAuth',
        message: 'bad gateway',
        status: 502,
        retryable: true,
        upstreamError: upstreamError as OMSWalletRequestError['upstreamError']
      });

      expect(isOMSWalletError(error)).toBe(true);
      expect(isOMSWalletError(new Error('plain'))).toBe(false);
      expect(error).toBeInstanceOf(OMSWalletError);
      expect(serializeError(error)).toEqual({
        name: 'OMSWalletRequestError',
        code: 'OMS_HTTP_ERROR',
        operation: 'wallet.startEmailAuth',
        message: 'bad gateway',
        status: 502,
        retryable: true,
        txnId: null,
        upstreamError
      });
    });
  });
});

function transactionNotFound(): Response {
  return jsonResponse(
    { code: 7308, name: 'TransactionNotFound', message: 'Transaction not found', status: 404 },
    404
  );
}

function quote(fake: FakeWaas, options: { sponsored?: boolean } = {}): void {
  fake.on('PrepareEthereumTransaction', () =>
    quoteResponse({ sponsored: options.sponsored ?? true })
  );
}

/** Delays the next request of `method` until released; later requests pass straight through. */
function holdRequest(method: string): { arrived: Promise<void>; release: () => void } {
  const inner = globalThis.fetch;
  let release!: () => void;
  let arrive!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const arrived = new Promise<void>((resolve) => (arrive = resolve));
  let held = false;
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    if (!held && input.toString().endsWith(`/${method}`)) {
      held = true;
      arrive();
      await gate;
    }
    return inner(input, init);
  });
  return { arrived, release };
}

async function signedInOms(): Promise<OMSWallet> {
  const oms = createOmsClient();
  await oms.wallet.startEmailAuth({ email: 'user@example.com' });
  await oms.wallet.completeEmailAuth({ code: waas.sentCodes.get('user@example.com')! });
  return oms;
}

async function publicError(action: Action) {
  try {
    await action();
  } catch (error) {
    return serializeError(error);
  }

  throw new Error('Expected public API call to reject');
}

async function iterateAccessPages(pages: AsyncIterable<unknown>): Promise<void> {
  for await (const _page of pages) {
    return;
  }
}

function serializeError(error: unknown) {
  const value = error as Record<string, unknown>;
  const upstream = value.upstreamError as Record<string, unknown> | undefined;
  const text = (field: unknown) => (typeof field === 'string' ? field : null);
  const number = (field: unknown) => (typeof field === 'number' ? field : null);
  return {
    name: error instanceof Error ? error.name : text(value.name),
    code: text(value.code),
    operation: text(value.operation),
    message: error instanceof Error ? error.message : String(error),
    status: number(value.status),
    retryable: typeof value.retryable === 'boolean' ? value.retryable : null,
    txnId: text(value.txnId),
    upstreamError:
      upstream && typeof upstream === 'object'
        ? {
            service: text(upstream.service),
            name: text(upstream.name),
            code: typeof upstream.code === 'number' ? upstream.code : text(upstream.code),
            message: text(upstream.message),
            ...(upstream.cause === undefined ? {} : { cause: text(upstream.cause) }),
            status: number(upstream.status)
          }
        : null
  };
}

type CreateOmsClientParams = {
  credentialSigner?: CredentialSigner;
  publishableKey?: string;
  redirectAuthStorage?: StorageManager | null;
};

function createOmsClient(params: CreateOmsClientParams = {}): OMSWallet {
  const clientParams: ConstructorParameters<typeof OMSWallet>[0] = {
    publishableKey: params.publishableKey ?? 'pk_dev_sdbx_project_key',
    storage: new MemoryStorageManager(),
    credentialSigner: params.credentialSigner ?? new MockSigner()
  };

  if (params.redirectAuthStorage !== null) {
    clientParams.redirectAuthStorage = params.redirectAuthStorage ?? new MemoryStorageManager();
  }

  return new OMSWallet(clientParams);
}

class ThrowingSetStorage implements StorageManager {
  get(): string | null {
    return null;
  }

  set(): void {
    throw new Error('OIDC redirect state save failed');
  }

  delete(): void {}
}

function createOmsClientWithSession(params: CreateOmsClientParams = {}): OMSWallet {
  const oms = createOmsClient(params);
  (oms.wallet as any).persistSession(testWalletAccount('wallet-id', walletAddress), {
    expiresAt: '2099-01-01T00:00:00Z',
    auth: { type: 'email', email: 'user@example.com' },
    signerCredentialId: '0x04' + '11'.repeat(64),
    signerKeyType: 'ecdsa-p256-sha256'
  });
  return oms;
}

function testOidcProvider() {
  return {
    clientId: 'client-id',
    issuer: 'https://issuer.example',
    authorizationUrl: 'https://issuer.example/oauth/authorize',
    providerRedirectUri: 'https://app.example/auth/callback'
  };
}

function authorizationState(result: { authorizationUrl: string }): string {
  const state = new URL(result.authorizationUrl).searchParams.get('state');
  if (!state) throw new Error('Authorization URL is missing state');
  return state;
}

function encodeTestOidcState(payload: { nonce: string; scope: string }): string {
  let binary = '';
  for (const byte of new TextEncoder().encode(JSON.stringify(payload))) {
    binary += String.fromCharCode(byte);
  }

  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
