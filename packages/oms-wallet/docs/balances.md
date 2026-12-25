# Balances and networks

## Token balances

```typescript
const activeWallet = omsWallet.wallet.activeWallet
if (activeWallet?.type !== WalletType.Ethereum) throw new Error('No active Ethereum wallet')

const result = await omsWallet.indexer.getBalances({
  networks: [Networks.polygon, Networks.base, Networks.arbitrum],
  walletAddress: activeWallet.address,
  includeMetadata: true,
})

for (const b of result.nativeBalances) {
  console.log(b.symbol, b.balance)
}

for (const b of result.balances) {
  console.log(b.contractInfo?.symbol, b.balance, b.contractInfo?.decimals)
}

for (const error of result.errors) {
  console.warn(error.chainId, error.reason)
}
```

`errors` lists the networks that failed to answer: their balances are missing from the result, not
zero. `getTransactionHistory` reports them the same way, and their transactions are missing.

Pass `contractAddresses` to filter balances to specific token contracts. Omit `networks` to query mainnets by default, or pass `networkType: 'TESTNETS'` / `'ALL'`. With `includeMetadata: true`, ERC-20 decimals are available as `contractInfo.decimals`. The response is paginated; pass `page` when requesting later pages.

## Transaction history

```typescript
const activeWallet = omsWallet.wallet.activeWallet
if (activeWallet?.type !== WalletType.Ethereum) throw new Error('No active Ethereum wallet')

const history = await omsWallet.indexer.getTransactionHistory({
  walletAddress: activeWallet.address,
  networks: [Networks.polygon, Networks.base, Networks.arbitrum],
  includeMetadata: true,
})

for (const transaction of history.transactions) {
  console.log(transaction.txnHash, transaction.timestamp)
}
```

## Solana balances

Use `getSolanaBalances` for native SOL and fungible SPL-token balances. Omit `networks` to query both
Solana Mainnet and Devnet, or pass either supported network explicitly. Results contain
precision-safe raw and formatted balance strings. Individual network failures are reported in
`errors` without discarding balances returned by the other requested network.

```typescript
import { SolanaNetworks } from '@polygonlabs/oms-wallet'

const result = await omsWallet.indexer.getSolanaBalances({
  walletAddress: 'vn3YnndV3gGu7DrHSQAPfywmba7QPq18SvA7PSiytAV',
  networks: [SolanaNetworks.mainnet, SolanaNetworks.devnet],
  includeMetadata: true,
})

for (const balance of result.balances) {
  console.log(balance.network, balance.symbol, balance.formattedBalance)
}

for (const error of result.errors) {
  console.warn(error.network, error.reason)
}
```

## Tron balances

Use `getTronBalances` for TRX and TRC-20 balances. Omit `networks` to query both Tron Mainnet and
Nile, or pass either network explicitly. Results have the same structure as `getSolanaBalances`
(`status`, `balances`, and per-network `errors`) with precision-safe raw and formatted balance
strings. Token entries differ: TRC-20 entries have `tokenStandard: 'trc20'` and `contractAddress`,
where Solana SPL entries have `tokenProgram` and `mintAddress`. Pass `contractAddresses` or `excludedContractAddresses` to filter tokens.
Individual network failures are reported in `errors` without discarding balances returned by the
other requested network.

```typescript
import { TronNetworks } from '@polygonlabs/oms-wallet'

const balances = await omsWallet.indexer.getTronBalances({
  walletAddress: 'TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf',
  networks: [TronNetworks.nile],
})

for (const balance of balances.balances) {
  console.log(balance.network, balance.symbol, balance.formattedBalance)
}
```

## Networks

The SDK exports `Networks`, `findNetworkById(chainId)`, and `findNetworkByName(name)` for the networks currently configured by OMS. Each network has `id`, `name`, `nativeTokenSymbol`, `explorerUrl`, and `displayName`. `name` is the registry/routing slug, while `displayName` is the user-facing label. `Network` is a closed SDK type: use a `Networks` value or a successful lookup result.

The `network` parameter on all transaction and signing methods accepts a `Network` from the SDK registry:

```typescript
import { Networks, findNetworkById } from '@polygonlabs/oms-wallet'

await omsWallet.wallet.signMessage({ network: Networks.amoy, message: 'some message to sign' })

console.log(Object.values(Networks))
console.log(findNetworkById(80002)) // Networks.amoy
```

| Key | id | name | display name | native token | explorerUrl |
|---|---:|---|---|---|---|
| `Networks.mainnet` | 1 | `mainnet` | Ethereum | ETH | `https://etherscan.io` |
| `Networks.sepolia` | 11155111 | `sepolia` | Sepolia | ETH | `https://sepolia.etherscan.io` |
| `Networks.polygon` | 137 | `polygon` | Polygon | POL | `https://polygonscan.com` |
| `Networks.amoy` | 80002 | `amoy` | Polygon Amoy | POL | `https://amoy.polygonscan.com` |
| `Networks.arbitrum` | 42161 | `arbitrum` | Arbitrum | ETH | `https://arbiscan.io` |
| `Networks.arbitrumSepolia` | 421614 | `arbitrum-sepolia` | Arbitrum Sepolia | ETH | `https://sepolia.arbiscan.io` |
| `Networks.optimism` | 10 | `optimism` | Optimism | ETH | `https://optimistic.etherscan.io` |
| `Networks.optimismSepolia` | 11155420 | `optimism-sepolia` | Optimism Sepolia | ETH | `https://sepolia-optimism.etherscan.io` |
| `Networks.base` | 8453 | `base` | Base | ETH | `https://basescan.org` |
| `Networks.baseSepolia` | 84532 | `base-sepolia` | Base Sepolia | ETH | `https://sepolia.basescan.org` |
| `Networks.bsc` | 56 | `bsc` | BSC | BNB | `https://bscscan.com` |
| `Networks.bscTestnet` | 97 | `bsc-testnet` | BSC Testnet | BNB | `https://testnet.bscscan.com` |
| `Networks.arbitrumNova` | 42170 | `arbitrum-nova` | Arbitrum Nova | ETH | `https://nova.arbiscan.io` |
| `Networks.avalanche` | 43114 | `avalanche` | Avalanche | AVAX | `https://subnets.avax.network/c-chain` |
| `Networks.avalancheTestnet` | 43113 | `avalanche-testnet` | Avalanche Testnet | AVAX | `https://subnets-test.avax.network/c-chain` |
| `Networks.katana` | 747474 | `katana` | Katana | ETH | `https://katanascan.com` |

Solana and Tron networks are string identifiers rather than `Network` values: `SolanaNetworks.mainnet`
(`'solana:mainnet'`), `SolanaNetworks.devnet` (`'solana:devnet'`), `TronNetworks.mainnet`
(`'tron:mainnet'`), and `TronNetworks.nile` (`'tron:nile'`).
