import { afterEach, describe, expect, it, vi } from 'vitest';

import { IndexerClientImpl } from '../src/clients/indexerClient';
import { Networks, SolanaNetworks, TronNetworks } from '../src/networks';
import { testEnvironment } from './fixtures/helpers.js';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const evmWallet = '0x9999999999999999999999999999999999999999';
const tronWallet = 'TW39NT9SCCv7aomYYXgh4wcUWag4XtVe2H';
const usdc = '0x3c499c542cef5e3811e1192ce70d8cc03d5c3359';

function indexerReplying(body: unknown, status = 200) {
  const fetchMock = vi.fn(
    async (_input: RequestInfo | URL, _init?: RequestInit) =>
      new Response(JSON.stringify(body), { status })
  );
  vi.stubGlobal('fetch', fetchMock);
  const indexer = new IndexerClientImpl({
    publishableKey: 'publishable-key',
    environment: testEnvironment()
  });
  return {
    indexer,
    url: () => String(fetchMock.mock.calls[0]?.[0]),
    headers: () => fetchMock.mock.calls[0]![1]!.headers,
    body: () => JSON.parse(fetchMock.mock.calls[0]![1]!.body as string)
  };
}

const solanaNative = {
  network: 'solana:mainnet',
  accountAddress: 'solana-wallet',
  assetType: 'native',
  name: 'Solana',
  symbol: 'SOL',
  decimals: 9,
  balance: '4679287',
  formattedBalance: '0.004679287',
  verificationStatus: 'unknown',
  verificationSource: 'none'
};

describe('IndexerClient EVM', () => {
  it('flattens grouped chain results, normalizes metadata and sends the query as given', async () => {
    const { indexer, url, headers, body } = indexerReplying({
      page: { page: 1, pageSize: 25, more: false },
      nativeBalances: [
        {
          chainId: 137,
          results: [
            {
              accountAddress: evmWallet,
              chainId: 137,
              name: 'POL',
              symbol: 'POL',
              balance: '1000000000000000000',
              balanceUSD: '0.20',
              priceUSD: '0.20'
            }
          ]
        }
      ],
      balances: [
        {
          chainId: 137,
          results: [
            {
              contractType: 'ERC20',
              contractAddress: usdc,
              accountAddress: evmWallet,
              tokenID: '0',
              balance: '141799',
              balanceUSD: '0.141799',
              priceUSD: '1',
              blockHash: '0xblock',
              blockNumber: 123,
              chainId: 137,
              contractInfo: {
                chainId: 137,
                address: usdc,
                source: 'TOKEN_DIRECTORY_SEQUENCE_GITHUB',
                name: 'USDC',
                type: 'ERC20',
                symbol: 'USDC',
                decimals: 6,
                deployed: true,
                bytecodeHash: '0xbytecode',
                extensions: {},
                updatedAt: '2026-01-01T00:00:00Z',
                queuedAt: null,
                status: 'AVAILABLE'
              },
              tokenMetadata: {
                tokenId: '0',
                source: 'metadata',
                name: 'USD Coin',
                attributes: [],
                image_data: 'raw-image-data',
                external_url: 'https://example.com/usdc',
                status: 'AVAILABLE',
                queuedAt: null
              }
            }
          ]
        }
      ]
    });
    const page = {
      page: 1,
      column: 'blockNumber',
      after: 'cursor',
      sort: [{ column: 'blockNumber', order: 'DESC' as const }],
      pageSize: 25
    };

    const result = await indexer.getBalances({
      networks: [Networks.polygon],
      walletAddress: evmWallet,
      includeMetadata: true,
      contractAddresses: [usdc],
      page
    });

    expect(result).toMatchObject({
      status: 200,
      page: { page: 1, pageSize: 25, more: false },
      nativeBalances: [{ contractType: 'NATIVE', symbol: 'POL', balance: '1000000000000000000' }],
      balances: [
        {
          tokenId: '0',
          balance: '141799',
          balanceUSD: '0.141799',
          contractInfo: { symbol: 'USDC', decimals: 6 },
          tokenMetadata: { imageData: 'raw-image-data', externalUrl: 'https://example.com/usdc' }
        }
      ]
    });
    expect(result.balances[0].contractInfo?.queuedAt).toBeUndefined();
    expect(result.balances[0].tokenMetadata?.queuedAt).toBeUndefined();
    expect(url()).toBe('https://indexer.example/GetTokenBalancesDetails');
    expect(headers()).toMatchObject({
      'Api-Key': 'publishable-key',
      Webrpc: 'webrpc@v0.31.2;gen-typescript@v0.23.1;sequence-indexer@v0.4.0'
    });
    expect(body()).toEqual({
      chainIds: [137],
      filter: {
        accountAddresses: [evmWallet],
        contractWhitelist: [usdc],
        omitNativeBalances: false
      },
      omitMetadata: false,
      page
    });
  });

  it('lists the networks that failed to answer and keeps the results of the others', async () => {
    const native = {
      accountAddress: evmWallet,
      name: 'POL',
      symbol: 'POL',
      balance: '1',
      chainId: 137
    };
    const failed = { chainId: 1, errorReason: 'node unavailable' };
    const { indexer } = indexerReplying({
      nativeBalances: [
        { chainId: 137, results: [native] },
        { chainId: 1, errorReason: '', results: [{ chainId: 1, errorReason: 'node unavailable' }] },
        { chainId: 10, results: [{ errorReason: 'timeout' }] }
      ],
      balances: [failed],
      transactions: [failed, failed]
    });

    const balances = await indexer.getBalances({ walletAddress: evmWallet });
    expect(balances.nativeBalances).toMatchObject([{ chainId: 137, balance: '1' }]);
    expect(balances.errors).toEqual([
      { chainId: 1, reason: 'node unavailable' },
      { chainId: 10, reason: 'timeout' }
    ]);
    await expect(
      indexer.getTransactionHistory({ walletAddress: evmWallet })
    ).resolves.toMatchObject({
      transactions: [],
      errors: [{ chainId: 1, reason: 'node unavailable' }]
    });
  });

  it('queries mainnets when networks are omitted', async () => {
    const { indexer, body } = indexerReplying({
      page: { page: 0, pageSize: 40, more: false },
      nativeBalances: [],
      balances: []
    });

    await indexer.getBalances({ walletAddress: evmWallet });

    expect(body()).toEqual({
      networkType: 'MAINNETS',
      filter: { accountAddresses: [evmWallet], omitNativeBalances: false },
      omitMetadata: false,
      page: { page: 0, pageSize: 40 }
    });
  });

  it('requests transaction history and keeps a missing meta transaction ID undefined', async () => {
    const transfer = {
      transferType: 'RECEIVE',
      contractAddress: '0x0000000000000000000000000000000000000000',
      contractType: 'NATIVE',
      from: '0x1111111111111111111111111111111111111111',
      to: evmWallet,
      tokenIds: ['0'],
      amounts: ['1'],
      logIndex: 0
    };
    const txn = {
      blockNumber: 123,
      blockHash: '0xdef',
      chainId: 1,
      timestamp: '2026-06-17T00:00:00Z'
    };
    const { indexer, url, body } = indexerReplying({
      page: { page: 0, pageSize: 1, more: true },
      transactions: [
        {
          chainId: 1,
          results: [
            { ...txn, txnHash: '0xabc', metaTxnID: 'meta-1', transfers: [transfer] },
            { ...txn, txnHash: '0xdef', metaTxnID: null, transfers: [] }
          ]
        }
      ]
    });

    const result = await indexer.getTransactionHistory({
      networks: [Networks.mainnet],
      walletAddress: evmWallet,
      includeMetadata: true,
      page: { pageSize: 1 }
    });

    expect(result).toMatchObject({
      status: 200,
      page: { page: 0, pageSize: 1, more: true },
      transactions: [
        { txnHash: '0xabc', metaTxnId: 'meta-1', transfers: [{ tokenIds: ['0'], amounts: ['1'] }] },
        { txnHash: '0xdef', transfers: [] }
      ]
    });
    expect(result.transactions[1].metaTxnId).toBeUndefined();
    expect(url()).toBe('https://indexer.example/GetTransactionHistory');
    expect(body()).toEqual({
      chainIds: [1],
      filter: { accountAddresses: [evmWallet] },
      includeMetadata: true,
      page: { pageSize: 1, page: 0 }
    });
  });

  it.each([
    {
      operation: 'indexer.getTransactionHistory',
      call: (indexer: IndexerClientImpl) =>
        indexer.getTransactionHistory({ walletAddress: evmWallet }),
      body: {
        transactions: [
          {
            chainId: 137,
            results: [
              { txnHash: '0xt', blockNumber: 1, blockHash: '0xb', chainId: 137, timestamp: 't' }
            ]
          }
        ]
      }
    },
    {
      operation: 'indexer.getBalances',
      call: (indexer: IndexerClientImpl) => indexer.getBalances({ walletAddress: evmWallet }),
      body: {
        nativeBalances: [],
        balances: [
          {
            chainId: 137,
            results: [
              {
                contractType: 'ERC20',
                contractAddress: '0xtoken',
                accountAddress: '0xw',
                tokenID: '0',
                balance: '1',
                blockNumber: 1,
                chainId: 137
              }
            ]
          }
        ]
      }
    },
    {
      operation: 'indexer.getSolanaBalances',
      call: (indexer: IndexerClientImpl) => indexer.getSolanaBalances({ walletAddress: 'w' }),
      body: { balances: [{ ...solanaNative, network: 'solana:testnet' }], errors: [] }
    },
    {
      operation: 'indexer.getTronBalances',
      call: (indexer: IndexerClientImpl) => indexer.getTronBalances({ walletAddress: tronWallet }),
      body: {
        balances: [{ ...solanaNative, network: 'tron:shasta', decimals: 6 }],
        errors: []
      }
    }
  ])('rejects a malformed or unsupported-network $operation response', async (testCase) => {
    const { indexer } = indexerReplying(testCase.body);

    await expect(testCase.call(indexer)).rejects.toMatchObject({
      code: 'OMS_INVALID_RESPONSE',
      operation: testCase.operation,
      status: 200
    });
  });

  it('preserves WebRPC gateway error causes', async () => {
    const cause = 'InvalidCredentials 1003: omsx-api: invalid credentials, requestId: req_123';
    const { indexer } = indexerReplying(
      { error: 'WebrpcEndpoint', code: 0, msg: 'endpoint error', cause, status: 400 },
      400
    );

    await expect(indexer.getBalances({ walletAddress: evmWallet })).rejects.toMatchObject({
      code: 'OMS_HTTP_ERROR',
      message: cause,
      operation: 'indexer.getBalances',
      status: 400,
      upstreamError: { name: 'WebrpcEndpoint', code: '0', message: cause, service: 'indexer' }
    });
  });
});

describe('IndexerClient Solana', () => {
  it('normalizes metadata, reports partial network errors and sends the query as given', async () => {
    const { indexer, url, headers, body } = indexerReplying({
      balances: [
        {
          ...solanaNative,
          tokenProgram: null,
          mintAddress: null,
          imageUrl: null,
          metadataUri: null
        },
        {
          ...solanaNative,
          assetType: 'fungible-token',
          tokenProgram: 'spl-token',
          mintAddress: 'usdc-mint',
          symbol: 'USDC',
          imageUrl: 'https://example.com/usdc.png',
          metadataUri: '',
          verificationStatus: 'verified',
          priceUSD: '0.9999'
        }
      ],
      errors: [{ network: 'solana:devnet', reason: 'RPC unavailable' }]
    });

    const result = await indexer.getSolanaBalances({
      walletAddress: 'solana-wallet',
      networks: [SolanaNetworks.mainnet, SolanaNetworks.devnet],
      includeMetadata: false,
      omitNativeBalances: false,
      mintAddresses: ['usdc-mint'],
      excludedMintAddresses: ['spam-mint']
    });

    expect(result.errors).toEqual([{ network: SolanaNetworks.devnet, reason: 'RPC unavailable' }]);
    expect(result.balances[0]).toEqual({ ...solanaNative, network: SolanaNetworks.mainnet });
    expect(result.balances[1]).toMatchObject({
      tokenProgram: 'spl-token',
      mintAddress: 'usdc-mint',
      imageUrl: 'https://example.com/usdc.png',
      verificationStatus: 'verified',
      priceUSD: '0.9999'
    });
    expect(result.balances[1]).not.toHaveProperty('metadataUri', '');
    expect(url()).toBe('https://solana-indexer.example/GetTokenBalancesDetails');
    expect(headers()).toMatchObject({
      'Api-Key': 'publishable-key',
      Webrpc: 'webrpc@v0.31.2;gen-typescript@v0.23.1;solana-indexer-gateway@v1'
    });
    expect(body()).toEqual({
      networks: [SolanaNetworks.mainnet, SolanaNetworks.devnet],
      filter: {
        accountAddresses: ['solana-wallet'],
        omitNativeBalances: false,
        contractWhitelist: ['usdc-mint'],
        contractBlacklist: ['spam-mint']
      },
      omitMetadata: true
    });
  });

  it('queries the SDK-supported networks when networks are omitted', async () => {
    const { indexer, body } = indexerReplying({ balances: [], errors: [] });

    await indexer.getSolanaBalances({ walletAddress: 'solana-wallet' });

    expect(body()).toEqual({
      networks: [SolanaNetworks.mainnet, SolanaNetworks.devnet],
      filter: { accountAddresses: ['solana-wallet'] },
      omitMetadata: false
    });
  });
});

describe('IndexerClient Tron', () => {
  it('normalizes null metadata, reports partial network errors and sends the query as given', async () => {
    const trc20 = 'TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf';
    const tron = {
      network: 'tron:nile',
      accountAddress: tronWallet,
      decimals: 6,
      imageUrl: null,
      metadataUri: null,
      verificationStatus: 'unknown',
      verificationSource: 'none',
      priceUSD: null,
      balanceUSD: null
    };
    const { indexer, url, headers, body } = indexerReplying({
      balances: [
        {
          ...tron,
          assetType: 'fungible-token',
          contractAddress: trc20,
          tokenStandard: 'trc20',
          name: 'Tether USD',
          symbol: 'USDT',
          balance: '999000000',
          formattedBalance: '999'
        },
        {
          ...tron,
          assetType: 'native',
          contractAddress: null,
          tokenStandard: null,
          name: 'Tron',
          symbol: 'TRX',
          balance: '983121000',
          formattedBalance: '983.121',
          imageUrl: '',
          priceUSD: '0.27',
          balanceUSD: '265.44'
        }
      ],
      errors: [{ network: 'tron:mainnet', reason: 'RPC unavailable' }],
      coverages: [{ network: 'tron:nile', tokenSymbols: ['USDT'], nativeIncluded: true }]
    });

    const result = await indexer.getTronBalances({
      walletAddress: tronWallet,
      networks: [TronNetworks.nile],
      omitNativeBalances: false,
      contractAddresses: [trc20],
      excludedContractAddresses: ['TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t'],
      includeMetadata: false
    });

    expect(result.errors).toEqual([{ network: 'tron:mainnet', reason: 'RPC unavailable' }]);
    expect(result.balances[0]).toMatchObject({
      assetType: 'fungible-token',
      tokenStandard: 'trc20',
      contractAddress: trc20,
      imageUrl: undefined,
      metadataUri: undefined,
      priceUSD: undefined,
      balanceUSD: undefined
    });
    expect(result.balances[1]).toMatchObject({
      assetType: 'native',
      imageUrl: undefined,
      priceUSD: '0.27',
      balanceUSD: '265.44'
    });
    expect(result.balances[1]).not.toHaveProperty('contractAddress');
    expect(url()).toBe('https://tron-indexer.example/GetTokenBalancesDetails');
    expect(headers()).toMatchObject({
      'Api-Key': 'publishable-key',
      Webrpc: 'webrpc@v0.31.2;gen-typescript@v0.23.1;tron-indexer-gateway@v1'
    });
    expect(body()).toEqual({
      networks: ['tron:nile'],
      filter: {
        accountAddresses: [tronWallet],
        omitNativeBalances: false,
        contractWhitelist: [trc20],
        contractBlacklist: ['TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t']
      },
      omitMetadata: true
    });
  });

  it('queries the SDK-supported networks when networks are omitted', async () => {
    const { indexer, body } = indexerReplying({ balances: [], errors: [] });

    await indexer.getTronBalances({ walletAddress: tronWallet });

    expect(body()).toEqual({
      networks: [TronNetworks.mainnet, TronNetworks.nile],
      filter: { accountAddresses: [tronWallet] },
      omitMetadata: false
    });
  });

  it('surfaces gateway request errors with upstream details', async () => {
    const { indexer } = indexerReplying(
      { code: -4, message: 'invalid Tron address: 0x1234', name: 'WebrpcBadRequest', status: 400 },
      400
    );

    await expect(indexer.getTronBalances({ walletAddress: '0x1234' })).rejects.toMatchObject({
      code: 'OMS_HTTP_ERROR',
      operation: 'indexer.getTronBalances',
      status: 400,
      retryable: false,
      upstreamError: { service: 'indexer', status: 400, message: 'invalid Tron address: 0x1234' }
    });
  });
});

describe('IndexerClient deadline', () => {
  it('fails a request the indexer does not answer within 30 seconds', async () => {
    vi.useFakeTimers();
    // Like fetch, it ends only when its signal aborts.
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_input: RequestInfo | URL, init?: RequestInit) =>
          new Promise<Response>((_, reject) =>
            init?.signal?.addEventListener('abort', () => reject(init.signal!.reason))
          )
      )
    );
    const indexer = new IndexerClientImpl({
      publishableKey: 'publishable-key',
      environment: testEnvironment()
    });
    const settled = vi.fn();

    void indexer.getBalances({ walletAddress: evmWallet }).then(settled, settled);
    await vi.advanceTimersByTimeAsync(30_000);

    expect(settled).toHaveBeenCalledOnce();
    expect(settled.mock.calls[0]![0]).toMatchObject({
      code: 'OMS_REQUEST_FAILED',
      operation: 'indexer.getBalances',
      retryable: true,
      message: 'Indexer request timed out after 30000 ms',
      upstreamError: { service: 'indexer' }
    });
    vi.useRealTimers();
  });
});

describe('IndexerClient response fields', () => {
  const contractInfo = {
    chainId: 137,
    address: usdc,
    source: 'directory',
    name: 'USDC',
    type: 'ERC20',
    symbol: 'USDC',
    decimals: 6,
    logoURI: 'https://example.com/usdc.png',
    deployed: true,
    bytecodeHash: '0xbytecode',
    extensions: { verified: true },
    updatedAt: '2026-01-01T00:00:00Z',
    queuedAt: '2026-01-02T00:00:00Z',
    status: 'AVAILABLE'
  };
  const asset = {
    id: 1,
    collectionId: 2,
    tokenId: '3',
    url: 'https://example.com/a.png',
    metadataField: 'image',
    name: 'a',
    filesize: 4,
    mimeType: 'image/png',
    width: 5,
    height: 6,
    updatedAt: '2026-01-01T00:00:00Z'
  };
  const tokenMetadata = {
    chainId: 137,
    contractAddress: usdc,
    tokenId: '0',
    source: 'metadata',
    name: 'USD Coin',
    description: 'description',
    image: 'image',
    video: 'video',
    audio: 'audio',
    properties: { a: 1 },
    attributes: [{ trait: 'a' }],
    image_data: 'data',
    external_url: 'https://example.com',
    background_color: '000000',
    animation_url: 'animation',
    decimals: 6,
    updatedAt: '2026-01-01T00:00:00Z',
    assets: [asset],
    status: 'AVAILABLE',
    queuedAt: '2026-01-02T00:00:00Z',
    lastFetched: '2026-01-03T00:00:00Z'
  };
  const page = {
    page: 1,
    column: 'blockNumber',
    before: { block: 1 },
    after: 'cursor',
    sort: [{ column: 'blockNumber', order: 'DESC' }],
    pageSize: 25,
    more: false
  };
  const nativeRow = {
    accountAddress: evmWallet,
    name: 'POL',
    symbol: 'POL',
    balance: '1',
    balanceUSD: '2',
    priceUSD: '3',
    priceUpdatedAt: '2026-01-01T00:00:00Z',
    chainId: 137
  };
  const contractRow = {
    contractType: 'ERC20',
    contractAddress: usdc,
    accountAddress: evmWallet,
    tokenID: '0',
    balance: '1',
    balanceUSD: '2',
    priceUSD: '3',
    priceUpdatedAt: '2026-01-01T00:00:00Z',
    blockHash: '0xb',
    blockNumber: 1,
    chainId: 137,
    uniqueCollectibles: '1',
    isSummary: false,
    contractInfo,
    tokenMetadata
  };
  const transfer = {
    transferType: 'RECEIVE',
    contractAddress: usdc,
    contractType: 'ERC20',
    from: evmWallet,
    to: evmWallet,
    tokenIds: ['0'],
    amounts: ['1'],
    logIndex: 0,
    amountsUSD: ['1'],
    pricesUSD: ['1'],
    contractInfo,
    tokenMetadata: { '0': tokenMetadata }
  };
  const transaction = {
    txnHash: '0xt',
    blockNumber: 1,
    blockHash: '0xb',
    chainId: 137,
    metaTxnID: 'meta',
    transfers: [transfer],
    timestamp: '2026-01-01T00:00:00Z'
  };
  const shared = {
    accountAddress: 'wallet',
    name: 'Token',
    symbol: 'TKN',
    decimals: 6,
    balance: '1',
    formattedBalance: '0.000001',
    imageUrl: 'https://example.com/t.png',
    metadataUri: 'https://example.com/t.json',
    verificationStatus: 'verified',
    priceUSD: '1',
    balanceUSD: '1'
  };
  const solanaToken = {
    ...shared,
    network: 'solana:mainnet',
    verificationSource: 'jupiter',
    assetType: 'fungible-token',
    tokenProgram: 'spl-token',
    mintAddress: 'mint'
  };
  const tronToken = {
    ...shared,
    network: 'tron:mainnet',
    verificationSource: 'directory',
    assetType: 'fungible-token',
    tokenStandard: 'trc20',
    contractAddress: tronWallet
  };

  const balancesBody = {
    page,
    nativeBalances: [{ chainId: 137, results: [nativeRow] }],
    balances: [{ chainId: 137, results: [contractRow] }]
  };
  const historyBody = { page, transactions: [{ chainId: 137, results: [transaction] }] };
  const solanaBody = {
    balances: [solanaToken],
    errors: [{ network: 'solana:devnet', reason: 'down' }]
  };
  const tronBody = { balances: [tronToken], errors: [{ network: 'tron:nile', reason: 'down' }] };

  const calls = {
    balances: (indexer: IndexerClientImpl) => indexer.getBalances({ walletAddress: evmWallet }),
    history: (indexer: IndexerClientImpl) =>
      indexer.getTransactionHistory({ walletAddress: evmWallet }),
    solana: (indexer: IndexerClientImpl) => indexer.getSolanaBalances({ walletAddress: 'w' }),
    tron: (indexer: IndexerClientImpl) => indexer.getTronBalances({ walletAddress: tronWallet })
  };

  it('returns every field under its public name', async () => {
    const decodedMetadata = {
      ...tokenMetadata,
      image_data: undefined,
      external_url: undefined,
      background_color: undefined,
      animation_url: undefined,
      imageData: 'data',
      externalUrl: 'https://example.com',
      backgroundColor: '000000',
      animationUrl: 'animation'
    };
    const balances = await calls.balances(indexerReplying(balancesBody).indexer);
    expect(balances).toEqual({
      status: 200,
      page,
      nativeBalances: [{ ...nativeRow, contractType: 'NATIVE' }],
      balances: [
        { ...contractRow, tokenID: undefined, tokenId: '0', tokenMetadata: decodedMetadata }
      ],
      errors: []
    });

    const history = await calls.history(indexerReplying(historyBody).indexer);
    expect(history.transactions).toEqual([
      {
        ...transaction,
        metaTxnID: undefined,
        metaTxnId: 'meta',
        transfers: [{ ...transfer, tokenMetadata: { '0': decodedMetadata } }]
      }
    ]);

    await expect(calls.solana(indexerReplying(solanaBody).indexer)).resolves.toEqual({
      status: 200,
      ...solanaBody
    });
    await expect(calls.tron(indexerReplying(tronBody).indexer)).resolves.toEqual({
      status: 200,
      ...tronBody
    });
  });

  type Path = ReadonlyArray<string | number>;
  interface Row {
    of: string;
    call: keyof typeof calls;
    body: unknown;
    at: Path;
    required: string;
    optional?: string;
  }
  const rows: Row[] = [
    {
      of: 'page',
      call: 'balances',
      body: balancesBody,
      at: ['page'],
      required: 'page pageSize more',
      optional: 'column sort'
    },
    {
      of: 'sort entry',
      call: 'balances',
      body: balancesBody,
      at: ['page', 'sort', 0],
      required: 'column order'
    },
    {
      of: 'native balance',
      call: 'balances',
      body: balancesBody,
      at: ['nativeBalances', 0, 'results', 0],
      required: 'accountAddress name symbol balance chainId',
      optional: 'balanceUSD priceUSD priceUpdatedAt'
    },
    {
      of: 'token balance',
      call: 'balances',
      body: balancesBody,
      at: ['balances', 0, 'results', 0],
      required:
        'contractType contractAddress accountAddress tokenID balance blockHash blockNumber chainId',
      optional:
        'balanceUSD priceUSD priceUpdatedAt uniqueCollectibles isSummary contractInfo tokenMetadata'
    },
    {
      of: 'contract info',
      call: 'balances',
      body: balancesBody,
      at: ['balances', 0, 'results', 0, 'contractInfo'],
      required:
        'chainId address source name type symbol deployed bytecodeHash extensions updatedAt status',
      optional: 'decimals logoURI queuedAt'
    },
    {
      of: 'token metadata',
      call: 'balances',
      body: balancesBody,
      at: ['balances', 0, 'results', 0, 'tokenMetadata'],
      required: 'tokenId source name attributes status',
      optional:
        'chainId contractAddress description image video audio properties image_data external_url background_color animation_url decimals updatedAt assets queuedAt lastFetched'
    },
    {
      of: 'metadata asset',
      call: 'balances',
      body: balancesBody,
      at: ['balances', 0, 'results', 0, 'tokenMetadata', 'assets', 0],
      required: '',
      optional:
        'id collectionId tokenId url metadataField name filesize mimeType width height updatedAt'
    },
    {
      of: 'transaction',
      call: 'history',
      body: historyBody,
      at: ['transactions', 0, 'results', 0],
      required: 'txnHash blockNumber blockHash chainId transfers timestamp',
      optional: 'metaTxnID'
    },
    {
      of: 'transfer',
      call: 'history',
      body: historyBody,
      at: ['transactions', 0, 'results', 0, 'transfers', 0],
      required: 'transferType contractAddress contractType from to amounts logIndex',
      optional: 'tokenIds amountsUSD pricesUSD contractInfo tokenMetadata'
    },
    {
      of: 'Solana balance',
      call: 'solana',
      body: solanaBody,
      at: ['balances', 0],
      required:
        'network accountAddress name symbol decimals balance formattedBalance verificationStatus verificationSource assetType tokenProgram mintAddress',
      optional: 'imageUrl metadataUri priceUSD balanceUSD'
    },
    {
      of: 'Solana network error',
      call: 'solana',
      body: solanaBody,
      at: ['errors', 0],
      required: 'network reason'
    },
    {
      of: 'Tron balance',
      call: 'tron',
      body: tronBody,
      at: ['balances', 0],
      required:
        'network accountAddress name symbol decimals balance formattedBalance verificationStatus verificationSource assetType tokenStandard contractAddress',
      optional: 'imageUrl metadataUri priceUSD balanceUSD'
    }
  ];

  const names = (list = '') => list.split(' ').filter(Boolean);

  /** `body` with `key` of the object at `at` replaced, or removed when `value` is undefined. */
  function changed(body: unknown, at: Path, key: string, value: unknown): unknown {
    const copy = JSON.parse(JSON.stringify(body));
    const target = at.reduce<any>((node, step) => node[step], copy);
    target[key] = value;
    return copy;
  }

  it.each(rows)('checks the fields of a $of', async (row) => {
    const call = (key: string, value: unknown) =>
      calls[row.call](indexerReplying(changed(row.body, row.at, key, value)).indexer);
    const valid = row.at.reduce<any>((node, step) => node[step], row.body);
    const mistyped = (key: string) => (typeof valid[key] === 'boolean' ? 'true' : true);
    const invalid = { code: 'OMS_INVALID_RESPONSE' };

    for (const key of names(row.required)) {
      await expect(call(key, undefined), `missing ${key}`).rejects.toMatchObject(invalid);
      await expect(call(key, mistyped(key)), `mistyped ${key}`).rejects.toMatchObject(invalid);
    }
    for (const key of names(row.optional)) {
      await expect(call(key, undefined), `absent ${key}`).resolves.toBeDefined();
      await expect(call(key, null), `null ${key}`).resolves.toBeDefined();
      await expect(call(key, mistyped(key)), `mistyped ${key}`).rejects.toMatchObject(invalid);
    }
  });
});
