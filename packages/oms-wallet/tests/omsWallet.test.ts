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
        '3d21c70519a0ea3d5e6af43c5323234d90755d1ca08431064bd9687ddde4a4788a0a4736701513eee6008f1ec17e0d23',
        '67fe2a7e9254ad246dc504510279b7bfdc15b1e20ad0fc2ae0634059e60cf03db6d09415fb40a6cab5404ddecdf1b521'
      ]
    ],
    [
      'pk_stg_live_project_key',
      'https://api.stg.polygon-dev.technology',
      [
        '3d21c70519a0ea3d5e6af43c5323234d90755d1ca08431064bd9687ddde4a4788a0a4736701513eee6008f1ec17e0d23',
        '67fe2a7e9254ad246dc504510279b7bfdc15b1e20ad0fc2ae0634059e60cf03db6d09415fb40a6cab5404ddecdf1b521'
      ]
    ],
    [
      'pk_sdbx_project_key',
      'https://sandbox-api.polygon.technology',
      [
        '66d0d20073ec8549b6eb1cd3cd53311495225ec79d68f168ab734b24a69a8ed0f890f85ff31d5f0a79486a4e3a303b3c',
        '3b5bd9130a7f27fa7ad17aecfe9d622cfc4e853c2488adaabb6ee9f31bcab218d25337d7d269b00967465bd5cae97f9e'
      ]
    ],
    [
      'pk_live_project_key',
      'https://api.polygon.technology',
      [
        '66d0d20073ec8549b6eb1cd3cd53311495225ec79d68f168ab734b24a69a8ed0f890f85ff31d5f0a79486a4e3a303b3c',
        '3b5bd9130a7f27fa7ad17aecfe9d622cfc4e853c2488adaabb6ee9f31bcab218d25337d7d269b00967465bd5cae97f9e'
      ]
    ]
  ])('derives managed environment configuration from %s', (publishableKey, apiUrl, pcr0s) => {
    expect(parsePublishableKey(publishableKey)).toEqual({
      projectId: 'prj_project',
      walletApiUrl: apiUrl,
      indexerGatewayUrl: `${apiUrl}/v1/IndexerGateway/`,
      solanaIndexerGatewayUrl: `${apiUrl}/v1/SolanaIndexerGateway/`,
      tronIndexerGatewayUrl: `${apiUrl}/v1/TronIndexerGateway/`,
      walletImportTrustedPcr0s: pcr0s,
      walletImportEndorsement: publishableKey.startsWith('pk_stg_')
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

  it('rejects unsupported publishable key prefixes', () => {
    expect(
      () =>
        new OMSWallet({
          publishableKey: 'pk_test_sdbx_project_key',
          storage: new MemoryStorageManager()
        })
    ).toThrow('Invalid publishableKey.');
  });
});
