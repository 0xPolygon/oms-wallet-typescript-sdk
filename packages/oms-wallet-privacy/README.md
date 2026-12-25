# OMS Wallet Privacy

Private send for [OMS Wallet](https://github.com/0xPolygon/oms-wallet-typescript-sdk/tree/master/packages/oms-wallet#readme) Ethereum wallets: send
tokens so that the recipient's transfer has no on-chain link to the sender.

## Install

```bash
pnpm add @polygonlabs/oms-wallet @polygonlabs/oms-wallet-privacy viem
```

- ES modules only. Browsers (through a bundler) and Node.js 22, with no polyfills or bundler
  settings.
- Needs a matching `@polygonlabs/oms-wallet` release; the two are released together. 0.x releases: a
  minor version may break.
- Web apps must add their origin to the publishable key's **allowed origins** in the OMS Dashboard.
- Mainnets only, so every send moves real funds: Ethereum, BNB Chain, Polygon, Base and Arbitrum
  (`oms.privacy.networks`).

## Quickstart

Turn on **Email** sign-in in the OMS Dashboard. The wallet needs the token to send, plus enough of it
for the network fees.

```typescript
import { Networks, OMSWallet } from '@polygonlabs/oms-wallet';
import { privacy } from '@polygonlabs/oms-wallet-privacy';

const oms = new OMSWallet({ publishableKey: 'your-publishable-key' }).extend(privacy());

await oms.wallet.startEmailAuth({ email: 'user@example.com' });
await oms.wallet.completeEmailAuth({ code: window.prompt('Code from the email') ?? '' });

const usdc = '0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359';

// Private send: wallet to recipient, delivered later by the privacy service
const quote = await oms.privacy.quotePrivateSend({
  network: Networks.polygon,
  token: usdc,
  amount: 1_000_000n,
  to: '0x1111111111111111111111111111111111111111'
});
const sent = await oms.privacy.privateSend(quote, { waitForDelivery: true });
console.log(sent);

// Funds of sends that were not delivered
const recoverable = await oms.privacy.getRecoverableBalances();
console.log(recoverable);
await oms.privacy.recover({ network: Networks.polygon, token: usdc });
```

Tokens are addresses; the native token is `0x0000000000000000000000000000000000000000`. Amounts are
bigints in base units.

Guest sessions (`oms.wallet.signInAsGuest`) cannot use it: every call except `getDeliveryStatus`
fails with `OMS_PRIVACY_GUEST_SESSION` until the guest links an account.

## What you can do

| Task | Start with | Guide |
|---|---|---|
| Quote a send and its fee (valid 5 minutes, one use) | `quotePrivateSend` | [Quotes](https://github.com/0xPolygon/oms-wallet-typescript-sdk/blob/master/packages/oms-wallet-privacy/docs/private-send.md#quotes) |
| Send, follow progress and pick the fee token | `privateSend`, `onProgress`, `selectFeeOption` | [Wallet transactions and network fees](https://github.com/0xPolygon/oms-wallet-typescript-sdk/blob/master/packages/oms-wallet-privacy/docs/private-send.md#wallet-transactions-and-network-fees) |
| Check delivery | `getDeliveryStatus` | [Delivery](https://github.com/0xPolygon/oms-wallet-typescript-sdk/blob/master/packages/oms-wallet-privacy/docs/private-send.md#private-send-delivery) |
| Recover undelivered funds | `getRecoverableBalances`, `recover` | [Delivery](https://github.com/0xPolygon/oms-wallet-typescript-sdk/blob/master/packages/oms-wallet-privacy/docs/private-send.md#private-send-delivery) |

## Errors

Every failure is an `OMSWalletPrivacyError` with a `code` (`OMS_PRIVACY_*`), the `operation`, the
`stage` it reached, if any, and `txnIds`: every wallet transaction created so far. The three to handle
first:

- **Unknown outcome.** An empty `txnIds` from `privateSend` means nothing was sent. Otherwise store
  the IDs and check each with `oms.wallet.getTransactionStatus({ txnId })`, then
  `getRecoverableBalances()`. If the error carries a `deliveryId`, or is a `delivery`-stage
  `OMS_PRIVACY_SERVICE_ERROR`, do not send again.
- **Session changed or ended.** Sign in again; `recover` and reads stop with
  `OMS_PRIVACY_WALLET_CHANGED` if the active wallet changed or signed out.
- **Wrong origin or key.** Check the publishable key and its allowed origins.

[Error details](https://github.com/0xPolygon/oms-wallet-typescript-sdk/blob/master/packages/oms-wallet-privacy/docs/private-send.md#errors)

## Security

- The privacy service generates the proofs and receives the viewing key, so it can see the wallet's
  private sends. It cannot move funds: the spending key stays on the device.
- A deposit can move at most `total`; beyond that cap the service is trusted to build the deposit.
- The keys are derived from a wallet signature over a reserved message that `signMessage` refuses.
  Code running in your app, or that can call `OMSWallet.extend`, can obtain it.
- Treat `deliveryId` as private.
- Details: [how it works and what it trusts](https://github.com/0xPolygon/oms-wallet-typescript-sdk/blob/master/packages/oms-wallet-privacy/docs/private-send.md#how-it-works-and-what-it-trusts). To report a
  vulnerability, see [SECURITY.md](https://github.com/0xPolygon/oms-wallet-typescript-sdk/blob/master/SECURITY.md).

## Links

[API](./API.md) · [Private send details](https://github.com/0xPolygon/oms-wallet-typescript-sdk/blob/master/packages/oms-wallet-privacy/docs/private-send.md) ·
[Core SDK](https://github.com/0xPolygon/oms-wallet-typescript-sdk/tree/master/packages/oms-wallet#readme) ·
[Example](https://github.com/0xPolygon/oms-wallet-typescript-sdk/tree/master/examples/privacy) · [Migration guide](./MIGRATION.md)

## Contributing

See [CONTRIBUTING.md](https://github.com/0xPolygon/oms-wallet-typescript-sdk/blob/master/CONTRIBUTING.md).

## License

[Apache-2.0](./LICENSE).
