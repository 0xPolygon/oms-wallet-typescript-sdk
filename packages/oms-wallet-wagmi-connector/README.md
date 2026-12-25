# @polygonlabs/oms-wallet-wagmi-connector

A [wagmi](https://wagmi.sh) connector for an Ethereum wallet signed in with
[`@polygonlabs/oms-wallet`](https://github.com/0xPolygon/oms-wallet-typescript-sdk/tree/master/packages/oms-wallet#readme).

## Install

```bash
pnpm add @polygonlabs/oms-wallet-wagmi-connector @polygonlabs/oms-wallet @wagmi/core viem
# or: npm install ...
# or: yarn add ...
```

| Peer dependency | Range |
|---|---|
| `@polygonlabs/oms-wallet` | A matching release (the two are released together) |
| `@wagmi/core` | `>=3.6.5 <4` |
| `viem` | `>=2.55.0 <3` |

ES modules only. Browser apps need a modern browser; Node.js 22 or later applies only where it runs
under Node, such as server-side rendering, tests or build tools. 0.x releases: a minor version may
break. Web apps must add their origin to the publishable key's **allowed origins** in the OMS
Dashboard.

## Quickstart

The connector renders no sign-in UI: sign in with the SDK first, then call wagmi `connect`. Turn on
**Email** sign-in in the OMS Dashboard.

```ts
import { connect, createConfig, http } from '@wagmi/core'
import { polygonAmoy } from 'viem/chains'
import { FeeOptionSelector, OMSWallet, WalletType } from '@polygonlabs/oms-wallet'
import { omsWalletConnector } from '@polygonlabs/oms-wallet-wagmi-connector'

const omsWallet = new OMSWallet({ publishableKey: 'your-publishable-key' })

const omsConnector = omsWalletConnector({
  omsWallet,
  initialChainId: polygonAmoy.id,
  transactionOptions: { selectFeeOption: FeeOptionSelector.firstAvailable },
})

export const wagmiConfig = createConfig({
  chains: [polygonAmoy],
  transports: { [polygonAmoy.id]: http() },
  connectors: [omsConnector],
})

await omsWallet.wallet.startEmailAuth({ email: 'user@example.com' })
await omsWallet.wallet.completeEmailAuth({ code: window.prompt('Code from the email') ?? '' })

if (omsWallet.wallet.activeWallet?.type !== WalletType.Ethereum) {
  throw new Error('OMS auth completed without an active Ethereum wallet.')
}

await connect(wagmiConfig, { connector: omsConnector, chainId: polygonAmoy.id })
```

For redirect sign-in such as Google or Apple, complete the SDK redirect callback first, then connect.

## What you can do

| Task | How | Guide |
|---|---|---|
| Sign out | wagmi `disconnect()`, then `omsWallet.wallet.signOut()`; disconnecting alone keeps the SDK session | [Disconnect](https://github.com/0xPolygon/oms-wallet-typescript-sdk/blob/master/packages/oms-wallet-wagmi-connector/docs/connector.md#disconnect) |
| Choose chains | viem `Chain` objects that OMS Wallet supports; `networks` narrows the set | [Networks](https://github.com/0xPolygon/oms-wallet-typescript-sdk/blob/master/packages/oms-wallet-wagmi-connector/docs/connector.md#networks) |
| Choose who pays fees | `transactionOptions`, static or per request | [Fee options](https://github.com/0xPolygon/oms-wallet-typescript-sdk/blob/master/packages/oms-wallet-wagmi-connector/docs/connector.md#fee-options) |
| Send transactions | wagmi `sendTransaction`; contract deployment is not supported | [Transactions](https://github.com/0xPolygon/oms-wallet-typescript-sdk/blob/master/packages/oms-wallet-wagmi-connector/docs/connector.md#transactions) |
| Know which RPC methods work | Wallet methods only; read through wagmi public transports | [Provider scope](https://github.com/0xPolygon/oms-wallet-typescript-sdk/blob/master/packages/oms-wallet-wagmi-connector/docs/connector.md#provider-scope) |

## Errors

Provider failures are `OMSWalletProviderRpcError`s. A failed send has code `-32603` and the SDK's
`OMSWalletError` in `data` (for a send WaaS reports `failed` without a hash, that response). The [error contract](https://github.com/0xPolygon/oms-wallet-typescript-sdk/blob/master/packages/oms-wallet/docs/error-contracts.md) lists them. The
three to handle first:

- **Submitted or unknown outcome** (`OMS_TRANSACTION_EXECUTION_UNCONFIRMED` or
  `OMS_TRANSACTION_STATUS_LOOKUP_FAILED` in the error's `data.code`): do not send again; check
  `omsWallet.wallet.getTransactionStatus({ txnId })` with `data.txnId`.
- **No Ethereum wallet** (code `4100`): sign in, or select an Ethereum wallet. Solana and Tron
  wallets are not supported.
- **Wrong origin or key** (HTTP 401): check the publishable key and its allowed origins.

## Security

- The publishable key is public. Never put a secret key in a web app.
- `eth_signTypedData_v4` refuses typed data whose `domain.verifyingContract` is the connected
  account. A JSON string is parsed and the parsed object is signed; a number in it that is not a safe
  integer is refused, so send it as a string.
- Any code that can reach the connector can ask the wallet to sign and send while connected. There is
  no confirmation UI unless your app adds one in `selectFeeOption` or before calling wagmi.
- To report a vulnerability, see [SECURITY.md](https://github.com/0xPolygon/oms-wallet-typescript-sdk/blob/master/SECURITY.md).

## Links

[Connector behavior](https://github.com/0xPolygon/oms-wallet-typescript-sdk/blob/master/packages/oms-wallet-wagmi-connector/docs/connector.md) · [Wagmi example](https://github.com/0xPolygon/oms-wallet-typescript-sdk/tree/master/examples/wagmi) ·
[Core SDK](https://github.com/0xPolygon/oms-wallet-typescript-sdk/tree/master/packages/oms-wallet#readme) · [Migration guide](./MIGRATION.md)

## Contributing

See [CONTRIBUTING.md](https://github.com/0xPolygon/oms-wallet-typescript-sdk/blob/master/CONTRIBUTING.md).

## License

[Apache-2.0](./LICENSE).
