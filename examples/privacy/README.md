# Privacy React Example

This Vite React app uses `@polygonlabs/oms-wallet-privacy` with an OMS Ethereum wallet:

- Private send: send to a recipient with no on-chain link to the sender, delivered later, with
  progress and delivery status
- View public balances and recoverable funds per token, and recover undelivered private sends

Private sends exist only on mainnets (Ethereum, BNB Chain, Polygon, Base, Arbitrum), so every
action moves real funds and pays real fees. Fund the signed-in wallet with a small amount of the
chosen token first; by default network fees are paid in the token being moved. Guest sessions
cannot use private sends.

Run it from the repository root:

```bash
pnpm install
pnpm dev:privacy-example
```

The dev server runs at `http://localhost:5173`. The app needs no polyfills or bundler settings for
the privacy package; it loads its privacy library (about 2 MB gzipped) on the first recoverable-balance
read.

Build it from the repository root:

```bash
pnpm build:privacy-example
```
