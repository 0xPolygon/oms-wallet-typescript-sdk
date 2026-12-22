# @polygonlabs/oms-wallet-react

A React provider and hooks for [OMS Wallet](https://www.npmjs.com/package/@polygonlabs/oms-wallet):
sign-in state, email sign-in, transactions and balances, without styles or UI components.

## Install

```bash
pnpm add @polygonlabs/oms-wallet-react @polygonlabs/oms-wallet
```

Needs React 18 or later and matching releases of both packages (ES modules only). In the OMS
Dashboard, turn **Email** sign-in on and add your app's origin (for Vite, `http://localhost:5173`)
to the publishable key's **allowed origins**. 0.x releases: a minor version may break.

## Quickstart

```tsx
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { FeeOptionSelector, Networks } from '@polygonlabs/oms-wallet';
import {
  OMSWalletProvider,
  useEmailSignIn,
  useOMSWallet,
  useSendTransaction
} from '@polygonlabs/oms-wallet-react';

function SignIn() {
  const { step, start, complete, reset, isPending, error } = useEmailSignIn();
  const [value, setValue] = useState({ email: '', code: '' });
  const field = step === 'email' ? 'email' : 'code';

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        // Failures are in `error`. Catch them too if you `await` these calls.
        void (step === 'email' ? start(value) : complete(value));
      }}
    >
      <input
        placeholder={field}
        value={value[field]}
        onChange={(event) => setValue({ ...value, [field]: event.target.value })}
      />
      <button disabled={isPending}>{step === 'email' ? 'Send code' : 'Sign in'}</button>
      {step === 'code' && <button type="button" onClick={reset}>Change email</button>}
      {error && <p role="alert">{error.message}</p>}
    </form>
  );
}

function Wallet() {
  const { status, wallet, omsWallet } = useOMSWallet();
  const { send, state } = useSendTransaction();

  if (status === 'loading') return <p>Loading</p>;
  if (status === 'signedOut') return <SignIn />;

  const to = '0x000000000000000000000000000000000000dEaD';
  const sendTest = () =>
    void send({
      network: Networks.amoy,
      to,
      value: 0n,
      selectFeeOption: FeeOptionSelector.firstAvailable
    });

  return (
    <>
      <p>{wallet.address}</p>
      <button disabled={state.status === 'pending' || state.status === 'unknown'} onClick={sendTest}>
        Send a 0 POL transaction
      </button>
      {state.status === 'succeeded' && <p>Sent: {state.txnHash}</p>}
      {state.status === 'failed' && <p role="alert">{state.error?.message ?? 'Failed on chain'}</p>}
      {state.status === 'unknown' && <button onClick={() => void state.check()}>Check again</button>}
      <button onClick={() => void omsWallet.wallet.signOut()}>Sign out</button>
    </>
  );
}

createRoot(document.getElementById('root')!).render(
  <OMSWalletProvider publishableKey={import.meta.env.VITE_OMS_PUBLISHABLE_KEY}>
    <Wallet />
  </OMSWalletProvider>
);
```

## What you can do

- **Sign in another way:** call the core, and the hooks follow. The provider completes redirects:
  `omsWallet.wallet.signInWithOidcRedirect({ provider: OmsRelayOidcProviders.google })`. Show
  `redirectError`; with `walletSelection: 'manual'`, choose with `pendingWalletSelection`.
- **Link an account by redirect:** the provider does not complete link redirects. Call
  `omsWallet.wallet.completeOidcRedirectLink()` when the callback page loads.
- **Guest sign-in:** `omsWallet.wallet.signInAsGuest()`, only if guest sign-in is enabled for your
  project. The dashboard has no switch for it; otherwise it fails with `AuthMethodUnavailable`.
- **Balances:** `const { data, errors } = useBalances({ networks: [Networks.amoy] })` reads the active
  Ethereum wallet. A network listed in `errors` did not answer: its balances are missing, not zero.
- **Contract calls:** `callContract` from `useSendTransaction`, with the core's parameters.
- **Own client or server rendering:** pass `client={omsWallet}` instead of the key. The entry is
  `'use client'`, and on the server `status` is `loading`.

## Errors

Hook errors are the core's errors: branch on `code` ([table](https://github.com/0xPolygon/oms-wallet-typescript-sdk/blob/master/packages/oms-wallet/docs/error-contracts.md#error-codes)).

- **Awaiting a call:** `start`, `complete`, `send` and `callContract` also reject, so use `try`/`catch`
  when you `await` them.
- **Outcome unknown** (`state.status === 'unknown'`): it may still execute. Do not send it again;
  call `state.check()`.
- **Session ended:** `status` becomes `signedOut`; `omsWallet.wallet.onSessionChange` reports the
  reason `expired`. **Wrong origin or key:** the message says so.

## Security

- The publishable key is public. Never put a secret key in a web app.
- Only allow your own origins on it. The hooks keep no keys, codes or tokens in React state.
- A second `send` is refused while one is pending or its outcome is unknown, in every component and
  after a remount, and no hook resends a transaction. `reset()` allows a new one. A page reload
  forgets this: save the `txnId` from `onPrepared` and check it with `getTransactionStatus`.
- Script running in your page can act as the signed-in user, as with any web wallet.

## Links

[API](./API.md) · [Core SDK](https://github.com/0xPolygon/oms-wallet-typescript-sdk/tree/master/packages/oms-wallet#readme) · [React example](https://github.com/0xPolygon/oms-wallet-typescript-sdk/tree/master/examples/react) ·
[Contributing](https://github.com/0xPolygon/oms-wallet-typescript-sdk#contributing)

## License

[Apache-2.0](./LICENSE).
