# React Example

This example consumes the SDK as a workspace package:

```ts
import { OMSWallet } from '@polygonlabs/oms-wallet'
import { OMSWalletProvider, useOMSWallet } from '@polygonlabs/oms-wallet-react'
```

Sign-in state, email sign-in, redirect completion and EVM transaction state come from
`@polygonlabs/oms-wallet-react`; everything else calls the SDK client directly.

Run it from the repository root:

```bash
pnpm install
pnpm dev:example
```

The dev server runs at `http://localhost:5173`.

## Privy wallet import

The wallet-management panel creates and migrates a disposable Ethereum server wallet from Privy to
OMS without returning its plaintext private key to the browser. It uses the deployed
`oms-privy-import-example` Cloudflare Worker from both localhost and GitHub Pages, so local Privy
credentials are not required.

After signing in, open **Wallet management** and choose **Create and import test wallet**. The
example performs three visible steps:

1. The browser asks OMS for an HPKE recipient key and verifies its enclave attestation.
2. The test Worker creates a disposable Privy wallet and immediately calls
   [Privy's wallet export API](https://docs.privy.io/api-reference/wallets/export) with that recipient
   public key. Its generated authorization private key exists only for this request.
3. The browser sends Privy's ciphertext and encapsulated key to OMS, which imports and activates the
   wallet.

The Worker holds the Privy credentials as Cloudflare secrets, restricts browser origins to this
local example and the repository's GitHub Pages origin, and rate-limits disposable-wallet creation.
Its source and deployment instructions are in `examples/helpers/privy-import-worker`.

The deployed example is available at `https://0xpolygon.github.io/oms-wallet-typescript-sdk/react-example/`.

## Linked accounts

The **Linked accounts** panel lists the identities that can sign in to the active wallet and marks
the signed-in one. It links another email (a one-time code) or a Google account (a redirect back to
this page), and unlinks any identity other than the signed-in one. A guest that links an email or
Google account keeps its wallet and is then signed in as that account. Linking needs a sign-in less
than 10 minutes old; the panel says so when WaaS asks for a fresh one.

## Guest sign-in

**Continue as guest** signs in with a key kept on this device, with no email or provider account.
The session header shows the account as "Guest (this device)". **Delete guest account** in
**Other operations** deletes the guest's identity, so the next guest sign-in gets a new wallet.

## Wallet panels

When the active wallet is a Solana wallet, the example shows a Solana operations panel
(`src/SolanaExample.tsx`) that signs and verifies a message, reads the SOL and USDC balances, and
sends SOL or SPL transfers with fee-option selection. The panel defaults to Solana Devnet and can
switch to mainnet, which moves real funds.

When the active wallet is a Tron wallet, the example shows a Tron operations panel
(`src/TronExample.tsx`) that signs and verifies a message, reads the TRX and USDT balances with
`getTronBalances`, and sends TRX (`sendTronTransaction`) or TRC-20 tokens (`callTronContract`)
with fee-option selection. The panel defaults to Tron Nile and can switch to mainnet, which moves
real funds. The [Nile faucet](https://nileex.io/join/getJoinPage) provides test TRX and USDT. Tron
is native-mode only, and transactions are often sponsored by the account's daily free bandwidth.

The Amoy-only "ERC20 example" panel includes a WalletKit Dollar example using
the demo WKUSD contract deployed on Polygon Amoy.

## Sign-in providers

Sign in with X is offered only on a local dev server, because X bills per active user. Put the
X-enabled project's publishable key and the X app's client ID in `examples/react/.env.local`, which
git ignores:

```bash
VITE_X_PUBLISHABLE_KEY=pk_dev_sdbx_...
VITE_X_CLIENT_ID=...
```

The **Development sandbox with X** environment then adds X to the sign-in and link buttons. X
returns to `<origin>/callback`, which must be one of the X app's callback URLs. The X app registers
`http://127.0.0.1:8085/callback`, so serve the example there with
`pnpm --filter react-example exec vite --host 127.0.0.1 --port 8085` and open
`http://127.0.0.1:8085/`.

Google redirect sign-in uses the SDK default Google client id. Apple redirect sign-in uses the SDK default Apple Services ID.

Build it from the repository root:

```bash
pnpm build:example
```
