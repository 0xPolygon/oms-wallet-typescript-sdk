# Wallets and signing

## Manage wallets

`listWallets`, `useWallet`, `claimWallet`, and `createWallet` manage the wallets attached to the
authenticated account ([claimable wallets](sign-in.md#claimable-wallets) are not listed until claimed). Every returned wallet includes `keyOrigin`, which is `WalletKeyOrigin.Enclave` for a key
created by the wallet service and `WalletKeyOrigin.Imported` for an imported key.

## Sign and verify messages

EVM message signing requires an active Ethereum wallet and a network. Verification can omit the
network for EOA signatures but requires it for smart-wallet signatures. Every `isValid…Signature`
method verifies against `walletAddress`, which needs no session, or against the active wallet's
address when `walletAddress` is omitted. Omitting it without an active session throws
`OMSWalletSessionError`; omitting it while the active wallet belongs to another family throws
`OMSWalletValidationError` before any request.

```typescript
import { Networks, WalletType } from '@polygonlabs/oms-wallet'

const activeWallet = omsWallet.wallet.activeWallet
if (activeWallet?.type !== WalletType.Ethereum) {
  throw new Error('An Ethereum wallet is required')
}

const signature = await omsWallet.wallet.signMessage({
  network: Networks.amoy,
  message: 'some message to sign',
})

const isValid = await omsWallet.wallet.isValidMessageSignature({
  network: Networks.amoy,
  walletAddress: activeWallet.address,
  message: 'some message to sign',
  signature,
})
```

## Sign typed data

```typescript
import { Networks, WalletType } from '@polygonlabs/oms-wallet'

const typedData = {
  domain: { name: 'Checkout', version: '1', chainId: 80002n },
  types: {
    Order: [
      { name: 'orderId', type: 'uint256' },
      { name: 'amount', type: 'uint256' },
    ],
  },
  primaryType: 'Order',
  message: { orderId: 1042n, amount: 1_000_000n },
} as const

const activeWallet = omsWallet.wallet.activeWallet
if (activeWallet?.type !== WalletType.Ethereum) {
  throw new Error('An Ethereum wallet is required')
}

const signature = await omsWallet.wallet.signTypedData({
  network: Networks.amoy,
  typedData,
})

const isValid = await omsWallet.wallet.isValidTypedDataSignature({
  network: Networks.amoy,
  walletAddress: activeWallet.address,
  typedData,
  signature,
})
```

`typedData` is an object or a JSON string. In an object, pass an integer above
`Number.MAX_SAFE_INTEGER` as a `bigint` or a decimal string: the sign and verify methods, including
`RemoteAccessClient.signTypedData`, refuse such a number, `NaN` and `Infinity` with
`OMSWalletValidationError`. A JSON string is sent as it is, and its values are not checked.

## Solana messages

Solana wallets support off-chain message signing and verification without a network argument because
off-chain messages are not cluster-specific. Solana verification has a separate method from EVM
message verification:

```typescript
import { WalletType } from '@polygonlabs/oms-wallet'

const { wallet } = await omsWallet.wallet.createWallet({ walletType: WalletType.Solana })

const signature = await omsWallet.wallet.signSolanaMessage({
  message: 'some message to sign',
})

const isValid = await omsWallet.wallet.isValidSolanaMessageSignature({
  walletAddress: wallet.address,
  message: 'some message to sign',
  signature,
})
```

## Tron wallets

Tron wallets are EOAs and always execute in native mode, so the Tron methods take no `mode`
parameter. Create one with `createWallet({ walletType: WalletType.Tron })`, sign in with
`walletType: WalletType.Tron`, or import a secp256k1 private key with `type: 'tron'`. Tron addresses
are Base58Check strings (`T…`). Supported networks are `TronNetworks.mainnet` and
`TronNetworks.nile`. TRC-10 tokens are not supported.

```typescript
import { TronNetworks, WalletType } from '@polygonlabs/oms-wallet'

const { wallet } = await omsWallet.wallet.createWallet({ walletType: WalletType.Tron })

const signature = await omsWallet.wallet.signTronMessage({ message: 'some message to sign' })
const isValid = await omsWallet.wallet.isValidTronMessageSignature({
  walletAddress: wallet.address,
  message: 'some message to sign',
  signature,
})
```

`signTronTypedData` and `isValidTronTypedDataSignature` sign and verify TIP-712 typed data, whose
address values may be Base58Check.

Sending on Tron is in [Tron transactions](transactions.md#tron-transactions) and balances in
[Tron balances](balances.md#tron-balances).

## Import a wallet

Sign-in and wallet import verify enclave attestations: see [Security model](security.md#attestation).

```typescript
import {
  OMSWallet,
  WalletImportCipherSuite,
  WalletKeyOrigin,
  WalletType,
} from '@polygonlabs/oms-wallet'

const omsWallet = new OMSWallet({
  publishableKey: 'your-publishable-key',
})

const { wallet } = await omsWallet.wallet.importWallet({
  type: WalletType.Ethereum,
  privateKey: process.env.TEST_EVM_PRIVATE_KEY!,
  reference: 'Imported test wallet',
})

console.log(wallet.keyOrigin === WalletKeyOrigin.Imported)
```

The high-level method validates the key locally, fetches an attested recipient key, verifies the
Nitro certificate chain, PCR0, freshness, nonce, signature, and request/response binding, and HPKE
encrypts the private key before sending it, with the post-quantum hybrid X-Wing KEM (ML-KEM-768 with
X25519) and AES-256-GCM (`mlkem768-x25519-sha256-aes256gcm`). If the wallet service refuses that suite, the import
fails; it does not fall back to a classical suite. EVM and Tron keys (both secp256k1) can be 32 raw bytes
or hexadecimal text; Solana keys can be a 32-byte seed, 64-byte keypair, or unambiguous base58 text. Pass raw bytes when
a valid base58 encoding is itself exactly 32 or 64 characters, because those string lengths are
rejected as ambiguous. Imported keys are never stored by the SDK. Import also works while a manual
wallet selection is pending, provided its wallet type matches the pending selection.

Custody systems that perform HPKE themselves can call `getWalletImportRecipientKey` followed by
`importEncryptedWallet`. These advanced methods expose base64 key material and all supported
`WalletImportCipherSuite` values; the SDK still verifies attestation on both requests. For the X-Wing
suites, `publicKey` is the raw 1,216-byte X-Wing key (base64), not SPKI DER.

For a Privy server-wallet migration, request Privy's supported suite and send the returned public
key to an application-backend endpoint that calls Privy's wallet export API. Never call Privy with
an app secret from browser code.

```typescript
const recipient = await omsWallet.wallet.getWalletImportRecipientKey({
  cipherSuite: WalletImportCipherSuite.P256Sha256ChaCha20Poly1305,
})

// Replace this path with your application backend endpoint.
const response = await fetch('/api/export-privy-wallet', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ recipientPublicKey: recipient.publicKey }),
})

if (!response.ok) {
  throw new Error('Privy wallet export failed')
}

const privyExport = await response.json() as {
  encapsulated_key: string
  ciphertext: string
}

await omsWallet.wallet.importEncryptedWallet({
  walletType: WalletType.Ethereum,
  keyMaterial: {
    keyId: recipient.keyId,
    cipherSuite: recipient.cipherSuite,
    encapsulatedKey: privyExport.encapsulated_key,
    ciphertext: privyExport.ciphertext,
  },
})
```

The backend's Privy export request uses `encryption_type: "HPKE"` and
`recipient_public_key: recipient.publicKey`. Privy exports an individual wallet private key; derive
the intended child key before import when migrating from a mnemonic or HD root.

## Get a wallet ID token

Use `omsWallet.wallet.getIdToken({ ttlSeconds, customClaims })` to request an ID token for the active wallet session.

## Extensions

`extend` returns a new `OMSWallet` with the members one or more extensions add, without changing the
original; `wallet` and `indexer` stay the same objects. Extensions cannot add `wallet`, `indexer` or
`extend`, or replace a member the wallet already has, such as one an earlier extension added. An
extension returns a plain object; its properties, getters included, become read-only members.

```typescript
import { OMSWallet } from '@polygonlabs/oms-wallet'
import { privacy } from '@polygonlabs/oms-wallet-privacy'

const oms = new OMSWallet({ publishableKey }).extend(privacy())
await oms.privacy.getRecoverableBalances()
```

An extension is a function `(oms, context) => members`. `context.signReservedMessage` signs messages
that start with `OMS Wallet reserved message:`, which `signMessage` refuses. It is available to any
code that calls `extend`, and is refused in a guest session, so it keeps those signatures from code that can only ask the wallet to
sign, such as a connected dApp, not from the app itself.

[`@polygonlabs/oms-wallet-privacy`](../../oms-wallet-privacy/README.md) is an extension: it adds private send
as `oms.privacy`.
