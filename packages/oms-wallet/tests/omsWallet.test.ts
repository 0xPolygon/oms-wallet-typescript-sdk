import { afterEach, describe, expect, it, vi } from 'vitest';

import { Networks, OMSWallet, SolanaNetworks, TronNetworks } from '../src';
import { parsePublishableKey } from '../src/publishableKey';
import { MemoryStorageManager } from '../src/storageManager';
import { jsonResponse } from './fixtures/helpers.js';

const walletAddress = '0x9999999999999999999999999999999999999999';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('OMSWallet publishable key routing', () => {
  it.each([
    [
      'pk_local_sdbx_project_key',
      'https://sandbox-api.local.polygon-dev.technology',
      ['0'.repeat(96)]
    ],
    ['pk_local_live_project_key', 'https://api.local.polygon-dev.technology', ['0'.repeat(96)]],
    ['pk_dev_sdbx_project_key', 'https://sandbox-api.dev.polygon-dev.technology', ['0'.repeat(96)]],
    ['pk_dev_live_project_key', 'https://api.dev.polygon-dev.technology', ['0'.repeat(96)]],
    [
      'pk_stg_sdbx_project_key',
      'https://sandbox-api.stg.polygon-dev.technology',
      [
        '982d091f57a360e79219dfdd5fcb469318766702127cc546eee8bd7b5e275c99ab12ebc3dba91d01e8de6bc862761485'
      ]
    ],
    [
      'pk_stg_live_project_key',
      'https://api.stg.polygon-dev.technology',
      [
        '982d091f57a360e79219dfdd5fcb469318766702127cc546eee8bd7b5e275c99ab12ebc3dba91d01e8de6bc862761485'
      ]
    ],
    [
      'pk_sdbx_project_key',
      'https://sandbox-api.polygon.technology',
      [
        'c2f51e0dfe9032b98e6d8ce242aeafde599bb10b3814a1b399c50c30700cd09632da5f9f097f2c4626f8a1a2f66905a9'
      ]
    ],
    [
      'pk_live_project_key',
      'https://api.polygon.technology',
      [
        'c2f51e0dfe9032b98e6d8ce242aeafde599bb10b3814a1b399c50c30700cd09632da5f9f097f2c4626f8a1a2f66905a9'
      ]
    ]
  ])('derives managed environment configuration from %s', (publishableKey, apiUrl, pcr0s) => {
    expect(parsePublishableKey(publishableKey)).toEqual({
      projectId: 'prj_project',
      walletApiUrl: apiUrl,
      indexerGatewayUrl: `${apiUrl}/v1/IndexerGateway/`,
      solanaIndexerGatewayUrl: `${apiUrl}/v1/SolanaIndexerGateway/`,
      tronIndexerGatewayUrl: `${apiUrl}/v1/TronIndexerGateway/`,
      trustedPcr0s: pcr0s,
      endorsement: publishableKey.startsWith('pk_stg_')
        ? { ttps: [], threshold: 1, releaseSuffix: '+next' }
        : /^pk_(sdbx|live)_/.test(publishableKey)
          ? { ttps: [], threshold: 2, releaseSuffix: '' }
          : undefined
    });
  });

  it('uses the derived URLs for WaaS and indexer requests', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = input.toString();

      if (url.endsWith('/v1/WaasPublic/IsValidMessageSignature')) {
        return jsonResponse({ isValid: true });
      }

      if (url.endsWith('/v1/IndexerGateway/GetTokenBalancesDetails')) {
        return jsonResponse({
          page: { page: 0, pageSize: 40, more: false },
          nativeBalances: [],
          balances: []
        });
      }

      if (
        url.endsWith('/v1/SolanaIndexerGateway/GetTokenBalancesDetails') ||
        url.endsWith('/v1/TronIndexerGateway/GetTokenBalancesDetails')
      ) {
        return jsonResponse({ balances: [], errors: [] });
      }

      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const oms = new OMSWallet({
      publishableKey: 'pk_stg_live_project_key',
      storage: new MemoryStorageManager()
    });

    await expect(
      oms.wallet.isValidMessageSignature({
        network: Networks.polygon,
        walletAddress,
        message: 'hello',
        signature: '0xsignature'
      })
    ).resolves.toBe(true);
    await expect(
      oms.indexer.getBalances({
        networks: [Networks.polygon],
        walletAddress,
        includeMetadata: false
      })
    ).resolves.toMatchObject({
      status: 200,
      nativeBalances: [],
      balances: []
    });
    await expect(
      oms.indexer.getSolanaBalances({
        networks: [SolanaNetworks.mainnet],
        walletAddress: 'solana-wallet'
      })
    ).resolves.toEqual({ status: 200, balances: [], errors: [] });
    await expect(
      oms.indexer.getTronBalances({
        networks: [TronNetworks.mainnet],
        walletAddress: 'TW39NT9SCCv7aomYYXgh4wcUWag4XtVe2H'
      })
    ).resolves.toEqual({ status: 200, balances: [], errors: [] });

    expect(fetchMock.mock.calls[0][0].toString()).toBe(
      'https://api.stg.polygon-dev.technology/v1/WaasPublic/IsValidMessageSignature'
    );
    expect(fetchMock.mock.calls[1][0].toString()).toBe(
      'https://api.stg.polygon-dev.technology/v1/IndexerGateway/GetTokenBalancesDetails'
    );
    expect(fetchMock.mock.calls[2][0].toString()).toBe(
      'https://api.stg.polygon-dev.technology/v1/SolanaIndexerGateway/GetTokenBalancesDetails'
    );
    expect(fetchMock.mock.calls[3][0].toString()).toBe(
      'https://api.stg.polygon-dev.technology/v1/TronIndexerGateway/GetTokenBalancesDetails'
    );
  });

  const expected =
    'Invalid publishableKey: expected pk_sdbx_... or pk_live_... from the OMS Dashboard.';
  it.each([
    ['an unsupported prefix', 'pk_test_sdbx_project_key', expected],
    ['a missing value', undefined, expected],
    ['a blank value', '  ', expected],
    ['surrounding whitespace', ' pk_sdbx_project_key\n', expected],
    ['inner whitespace', 'pk_sdbx_project_k ey', expected],
    [
      'a secret key',
      'sk_live_abc123',
      'Invalid publishableKey: got a secret key. Secret keys belong on a server only.'
    ]
  ])('rejects %s as a publishableKey without repeating it', (_title, publishableKey, message) => {
    expect(
      () =>
        new OMSWallet({
          publishableKey: publishableKey as string,
          storage: new MemoryStorageManager()
        })
    ).toThrow(expect.objectContaining({ code: 'OMS_VALIDATION_ERROR', message }));
  });
});
