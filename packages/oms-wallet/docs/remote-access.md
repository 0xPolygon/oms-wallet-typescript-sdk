# Access and remote sessions

## List and revoke access

`listAccess` returns a discriminated `AccessGrant` union. Narrow on `type` before using remote-only
session metadata, or pass `{ type: 'direct' }` / `{ type: 'remote' }` to filter the request.

```typescript
const grants = await omsWallet.wallet.listAccess()

for (const grant of grants) {
  console.log(grant.credentialId, grant.expiresAt, grant.isCaller)
  if (grant.type === 'remote') {
    console.log(grant.sessionId, grant.metadata, grant.grants)
  }
}

for await (const page of omsWallet.wallet.listAccessPages({ pageSize: 25 })) {
  console.log('Page:', page.grants)
}

// Or read one page at a time, passing the previous page's cursor to continue.
const firstPage = await omsWallet.wallet.listAccessPage({ pageSize: 25 })
const nextPage = firstPage.page?.cursor
  ? await omsWallet.wallet.listAccessPage({ pageSize: 25, cursor: firstPage.page.cursor })
  : undefined

await omsWallet.wallet.revokeAccess({ credentialId: grants[0].credentialId })
```

## Remote access (smart sessions)

The wallet owner can inspect a remote credential and authorize a bounded Ethereum session. The
authorization result (`walletId`, `sessionId`) is sent to the remote application, which uses it to
operate within the granted limits.

```typescript
const credentialId = 'remote-credential-id'
const metadata = await omsWallet.wallet.inspectRemoteCredential({ credentialId })

// Display `metadata` to the wallet owner and continue only after they approve.
console.log(metadata)

// After the owner approves:
const session = await omsWallet.wallet.authorizeRemoteAccess({
  credentialId,
  network: Networks.polygon,
  expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
  grants: [
    { kind: 'nativeTransfer', to: '0x1111111111111111111111111111111111111111', limit: 1_000_000_000_000_000n },
    { kind: 'erc20Transfer', token: '0x2222222222222222222222222222222222222222', limit: 10_000_000n, cumulative: true },
  ],
})

const sessionDetails = await omsWallet.wallet.getRemoteAccessSession({
  sessionId: session.sessionId,
})
const usage = await omsWallet.wallet.getRemoteAccessSessionUsage({
  sessionId: session.sessionId,
  network: Networks.polygon,
})

await omsWallet.wallet.revokeAccess({
  credentialId,
  sessionId: session.sessionId,
})
```

A wallet can have up to 100 active remote sessions by default. Beyond that, `authorizeRemoteAccess`
fails with `OMSWalletRequestError` (`OMS_REQUEST_FAILED`, status 409, `upstreamError.code` `'7208'`,
not retryable); revoke an existing session with `revokeAccess` and authorize again.

Grant kinds:

- `nativeTransfer`: native value up to `limit` in total, to the `to` recipients (one address or a
  list), or to anyone when `to` is omitted.
- `erc20Transfer`: `transfer` calls on `token` up to `limit` in total over the session; pass
  `cumulative: false` to apply `limit` to each call instead.
- `contractCall`: calls to `to` with the method `signature` pins, such as
  `transfer(address to,uint256 amount)`, whose `params` meet each constraint (`equal`, `notEqual`,
  `gte`, `lte`; `cumulative` sums a `uintN` parameter over the session).
- `typedDataSign`: EIP-712 signatures for the pinned `domain`, `types` and `primaryType`, whose
  message `fields` meet each constraint, up to `maxUses` in all and, with `window`, up to
  `window.maxUses` per window of `window.duration` seconds from `window.start`.

A grant kind this SDK version does not know is read back as `{ kind: 'unknown', wireKind }`;
`authorizeRemoteAccess` refuses it.

## Backend client

A backend uses `RemoteAccessClient` with its own persistent credential signer. Registration returns
the wallet service credential ID that the owner authorizes; it is distinct from the signer's public address.
The backend must store the owner's returned `walletId` and `sessionId` out of band.

```typescript
import {
  EthereumPrivateKeyCredentialSigner,
  Networks,
  RemoteAccessClient,
  feeOptionSelection,
} from '@polygonlabs/oms-wallet'
import { hexToBytes } from 'viem'

const signer = new EthereumPrivateKeyCredentialSigner(
  hexToBytes(process.env.RAC_PRIVATE_KEY as `0x${string}`),
)
const remoteAccess = new RemoteAccessClient({
  publishableKey: process.env.OMS_PUBLISHABLE_KEY!,
  credentialSigner: signer,
})

const registered = await remoteAccess.registerCredential({
  lifetimeSeconds: 7 * 24 * 60 * 60,
  metadata: {
    appName: 'Example admin',
    appUrl: 'https://admin.example',
    appLogoUrl: '',
    custom: {},
  },
})

// Send registered.credentialId to the owner, then receive and persist the
// walletId and sessionId returned by authorizeRemoteAccess.
// These reads are scoped by the backend credential: one RAC can only see
// sessions that owners authorized for that RAC.
const sessions = await remoteAccess.listSessions()
for await (const page of remoteAccess.listSessionPages({ pageSize: 25 })) {
  console.log(page.sessions)
}
const sessionDetails = await remoteAccess.getSession({ sessionId })
const usage = await remoteAccess.getSessionUsage({ sessionId, network: Networks.amoy })

const prepared = await remoteAccess.prepareTransaction({
  walletId,
  sessionId,
  network: Networks.amoy,
  to: '0x1111111111111111111111111111111111111111',
  value: 1_000_000_000_000_000n,
})

const feeOption = prepared.sponsored ? undefined : prepared.feeOptions[0]
if (!prepared.sponsored && !feeOption) throw new Error('No fee option available')

await remoteAccess.executeTransaction({
  txnId: prepared.txnId,
  feeOption: feeOption ? feeOptionSelection(feeOption, 0) : undefined,
})

const status = await remoteAccess.getTransactionStatus({ txnId: prepared.txnId })

// Under a typedDataSign grant: every signature counts against the grant's uses.
const signature = await remoteAccess.signTypedData({
  walletId,
  sessionId,
  network: Networks.amoy,
  typedData,
})
```

The signer must allocate strictly increasing nonces across concurrent backend instances. A
long-running single process can reuse `EthereumPrivateKeyCredentialSigner`; distributed runtimes
should wrap `CredentialSigner` with a shared atomic nonce store. The
[`examples/smart-session`](../../../examples/smart-session) Cloudflare example uses D1 for this.
