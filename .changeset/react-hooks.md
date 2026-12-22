---
'@polygonlabs/oms-wallet-react': minor
---

New package `@polygonlabs/oms-wallet-react`: a provider and headless hooks for React 18 and later.

- `OMSWalletProvider` creates the client from a publishable key, or takes your own, and completes a redirect sign-in once.
- `useOMSWallet`, `useEmailSignIn`, `useSendTransaction` and `useBalances` cover sign-in state, email sign-in, transactions and balances.
- A transaction whose outcome is unknown is reported as `unknown`, with `check()` to read its status again without sending it. A new transaction from that wallet is refused in every component until then, or until `reset()`.
