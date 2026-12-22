# OMS Wallet TypeScript SDK

Non-custodial and server-side OMS Wallet SDKs for TypeScript: sign-in, signing, transactions and
balances on EVM chains, Solana and Tron.

[API reference](https://docs.polygon.technology/wallets/sdk/typescript/api-reference)

## Packages

| Use | Package |
|---|---|
| Web or Node app where users own their wallets | [`@polygonlabs/oms-wallet`](packages/oms-wallet) |
| The same, in React | [`@polygonlabs/oms-wallet-react`](packages/oms-wallet-react), with `oms-wallet` |
| An app built on [wagmi](https://wagmi.sh) | [`@polygonlabs/oms-wallet-wagmi-connector`](packages/oms-wallet-wagmi-connector), with `oms-wallet` |
| Private sends from an Ethereum wallet | [`@polygonlabs/oms-wallet-privacy`](packages/oms-wallet-privacy), with `oms-wallet` |
| A backend that operates wallets for its users, with a secret key | [`@polygonlabs/oms-server-wallet-sdk`](packages/oms-server-wallet) |

All packages need Node.js 22 or later where they run under Node, and are pre-1.0: minor releases can
contain breaking changes.

## Quickstart

```bash
pnpm add @polygonlabs/oms-wallet
```

Web apps must add their origin to the publishable key's **allowed origins** and turn on **Email**
sign-in in the [OMS Dashboard](https://dashboard.polygon.technology). Then follow the
[quickstart](packages/oms-wallet/README.md#quickstart).

## Examples

After `pnpm install`, run from the repository root. Each example's README has its setup.

| Example | What it shows | Run |
|---|---|---|
| [`react`](examples/react) ([live](https://0xpolygon.github.io/oms-wallet-typescript-sdk/react-example/)) | Sign-in, signing, transactions, balances, wallet import | `pnpm dev:example` |
| [`wagmi`](examples/wagmi) ([live](https://0xpolygon.github.io/oms-wallet-typescript-sdk/wagmi-example/)) | The wagmi connector with MetaMask and the Trails widget | `pnpm dev:wagmi-example` |
| [`trails-actions`](examples/trails-actions) ([live](https://0xpolygon.github.io/oms-wallet-typescript-sdk/trails-actions-example/)) | Trails swaps and Earn | `pnpm dev:trails-actions-example` |
| [`privacy`](examples/privacy) | Private send and recovery (mainnets, real funds) | `pnpm dev:privacy-example` |
| [`custom-google-redirect`](examples/custom-google-redirect) | Google as a custom OIDC provider | `pnpm dev:custom-google-redirect-example` |
| [`custom-auth0-id-token`](examples/custom-auth0-id-token) | Sign-in with an Auth0 ID token | `pnpm dev:custom-auth0-id-token-example` |
| [`node`](examples/node) | Email sign-in and message signing in a terminal | `pnpm dev:node-example` |
| [`node-contract-deploy-example`](examples/node-contract-deploy-example) | Deploying an ERC-20 on Polygon Amoy | `pnpm dev:node-contract-deploy-example` |
| [`smart-session`](examples/smart-session) | A backend sending under smart sessions that owners approve | `pnpm dev:smart-session-example` |
| [`server-wallet`](examples/server-wallet) | A wallet backend on the server SDK | `pnpm dev:server-wallet-example` |

## Security

To report a vulnerability, see [SECURITY.md](SECURITY.md). Do not open a public issue.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Releases run in CI only: see [PUBLISHING.md](PUBLISHING.md).

## License

Apache-2.0. See [LICENSE](LICENSE).
