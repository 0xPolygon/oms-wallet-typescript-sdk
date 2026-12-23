# Transactions

A transaction that failed on chain is returned with status `failed`, not thrown. For errors, see
[Error contract](error-contracts.md).

`sendTransaction` can move real funds on mainnet. Start on a testnet such as Polygon Amoy, fund the wallet from a faucet, and use a small value before switching to production networks.

Install `viem` when using `parseUnits` for transaction values:

```bash
pnpm add viem
```

`sendTransaction` has four overloaded signatures: native transfers, raw `data` calls, ABI-encoded
contract calls, and one that accepts the `SendTransactionParams` union. The examples below cover the
first three.

## First testnet transaction

```typescript
import { FeeOptionSelector, Networks } from '@polygonlabs/oms-wallet'
import { parseUnits } from 'viem'

const tx = await omsWallet.wallet.sendTransaction({
  network: Networks.amoy,
  to: '0x1111111111111111111111111111111111111111',
  value: parseUnits('0.001', 18), // 0.001 testnet POL
  selectFeeOption: FeeOptionSelector.firstAvailable,
})

console.log(tx.txnHash ?? tx.txnId)
```

## Raw data transaction

```typescript
const tx = await omsWallet.wallet.sendTransaction({
  network: Networks.amoy,
  to: '0x2222222222222222222222222222222222222222',
  data: '0x12345678',
})
```

## Call a smart contract

### ABI-encoded call with viem

Pass an ABI and function name. The SDK encodes the calldata automatically using viem.

```typescript
import { parseUnits } from 'viem'

const erc20Abi = [
  {
    name: 'transfer',
    type: 'function',
    inputs: [
      { name: 'to', type: 'address' },
      { name: 'amount', type: 'uint256' },
    ],
  },
] as const

const tx = await omsWallet.wallet.sendTransaction({
  network: Networks.amoy,
  to: '0x3333333333333333333333333333333333333333',
  abi: erc20Abi,
  functionName: 'transfer',
  args: ['0x1111111111111111111111111111111111111111', parseUnits('0.001', 18)],
})
```

### `callContract` with a method and arguments

```typescript
import { parseUnits } from 'viem'

const tx = await omsWallet.wallet.callContract({
  network: Networks.amoy,
  contractAddress: '0x3333333333333333333333333333333333333333',
  method: 'transfer',
  args: [
    { type: 'address', value: '0x1111111111111111111111111111111111111111' },
    { type: 'uint256', value: parseUnits('0.001', 18).toString() },
  ],
})
```

Pass the function name only (`'transfer'`, not `'transfer(address,uint256)'`). The wallet service
builds the signature from the `args` types, and the SDK rejects a full signature locally.

A contract call or token transfer on the active wallet's own address is rejected before any request,
also when `sendTransaction` carries `data`. A plain native transfer to the wallet itself is allowed.

## Status

`sendTransaction` and `callContract` prepare and execute the transaction, then poll the wallet API for
the latest transaction status. The response includes `txnId`, `status`, and `txnHash`
when the transaction has been published. `statusResolution` is `resolved` when
polling finds a terminal status or transaction hash, and `timed-out` when the
polling deadline is reached.

To return immediately after execute without status polling, pass
`waitForStatus: false`. You can then call `getTransactionStatus` with the
returned `txnId`.

```typescript
import { parseUnits } from 'viem'

const tx = await omsWallet.wallet.sendTransaction({
  network: Networks.amoy,
  to: '0x1111111111111111111111111111111111111111',
  value: parseUnits('0.001', 18),
  waitForStatus: false,
})

const status = await omsWallet.wallet.getTransactionStatus({ txnId: tx.txnId })
```

With `waitForStatus: false`, the response has `statusResolution: 'not-requested'`.

To tune polling, pass `statusPolling`:

```typescript
import { parseUnits } from 'viem'

await omsWallet.wallet.sendTransaction({
  network: Networks.amoy,
  to: '0x1111111111111111111111111111111111111111',
  value: parseUnits('0.001', 18),
  statusPolling: {
    timeoutMs: 30_000,
    intervalMs: 1_000,
  },
})
```

To store the transaction ID before anything is submitted, pass `onPrepared`; every send and
contract call takes it. It runs after the wallet API prepares the transaction and before `selectFeeOption`; throwing from it stops the
transaction. A transaction whose fee is declined has already reported its `txnId`.

```typescript
import { parseUnits } from 'viem'

const tx = await omsWallet.wallet.sendTransaction({
  network: Networks.amoy,
  to: '0x1111111111111111111111111111111111111111',
  value: parseUnits('0.001', 18),
  onPrepared: (txnId) => saveTxnId(txnId),
})
```

## The wallet a call acts for

The send, contract call and signing methods, `authorizeRemoteAccess`, `revokeAccess`,
`unlinkAccount` and `getIdToken` act for the wallet that is active when they are called, with the
arguments they were called with: changing the params object afterwards has no effect. Every request a call makes (Prepare, Execute, signing) is for that wallet: if another wallet
is active by then, the call fails with `OMSWalletSessionError` instead of acting for the new wallet.
Fee balances given to `selectFeeOption` are that wallet's. Callbacks such as `selectFeeOption` and
`onPrepared` can run after a switch; Execute is then refused. A failure before Execute leaves the
prepared transaction unexecuted.

## Fee options

If the wallet API returns fee options, pass a selector to choose one. The
selector receives `FeeOptionWithBalance` values. For Ethereum fees, `balance`
contains the matching `TokenBalance` when available. For Ethereum, Solana, and Tron fees,
`available` is formatted with the token decimals, `availableRaw` keeps the raw integer
value, and `decimals` is the token decimal count used for formatting. Use
`FeeOptionSelector.firstAvailable` to choose the first option the wallet can
pay on Ethereum, Solana, or Tron, or return `option.selection` from a custom selector. A
sponsored transaction invokes the selector with an empty array. Resolve with `undefined`
after acknowledging the free fee, or throw to stop execution: the call fails with
`OMS_VALIDATION_ERROR` and your error is in `error.cause`.
`FeeOptionSelector.firstAvailable` returns `undefined` for that empty array and continues
execution as before.

```typescript
const tx = await omsWallet.wallet.sendTransaction({
  network: Networks.amoy,
  to: '0x3333333333333333333333333333333333333333',
  data: '0x12345678',
  selectFeeOption: async (feeOptions) => {
    if (feeOptions.length === 0) {
      // Present the sponsored transaction for confirmation here.
      return undefined
    }
    const selected = feeOptions.find(option => option.feeOption.token.symbol === 'USDC')
    return selected?.selection
  },
})
```

## Solana transfers

Use `sendSolanaTransfer` for native SOL or SPL-token transfers. Amounts use the asset's smallest
unit: lamports for SOL and base units for SPL tokens. Transfers use relayer mode by default, so the
network fee is sponsored. If an SPL transfer must create the recipient's associated token account,
the wallet service returns fee options for the account rent; the SDK uses a supplied fee selector or the first
option by default. Pass `mode: TransactionMode.Native` to explicitly prepare a self-funded transfer
instead.

```typescript
import { SolanaNetworks } from '@polygonlabs/oms-wallet'

const solTransfer = await omsWallet.wallet.sendSolanaTransfer({
  network: SolanaNetworks.devnet,
  asset: 'SOL',
  to: '3gFktQX6vki5M2DzN8Y1ESPUJ4fJ8o6hVQWf8vYvPypD',
  amount: 1_000_000n, // 0.001 SOL
})

const splTransfer = await omsWallet.wallet.sendSolanaTransfer({
  network: SolanaNetworks.devnet,
  asset: 'So11111111111111111111111111111111111111112',
  to: '3gFktQX6vki5M2DzN8Y1ESPUJ4fJ8o6hVQWf8vYvPypD',
  amount: 1n,
})

console.log(solTransfer.txnHash ?? solTransfer.txnId)
console.log(splTransfer.txnHash ?? splTransfer.txnId)
```

For SPL transfers, the recipient is a wallet address rather than an associated token account. The wallet service
uses the recipient's existing associated token account or creates it when necessary. In relayer mode,
only the rent for a newly created token account is paid through the returned fee options.

## Tron transactions

Tron wallets execute in native mode, so the Tron methods take no `mode` parameter. Create the wallet
as shown in [Tron wallets](wallets.md#tron-wallets).

```typescript
import { TronNetworks } from '@polygonlabs/oms-wallet'

// Replace with the Base58Check (`T…`) address that should receive the funds.
const recipient = '<recipient T… address>'

// TRX transfer. Values are in sun (1 TRX = 1,000,000 sun).
const trxTransfer = await omsWallet.wallet.sendTronTransaction({
  network: TronNetworks.nile,
  to: recipient,
  value: 1_000_000n,
})

// TRC-20 transfer. The wallet service ABI-encodes the call; address arguments accept `T…`.
const trc20Transfer = await omsWallet.wallet.callTronContract({
  network: TronNetworks.nile,
  contractAddress: 'TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf',
  method: 'transfer',
  args: [
    { type: 'address', value: recipient },
    { type: 'uint256', value: '1000000' },
  ],
})
```

`signTronTypedData` and `isValidTronTypedDataSignature` sign and verify TIP-712 typed data, whose
address values may be Base58Check.

Omitting `data` from `sendTronTransaction` sends a plain TRX transfer. Passing `data`, even `'0x'`,
makes the transaction a contract call: `'0x'` calls the recipient contract's payable fallback.

Tron transactions report `status: 'pending'` with a `txnHash` until the block is solidified (about a
minute), so status polling returns as soon as the hash is available (`statusResolution: 'resolved'`).

Every Tron account gets a daily free bandwidth allowance (600 points, about two TRX transfers),
so prepared Tron transactions are often `sponsored` even without a relayer. When the allowance is
spent, the wallet service quotes the TRX to burn as a single native fee option, which a fee selector receives like
any other fee option.

Pass `maxBurn` (sun, `bigint`) to `sendTronTransaction` or `callTronContract` to cap what the sealed
transaction can burn, sponsored or not: bandwidth, any account activation and its whole `fee_limit`.
The wallet service fits the transaction under the cap and reports the bound it applied. The SDK refuses a quote
that reports no bound or one above the cap before Execute, so nothing is sent.

## Unit formatting

Amounts are `bigint` values in the smallest unit. Use `parseUnits` and `formatUnits` from
[`viem`](https://viem.sh) to convert.

## When the outcome is unknown

`OMS_TRANSACTION_EXECUTION_UNCONFIRMED` means preparation returned a `txnId` but the SDK could not
confirm whether Execute submitted the transaction. Do not call the send method again, and do not
prepare a replacement while the status is `pending`: that is a new transaction and both can execute.
Check `getTransactionStatus({ txnId })`. `OMS_TRANSACTION_STATUS_LOOKUP_FAILED` means the
transaction was submitted but reading its status failed: retry the status lookup with the `txnId`.
`retryable` describes the failed SDK operation, not the whole user intent.

[Error contract](error-contracts.md#terms) lists when the SDK sends Execute again by itself and which
refusals are final (nothing submitted, no `txnId`). A transaction the wallet service refuses because
simulation shows it would revert fails with `OMS_REQUEST_FAILED` (status 400, `upstreamError.code`
`'7314'`): it was closed as failed and never submitted. Preparing and signing on a guarded wallet
fail with the same `OMS_GUARD_REJECTED` and `OMS_GUARD_UNAVAILABLE` codes as Execute.

Signed wallet API requests fail after 30 seconds, counting their wait for other session requests,
their signing and the whole response. The call returns by then even if the signer has not finished,
and a signature that finishes later is never sent.

## Request ordering

Requests signed with one credential are sent one at a time, in order, by every client in the process and across tabs where the browser supports Web Locks, so the wallet API does not reject them for a stale nonce. A request still waiting its turn when its session ends (sign-out, a new sign-in, or expiry) is not sent and fails with `OMS_SESSION_MISSING` or `OMS_SESSION_EXPIRED`; nor is it signed with a key that replaced the one it waited for. Requests signed elsewhere with the same credential (another process or device, or an older SDK version) can still interleave. When the wallet API answers a signed request with `PreconditionFailed` (7206), because its nonce was not the highest or the account changed while it ran, the SDK signs the request again with a fresh nonce and resends it, up to 2 times, before the error surfaces as retryable. The wallet API answers 7206 before the method takes effect, so this applies to transaction writes too. `createWallet`, `claimWallet` and wallet import are the exception: the wallet may already be stored when 7206 is answered, so the SDK does not resend them and fails with `OMS_WALLET_OUTCOME_UNCONFIRMED`; call `listWallets` before trying again.
