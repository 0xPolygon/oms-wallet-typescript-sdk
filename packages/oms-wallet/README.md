# OMS Wallet TypeScript SDK

Add non-custodial OMS Wallet sign-in, signing, transactions and balances on EVM chains, Solana and
Tron to web and Node.js apps.

**Before you start:** web apps must add their origin (for Vite, `http://localhost:5173`) to the
publishable key's **allowed origins** in the
[OMS Dashboard](https://dashboard.polygon.technology). A key used from Node must have no allowed
origins: Node sends no `Origin` header, so a key that has them is refused.

Building with React? [`@polygonlabs/oms-wallet-react`](https://www.npmjs.com/package/@polygonlabs/oms-wallet-react)
has a provider and hooks for this SDK.

[API reference](https://docs.polygon.technology/wallets/sdk/typescript/api-reference) ·
[API.md](./API.md)

## Install

```bash
pnpm add @polygonlabs/oms-wallet
# or: npm install @polygonlabs/oms-wallet
# or: yarn add @polygonlabs/oms-wallet
```

- Node.js 22 or later for Node runtimes and local builds. Browser apps need WebCrypto support.
- An OMS publishable key from the OMS Dashboard. Use a sandbox key (`pk_sdbx_`) for development and
  testnets.
- The SDK is pre-1.0: minor releases can contain breaking changes. See [MIGRATION.md](./MIGRATION.md).

## Quickstart

Turn on **Email** sign-in in the wallet settings of the OMS Dashboard, then sign in with an emailed
code, sign a message and send a transaction. This runs in a browser:

```typescript
import { FeeOptionSelector, Networks, OMSWallet, WalletType } from '@polygonlabs/oms-wallet'

const omsWallet = new OMSWallet({ publishableKey: 'your-publishable-key' })

await omsWallet.wallet.startEmailAuth({ email: 'user@example.com' })
const code = window.prompt('Code from the email') ?? ''
const { wallet } = await omsWallet.wallet.completeEmailAuth({ code })
if (wallet.type !== WalletType.Ethereum) throw new Error('Expected an Ethereum wallet')
console.log('Wallet address:', wallet.address)

const signature = await omsWallet.wallet.signMessage({
  network: Networks.amoy,
  message: 'hello from OMS Wallet',
})
console.log('Signature:', signature)

// A zero-value transaction to your own wallet on Polygon Amoy (testnet).
// If your project does not sponsor gas, fund the wallet with test POL first.
const transaction = await omsWallet.wallet.sendTransaction({
  network: Networks.amoy,
  to: wallet.address,
  value: 0n,
  selectFeeOption: FeeOptionSelector.firstAvailable,
})
console.log('Status:', transaction.status, transaction.txnHash ?? transaction.txnId)
```

- A transaction that failed on chain is returned with status `failed`. It is not thrown, so check
  `status`.
- If the call throws `OMS_TRANSACTION_EXECUTION_UNCONFIRMED`, the transaction may have been sent. Do
  not send it again. Call `getTransactionStatus({ txnId })` with the error's `txnId`.

To start without an account, sign in as a guest. The wallet's key stays on the device:

```typescript
const guest = await omsWallet.wallet.signInAsGuest()
console.log('Wallet address:', guest.wallet.address)
```

Guest sign-in has to be enabled for your project; the dashboard has no switch for it. Otherwise it
fails with `OMS_REQUEST_FAILED` and `upstreamError.name` `'AuthMethodUnavailable'`. To keep a guest's
wallets beyond the device, [link an account](https://github.com/0xPolygon/oms-wallet-typescript-sdk/blob/master/packages/oms-wallet/docs/sign-in.md#linked-accounts).

`OMSWallet` restores a saved session when it is created. Browsers keep sessions in `localStorage`;
Node and other runtimes keep them in memory unless you pass a
[`storage`](https://github.com/0xPolygon/oms-wallet-typescript-sdk/blob/master/packages/oms-wallet/docs/sessions.md#custom-storage-and-signing).

## Project settings

- **Publishable key.** The prefix selects the environment (`pk_sdbx_` or `pk_live_`); there is no
  endpoint setting. See [all prefixes](https://github.com/0xPolygon/oms-wallet-typescript-sdk/blob/master/packages/oms-wallet/docs/sessions.md#publishable-key-routing).
- **Allowed origins.** Required for web apps, as above.
- **Sign-in methods.** Turn on Email, Google or Apple in the OMS Dashboard. Guest sign-in has to be
  enabled for your project.
- **Your own providers.** [Custom OIDC](https://github.com/0xPolygon/oms-wallet-typescript-sdk/blob/master/packages/oms-wallet/docs/sign-in.md#custom-oidc-providers) and
  [Sign in with X](https://github.com/0xPolygon/oms-wallet-typescript-sdk/blob/master/packages/oms-wallet/docs/sign-in.md#sign-in-with-x) need your app's redirect URI registered at the
  provider; X also needs the app's client ID and secret configured for your project.

## What you can do

`omsWallet.wallet` signs in, signs and sends; `omsWallet.indexer` reads balances and history.

| Task | Start with | Guide |
|---|---|---|
| Sign in with email, Google, Apple, X or a custom OIDC provider | `signInWithOidcRedirect`, `signInWithOidcIdToken` | [Sign-in](https://github.com/0xPolygon/oms-wallet-typescript-sdk/blob/master/packages/oms-wallet/docs/sign-in.md) |
| Sign in as a guest, or link accounts | `signInAsGuest`, `startEmailLink` | [Guest sessions](https://github.com/0xPolygon/oms-wallet-typescript-sdk/blob/master/packages/oms-wallet/docs/sign-in.md#guest-sessions), [linked accounts](https://github.com/0xPolygon/oms-wallet-typescript-sdk/blob/master/packages/oms-wallet/docs/sign-in.md#linked-accounts) |
| Choose or claim a wallet yourself | `walletSelection: 'manual'`, `claimWallet` | [Manual wallet selection](https://github.com/0xPolygon/oms-wallet-typescript-sdk/blob/master/packages/oms-wallet/docs/sign-in.md#manual-wallet-selection) |
| Follow session state and sign out | `onSessionChange`, `signOut` | [Sessions](https://github.com/0xPolygon/oms-wallet-typescript-sdk/blob/master/packages/oms-wallet/docs/sessions.md) |
| Sign messages and typed data | `signMessage`, `signTypedData` | [Wallets and signing](https://github.com/0xPolygon/oms-wallet-typescript-sdk/blob/master/packages/oms-wallet/docs/wallets.md) |
| Use Tron wallets or import a private key | `createWallet`, `importWallet` | [Tron wallets](https://github.com/0xPolygon/oms-wallet-typescript-sdk/blob/master/packages/oms-wallet/docs/wallets.md#tron-wallets), [import a wallet](https://github.com/0xPolygon/oms-wallet-typescript-sdk/blob/master/packages/oms-wallet/docs/wallets.md#import-a-wallet) |
| Send transactions and call contracts | `sendTransaction`, `callContract` | [Transactions](https://github.com/0xPolygon/oms-wallet-typescript-sdk/blob/master/packages/oms-wallet/docs/transactions.md) |
| Send SOL, SPL tokens, TRX or TRC-20 | `sendSolanaTransfer`, `sendTronTransaction` | [Solana](https://github.com/0xPolygon/oms-wallet-typescript-sdk/blob/master/packages/oms-wallet/docs/transactions.md#solana-transfers), [Tron](https://github.com/0xPolygon/oms-wallet-typescript-sdk/blob/master/packages/oms-wallet/docs/transactions.md#tron-transactions) |
| Read balances and history | `getBalances`, `getTransactionHistory` | [Balances and networks](https://github.com/0xPolygon/oms-wallet-typescript-sdk/blob/master/packages/oms-wallet/docs/balances.md) |
| Manage access and remote sessions | `listAccess`, `authorizeRemoteAccess` | [Access and remote sessions](https://github.com/0xPolygon/oms-wallet-typescript-sdk/blob/master/packages/oms-wallet/docs/remote-access.md) |
| Extend the client | `extend` | [Extensions](https://github.com/0xPolygon/oms-wallet-typescript-sdk/blob/master/packages/oms-wallet/docs/wallets.md#extensions) |

Add-on packages: [React hooks](https://www.npmjs.com/package/@polygonlabs/oms-wallet-react),
[wagmi connector](https://www.npmjs.com/package/@polygonlabs/oms-wallet-wagmi-connector) and
[private send](https://www.npmjs.com/package/@polygonlabs/oms-wallet-privacy).

## Errors

SDK methods throw `OMSWalletError` subclasses. Branch on `code`. The
[error table](https://github.com/0xPolygon/oms-wallet-typescript-sdk/blob/master/packages/oms-wallet/docs/error-contracts.md#error-codes) says for each code whether anything was sent and
what to do. The three to handle first:

- **Unknown outcome** (`OMS_TRANSACTION_EXECUTION_UNCONFIRMED`, `OMS_WALLET_OUTCOME_UNCONFIRMED`): do
  not repeat the call. Check `getTransactionStatus({ txnId })`, `listWallets()` or, for remote
  access, `listAccess()`.
- **Session ended** (`OMS_SESSION_EXPIRED`, `OMS_SESSION_MISSING`): sign in again.
- **Wrong origin or key** (`OMS_VALIDATION_ERROR` when creating `OMSWallet`, or HTTP 401): check the
  publishable key and, for web apps, its allowed origins.

## Security

- In browsers, wallet API requests are signed with a non-extractable WebCrypto P-256 key.
- Sign-in, account linking, wallet import and wallet listing, selection, creation and claiming
  verify an AWS Nitro enclave attestation.
- Stored session data holds wallet and auth metadata, not private key material.
- Publishable keys are public identifiers. Never put a secret key (`sk_`) in an app.
- Details: [security model](https://github.com/0xPolygon/oms-wallet-typescript-sdk/blob/master/packages/oms-wallet/docs/security.md). To report a vulnerability, see
  [SECURITY.md](https://github.com/0xPolygon/oms-wallet-typescript-sdk/blob/master/SECURITY.md).

## Examples and links

- [React example](https://github.com/0xPolygon/oms-wallet-typescript-sdk/tree/master/examples/react) ([live demo](https://0xpolygon.github.io/oms-wallet-typescript-sdk/react-example/))
- [Node example](https://github.com/0xPolygon/oms-wallet-typescript-sdk/tree/master/examples/node) and [all examples](https://github.com/0xPolygon/oms-wallet-typescript-sdk#examples)
- [API reference](./API.md)
- [Migration guide](./MIGRATION.md)

## Contributing

See [CONTRIBUTING.md](https://github.com/0xPolygon/oms-wallet-typescript-sdk/blob/master/CONTRIBUTING.md).

## License

Apache-2.0. See [LICENSE](./LICENSE).
