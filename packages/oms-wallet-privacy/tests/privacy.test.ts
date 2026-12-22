import { afterEach, describe, expect, it, vi } from 'vitest';
import { zeroAddress, type Hex } from 'viem';

import { MemoryStorageManager, Networks, OMSWalletTransactionError } from '@polygonlabs/oms-wallet';

import { OMSWalletPrivacyError, type PrivacyProgressEvent } from '../src/index.js';
import { IDLE_TIMEOUT_MS, KEY_MESSAGE, SERVICE_TIMEOUT_MS } from '../src/session.js';
import {
  CONTRACTS,
  FakeBackend,
  FakeWallet,
  NETWORK,
  OTHER_WALLET,
  RECIPIENT,
  USDC,
  WALLET,
  approve,
  signAs,
  decodeApproval,
  feeOption,
  setup
} from './fixtures.js';

afterEach(() => {
  vi.useRealTimers();
});

async function rejection(promise: Promise<unknown>): Promise<OMSWalletPrivacyError> {
  const error = await promise.then(
    () => undefined,
    (reason: unknown) => reason
  );
  expect(error).toBeInstanceOf(OMSWalletPrivacyError);
  return error as OMSWalletPrivacyError;
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 5));
const sendQuote = (privacy: ReturnType<typeof setup>['privacy']) =>
  privacy.quotePrivateSend({ network: NETWORK, token: USDC, amount: 100n, to: RECIPIENT });

describe('setup', () => {
  it('derives keys from the reserved message, bound to the active wallet, once per wallet', async () => {
    const { privacy, signReservedMessage, createBackend } = setup();

    await privacy.getRecoverableBalances();
    await privacy.getRecoverableBalances();

    expect(signReservedMessage).toHaveBeenCalledTimes(1);
    expect(signReservedMessage).toHaveBeenCalledWith({
      network: Networks.polygon,
      message: KEY_MESSAGE
    });
    expect(createBackend).toHaveBeenCalledTimes(1);
  });

  it('stops when the derived keys differ from the ones seen before', async () => {
    const storage = new MemoryStorageManager();
    await setup({ storage }).privacy.getRecoverableBalances();

    const changed = new FakeBackend();
    changed.keyFingerprint = 'fingerprint-2';
    const { privacy } = setup({ storage, backends: [changed] });

    const error = await rejection(privacy.getRecoverableBalances());
    expect(error.code).toBe('OMS_PRIVACY_KEY_MISMATCH');
    expect(changed.destroyed).toBe(true);
    expect(changed.calls).not.toContain('recoverableBalances');
  });

  it('reports a failed setup to every operation queued behind it', async () => {
    const storage = new MemoryStorageManager();
    await setup({ storage }).privacy.getRecoverableBalances();
    const changed = new FakeBackend();
    changed.keyFingerprint = 'fingerprint-2';
    const { privacy } = setup({ storage, backends: [changed] });

    const errors = await Promise.all([
      rejection(privacy.getRecoverableBalances()),
      rejection(privacy.getRecoverableBalances())
    ]);

    expect(errors.map((error) => error.code)).toEqual([
      'OMS_PRIVACY_KEY_MISMATCH',
      'OMS_PRIVACY_KEY_MISMATCH'
    ]);
  });

  it('derives keys only from a wallet signature WaaS confirms', async () => {
    const { privacy, wallet, createBackend } = setup();
    wallet.signatureValid = false;

    const error = await rejection(privacy.getRecoverableBalances());

    expect(error.code).toBe('OMS_PRIVACY_KEY_MISMATCH');
    expect(createBackend).not.toHaveBeenCalled();
  });

  it("derives no keys from another wallet's signature", async () => {
    const { privacy, signReservedMessage, createBackend } = setup();
    signReservedMessage.mockImplementationOnce(async (params) =>
      signAs(OTHER_WALLET, params.message)
    );

    const error = await rejection(privacy.getRecoverableBalances());

    expect(error.code).toBe('OMS_PRIVACY_KEY_MISMATCH');
    expect(createBackend).not.toHaveBeenCalled();
  });

  it('requires an active Ethereum wallet', async () => {
    const { privacy, wallet } = setup();
    wallet.activeWallet = undefined;

    expect((await rejection(privacy.getRecoverableBalances())).code).toBe('OMS_PRIVACY_NO_WALLET');
  });

  it('tears the backend down when the wallet changes, and sets up again for the new one', async () => {
    const first = new FakeBackend();
    const second = new FakeBackend(OTHER_WALLET);
    const { privacy, wallet, createBackend } = setup({ backends: [first, second] });

    await privacy.getRecoverableBalances();
    wallet.switchTo(OTHER_WALLET);
    await vi.waitFor(() => expect(first.destroyed).toBe(true));
    expect(wallet.listenerCount).toBe(0);

    await privacy.getRecoverableBalances();
    expect(createBackend).toHaveBeenCalledTimes(2);
    expect(second.calls).toContain('recoverableBalances');
  });

  it('tears the backend down after being idle', async () => {
    vi.useFakeTimers();
    const { privacy, backend } = setup();

    await privacy.getRecoverableBalances();
    vi.advanceTimersByTime(IDLE_TIMEOUT_MS - 1);
    await Promise.resolve();
    expect(backend.destroyed).toBe(false);
    vi.advanceTimersByTime(1);
    await vi.waitFor(() => expect(backend.destroyed).toBe(true));
  });

  it('runs operations of one wallet one at a time', async () => {
    const { privacy, backend } = setup();
    const order: string[] = [];
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => (release = resolve));
    backend.recoverableBalances = async () => {
      order.push('balances:start');
      await blocked;
      order.push('balances:end');
      return [];
    };
    backend.quoteFee = async () => {
      order.push('quoteFee');
      return { fee: 1n, data: {} };
    };

    const balances = privacy.getRecoverableBalances();
    const quote = sendQuote(privacy);
    await vi.waitFor(() => expect(order).toEqual(['balances:start']));
    release();
    await Promise.all([balances, quote]);

    expect(order).toEqual(['balances:start', 'balances:end', 'quoteFee']);
  });
});

describe('wallet changes', () => {
  it('destroys the old backend once, after the running operation, when two are queued', async () => {
    const first = new FakeBackend();
    const { privacy, wallet } = setup({ backends: [first, new FakeBackend(OTHER_WALLET)] });
    const destroy = vi.spyOn(first, 'destroy');
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    first.recoverableBalances = async () => {
      await gate;
      return [];
    };
    const running = rejection(privacy.getRecoverableBalances());
    const queued = rejection(privacy.getRecoverableBalances());
    await tick();

    wallet.switchTo(OTHER_WALLET);
    await tick();
    expect(destroy).not.toHaveBeenCalled();
    release();

    expect((await running).code).toBe('OMS_PRIVACY_WALLET_CHANGED');
    expect((await queued).code).toBe('OMS_PRIVACY_WALLET_CHANGED');
    await vi.waitFor(() => expect(destroy).toHaveBeenCalledTimes(1));
    await privacy.getRecoverableBalances();
    expect(destroy).toHaveBeenCalledTimes(1);
  });

  it('signs nothing when the wallet changes before the operation runs', async () => {
    const { privacy, wallet, createBackend, signReservedMessage } = setup({
      backends: [new FakeBackend(), new FakeBackend(OTHER_WALLET)]
    });
    const pending = privacy.getRecoverableBalances();
    wallet.activeWallet = { ...wallet.activeWallet!, address: OTHER_WALLET };

    const error = await rejection(pending);

    expect(error.code).toBe('OMS_PRIVACY_WALLET_CHANGED');
    expect(signReservedMessage).not.toHaveBeenCalled();
    expect(createBackend).not.toHaveBeenCalled();
  });

  it('reports a wallet change before anything was prepared', async () => {
    const { privacy, wallet, backend } = setup();
    backend.allowance = 100n;
    const quote = await sendQuote(privacy);
    const calls = backend.privateSendCalls;
    backend.privateSendCalls = (total) => {
      wallet.activeWallet = { ...wallet.activeWallet!, address: OTHER_WALLET };
      return calls(total);
    };

    const error = await rejection(privacy.privateSend(quote));

    expect(error).toMatchObject({ code: 'OMS_PRIVACY_WALLET_CHANGED', txnIds: [] });
    expect(wallet.sent).toHaveLength(0);
  });

  it.each(['signs out', 'switches away and back'] as const)(
    'stops recover when the wallet %s before submission',
    async (change) => {
      const { privacy, wallet, backend } = setup();
      backend.recoverableList = [{ chainId: NETWORK.id, token: USDC, amount: 50n }];
      backend.beforeSubmitDelay = async () => {
        if (change === 'signs out') {
          wallet.activeWallet = undefined;
        } else {
          wallet.switchTo(OTHER_WALLET);
          wallet.switchTo(WALLET);
        }
      };

      const error = await rejection(privacy.recover({ network: NETWORK, token: USDC }));

      expect(error.code).toBe('OMS_PRIVACY_WALLET_CHANGED');
      expect(backend.recoveredTo).toBeUndefined();
    }
  );

  it('does not start an operation for a wallet while one from before a switch away and back still runs', async () => {
    const { privacy, wallet, backend } = setup();
    backend.recoverableList = [{ chainId: NETWORK.id, token: USDC, amount: 50n }];
    const order: string[] = [];
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => (release = resolve));
    backend.beforeSubmitDelay = async () => {
      order.push('recover:waiting');
      await blocked;
      order.push('recover:end');
    };

    const recovering = rejection(privacy.recover({ network: NETWORK, token: USDC }));
    await vi.waitFor(() => expect(order).toEqual(['recover:waiting']));
    wallet.switchTo(OTHER_WALLET);
    wallet.switchTo(WALLET);
    const balances = privacy.getRecoverableBalances().then(() => order.push('balances'));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(order).toEqual(['recover:waiting']);

    release();
    expect((await recovering).code).toBe('OMS_PRIVACY_WALLET_CHANGED');
    await balances;
    expect(order).toEqual(['recover:waiting', 'recover:end', 'balances']);
  });

  it('returns no balances or quotes for a wallet that is no longer active', async () => {
    const { privacy, backend, wallet } = setup();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    backend.recoverableBalances = async () => {
      await gate;
      return [{ chainId: NETWORK.id, token: USDC, amount: 7n }];
    };
    backend.quoteFee = async () => {
      await gate;
      return { fee: 1n, data: {} };
    };

    const balances = rejection(privacy.getRecoverableBalances());
    const quote = rejection(sendQuote(privacy));
    await tick();
    wallet.switchTo(OTHER_WALLET);
    wallet.switchTo(WALLET);
    release();
    expect((await balances).code).toBe('OMS_PRIVACY_WALLET_CHANGED');
    expect((await quote).code).toBe('OMS_PRIVACY_WALLET_CHANGED');
  });
});

describe('quotes', () => {
  it.each([
    {
      input: 'an unsupported network',
      override: { network: Networks.optimism },
      code: 'OMS_PRIVACY_UNSUPPORTED_NETWORK'
    },
    { input: 'a zero amount', override: { amount: 0n }, code: 'OMS_PRIVACY_INVALID_PARAMS' },
    {
      input: 'a malformed recipient',
      override: { to: '0x12' as never },
      code: 'OMS_PRIVACY_INVALID_PARAMS'
    }
  ])('rejects $input', async ({ override, code }) => {
    const { privacy } = setup();
    const params = { network: NETWORK, token: USDC, amount: 1n, to: RECIPIENT, ...override };

    expect((await rejection(privacy.quotePrivateSend(params))).code).toBe(code);
  });

  it('refuses a token or recipient with a wrong checksum', async () => {
    const { privacy } = setup();
    const bad = '0x5AAeb6053F3E94C9b9A09f33669435E7Ef1BeAed';
    const params = { network: NETWORK, token: USDC, amount: 1n, to: RECIPIENT };

    for (const [field, refusal] of [
      ['to', privacy.quotePrivateSend({ ...params, to: bad })],
      ['token', privacy.quotePrivateSend({ ...params, token: bad })],
      ['token', privacy.recover({ network: NETWORK, token: bad })]
    ] as const) {
      const error = await rejection(refusal);
      expect(error.code).toBe('OMS_PRIVACY_INVALID_PARAMS');
      expect(error.message).toContain(`${field} is not a valid address: the checksum of`);
    }
  });

  it('refuses the zero address as a recipient', async () => {
    const { privacy } = setup();
    const quote = privacy.quotePrivateSend({
      network: NETWORK,
      token: USDC,
      amount: 1n,
      to: zeroAddress
    });
    expect((await rejection(quote)).code).toBe('OMS_PRIVACY_INVALID_PARAMS');
  });

  it('returns frozen quotes with the fee and total', async () => {
    const { privacy } = setup();

    const quote = await sendQuote(privacy);

    expect(quote).toMatchObject({
      kind: 'privateSend',
      amount: 100n,
      fee: 7n,
      total: 107n,
      to: RECIPIENT
    });
    expect(Object.isFrozen(quote)).toBe(true);
    expect(Date.parse(quote.expiresAt)).toBeGreaterThan(Date.now());
    expect(Object.keys(quote).sort()).toEqual([
      'amount',
      'expiresAt',
      'fee',
      'kind',
      'network',
      'to',
      'token',
      'total'
    ]);
  });

  it('binds a quote to the inputs at the call and the package’s own network', async () => {
    const { privacy, backend } = setup();
    const quotedFor: bigint[] = [];
    backend.quoteFee = async (params: { amount: bigint }) => {
      quotedFor.push(params.amount);
      await tick();
      return { fee: 1n, data: {} };
    };
    const network = { ...Networks.polygon };
    const params = { network, token: USDC, amount: 100n, to: RECIPIENT };
    const pending = privacy.quotePrivateSend(params);
    params.amount = 1000n;
    (network as { id: number }).id = Networks.base.id;
    const quote = await pending;

    expect(quotedFor).toEqual([100n]);
    expect(quote.amount).toBe(100n);
    expect(quote.network).toBe(Networks.polygon);
  });

  it('accepts a quote once, only before it expires, and only for its wallet', async () => {
    const { privacy, wallet } = setup({
      backends: [new FakeBackend(), new FakeBackend(OTHER_WALLET)]
    });
    const quote = await sendQuote(privacy);

    await privacy.privateSend(quote);
    expect((await rejection(privacy.privateSend(quote))).code).toBe('OMS_PRIVACY_QUOTE_INVALID');

    vi.useFakeTimers({ toFake: ['Date'] });
    const expiring = await sendQuote(privacy);
    vi.setSystemTime(Date.parse(expiring.expiresAt));
    expect((await rejection(privacy.privateSend(expiring))).code).toBe('OMS_PRIVACY_QUOTE_INVALID');
    vi.useRealTimers();

    const forFirst = await sendQuote(privacy);
    wallet.activeWallet = { ...wallet.activeWallet!, address: OTHER_WALLET };
    expect((await rejection(privacy.privateSend(forFirst))).code).toBe('OMS_PRIVACY_QUOTE_INVALID');
  });

  it('rejects objects that are not quotes from this package', async () => {
    const { privacy } = setup();
    const quote = await sendQuote(privacy);

    expect((await rejection(privacy.privateSend({ ...quote }))).code).toBe(
      'OMS_PRIVACY_INVALID_PARAMS'
    );
  });
});

describe('deposit transactions', () => {
  it('pays the network fee in the moved token by default and stops when it cannot', async () => {
    const { privacy, wallet } = setup();
    wallet.feeOptions = [feeOption(USDC, 10n, 107n), feeOption(zeroAddress, 5n, 10n ** 18n)];

    const error = await rejection(privacy.privateSend(await sendQuote(privacy)));

    expect(error.code).toBe('OMS_PRIVACY_NETWORK_FEE');
    expect(error.stage).toBe('approve');
  });

  it('enforces maxNetworkFee and accepts a custom fee selector', async () => {
    const { privacy, wallet } = setup();

    const tooHigh = await rejection(
      privacy.privateSend(await sendQuote(privacy), { maxNetworkFee: 9n })
    );
    expect(tooHigh.code).toBe('OMS_PRIVACY_NETWORK_FEE');

    wallet.sent.length = 0;
    const result = await privacy.privateSend(await sendQuote(privacy), {
      maxNetworkFee: 9n,
      selectFeeOption: (options) => options[1]!.selection
    });
    expect(result.transactions[0]!.networkFee).toEqual({ token: zeroAddress, amount: 5n });
    expect(wallet.sent).toHaveLength(2);
  });

  it('reports a failed deposit with every transaction ID', async () => {
    const { privacy, wallet } = setup();
    wallet.outcome = (index) => (index === 1 ? { status: 'failed', txnHash: undefined } : {});

    const error = await rejection(privacy.privateSend(await sendQuote(privacy)));

    expect(error).toMatchObject({
      code: 'OMS_PRIVACY_TRANSACTION_FAILED',
      stage: 'deposit',
      txnIds: ['txn-1', 'txn-2']
    });
  });

  it('keeps a wallet error as cause when the outcome is unknown', async () => {
    const { privacy, wallet } = setup();
    const walletError = new OMSWalletTransactionError({
      code: 'OMS_TRANSACTION_EXECUTION_UNCONFIRMED',
      message: 'unconfirmed',
      txnId: 'txn-1'
    });
    wallet.outcome = () => walletError;

    const error = await rejection(privacy.privateSend(await sendQuote(privacy)));

    expect(error).toMatchObject({ code: 'OMS_PRIVACY_TRANSACTION_FAILED', txnIds: ['txn-1'] });
    expect(error.cause).toBe(walletError);
  });

  it('waits for an async onProgress before executing a prepared transaction', async () => {
    const { privacy, wallet } = setup();
    const order: string[] = [];
    wallet.outcome = (index) => {
      order.push(`execute ${index + 1}`);
      return {};
    };

    await privacy.privateSend(await sendQuote(privacy), {
      onProgress: async (event) => {
        if (event.state !== 'prepared') return;
        await new Promise((resolve) => setTimeout(resolve, 5));
        order.push(`saved ${event.txnId}`);
      }
    });

    expect(order).toEqual(['saved txn-1', 'execute 1', 'saved txn-2', 'execute 2']);
  });

  it('does not execute when onProgress rejects for a prepared transaction', async () => {
    const { privacy, wallet } = setup();
    const executed: number[] = [];
    wallet.outcome = (index) => {
      executed.push(index);
      return {};
    };

    const error = await rejection(
      privacy.privateSend(await sendQuote(privacy), {
        onProgress: async (event) => {
          if (event.state === 'prepared') throw new Error('IndexedDB is full');
        }
      })
    );

    expect(error).toMatchObject({ code: 'OMS_PRIVACY_TRANSACTION_FAILED', txnIds: ['txn-1'] });
    expect(error.message).toContain('not executed');
    expect(executed).toEqual([]);
  });
});

describe('privateSend', () => {
  it('sends the approval and deposit through the guard and returns the delivery', async () => {
    const { privacy, wallet } = setup();
    const events: PrivacyProgressEvent[] = [];
    const quote = await sendQuote(privacy);

    const result = await privacy.privateSend(quote, {
      waitForDelivery: true,
      onProgress: (e) => {
        events.push(e);
      }
    });

    expect(result.deliveryId).toBe('delivery-1');
    expect(result.delivery?.status).toBe('delivered');
    expect(result.transactions.map((transaction) => transaction.step)).toEqual([
      'approve',
      'deposit'
    ]);
    expect(decodeApproval(wallet.sent[0]!.params.data as `0x${string}`)).toEqual({
      spender: CONTRACTS.sendSpender,
      amount: 107n
    });
    expect(events.slice(-2).map((event) => `${event.step}:${event.state}`)).toEqual([
      'delivery:pending',
      'delivery:delivered'
    ]);
  });

  it('resets an allowance above the total before the backend runs', async () => {
    const { privacy, wallet, backend } = setup();
    backend.allowance = 10_000n;
    backend.privateSendCalls = () => [
      { to: CONTRACTS.pool, data: `${CONTRACTS.depositSelector}00`, value: 0n }
    ];

    await privacy.privateSend(await sendQuote(privacy));

    expect(decodeApproval(wallet.sent[0]!.params.data as `0x${string}`)).toEqual({
      spender: CONTRACTS.sendSpender,
      amount: 0n
    });
    expect(wallet.sent).toHaveLength(2);
  });

  it('refuses an approval above the quoted total even when the backend hides the error', async () => {
    const { privacy, wallet, backend } = setup();
    backend.privateSendCalls = (total) => [approve(USDC, CONTRACTS.sendSpender, total + 1n)];

    const error = await rejection(privacy.privateSend(await sendQuote(privacy)));

    expect(error.code).toBe('OMS_PRIVACY_UNAUTHORIZED_TRANSACTION');
    expect(wallet.sent).toHaveLength(0);
  });

  it('refuses a wallet transaction the provider requests while another one runs', async () => {
    const { privacy, backend, wallet } = setup();
    let overlapping: PromiseSettledResult<unknown>[] = [];
    backend.privateSend = async (params, send) => {
      const [approveCall] = backend.privateSendCalls(params.amount + backend.fee);
      overlapping = await Promise.allSettled([send(approveCall!), send(approveCall!)]);
      throw new Error('provider failure');
    };

    const error = await rejection(privacy.privateSend(await sendQuote(privacy)));

    expect(overlapping.map((result) => result.status)).toEqual(['fulfilled', 'rejected']);
    expect(error).toMatchObject({
      code: 'OMS_PRIVACY_UNAUTHORIZED_TRANSACTION',
      txnIds: ['txn-1']
    });
    expect(wallet.sent).toHaveLength(1);
  });

  it('reports the deposit when the provider fails while the deposit is still running', async () => {
    const { privacy, backend, wallet } = setup();
    // The provider starts the deposit and its delivery proofs together; the proofs fail first.
    backend.privateSend = async (params, send) => {
      const [approveCall, depositCall] = backend.privateSendCalls(params.amount + backend.fee);
      await send(approveCall!);
      void send(depositCall!).catch(() => {});
      throw new Error('relayer not available');
    };
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const send = wallet.sendTransaction.getMockImplementation()!;
    wallet.sendTransaction.mockImplementation(async (params) => {
      if (wallet.sent.length === 1) await gate;
      return send(params);
    });
    const pending = rejection(privacy.privateSend(await sendQuote(privacy)));
    await tick();
    release();

    const error = await pending;
    expect(error).toMatchObject({
      code: 'OMS_PRIVACY_SERVICE_ERROR',
      stage: 'delivery',
      txnIds: ['txn-1', 'txn-2']
    });
    expect(error.message).toContain('Do not send it again');
  });

  it('starts no deposit once the provider has failed', async () => {
    const { privacy, backend, wallet } = setup();
    backend.privateSend = async (params, send) => {
      const calls = backend.privateSendCalls(params.amount + backend.fee);
      void (async () => {
        for (const call of calls) await send(call);
      })().catch(() => {});
      throw new Error('relayer not available');
    };

    const error = await rejection(privacy.privateSend(await sendQuote(privacy)));
    await tick();
    // The provider's next request, the deposit, came after the operation ended and was refused.
    expect(error).toMatchObject({
      code: 'OMS_PRIVACY_SERVICE_ERROR',
      stage: 'deposit',
      txnIds: ['txn-1']
    });
    expect(wallet.sent.map((sent) => decodeApproval(sent.params.data as Hex).amount)).toEqual([
      100n + backend.fee
    ]);
  });

  it('reports every transaction the run created, even ones that started after the failure', async () => {
    const { privacy, backend, wallet } = setup();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const send = wallet.sendTransaction.getMockImplementation()!;
    wallet.sendTransaction.mockImplementation(async (params) => {
      await gate;
      return send(params);
    });
    backend.privateSend = async (params, sendCall) => {
      const [, deposit] = backend.privateSendCalls(params.amount + backend.fee);
      void sendCall(deposit!).catch(() => {});
      await sendCall(deposit!);
      return { deliveryId: 'unreachable' };
    };

    const pending = rejection(
      privacy.privateSend(
        await privacy.quotePrivateSend({ network: NETWORK, token: USDC, amount: 1n, to: RECIPIENT })
      )
    );
    await tick();
    release();

    expect(await pending).toMatchObject({
      code: 'OMS_PRIVACY_UNAUTHORIZED_TRANSACTION',
      txnIds: ['txn-1']
    });
  });

  it('says the delivery may still happen when scheduling is unconfirmed after the deposit, without backend text', async () => {
    const { privacy, backend } = setup();
    backend.failWith.schedule = new Error('x');

    const error = await rejection(privacy.privateSend(await sendQuote(privacy)));

    expect(error).toMatchObject({
      code: 'OMS_PRIVACY_SERVICE_ERROR',
      stage: 'delivery',
      txnIds: ['txn-1', 'txn-2']
    });
    expect(error.message).toContain('may still happen. Do not send it again.');
    expect(error.message).toContain('recover()');
    expect(error.deliveryId).toBeUndefined();
    expect(error.message).not.toContain('provider');
    expect(error.cause).toBeUndefined();
  });

  it('refuses invalid delivery polling before sending anything', async () => {
    const { privacy, wallet } = setup();
    for (const deliveryPolling of [{ timeoutMs: Number.NaN }, { intervalMs: 0 }]) {
      const error = await rejection(
        privacy.privateSend(await sendQuote(privacy), { waitForDelivery: true, deliveryPolling })
      );
      expect(error.code).toBe('OMS_PRIVACY_INVALID_PARAMS');
    }
    expect(wallet.sent).toHaveLength(0);
  });
});

describe('delivery', () => {
  it('reports a failed delivery with its ID', async () => {
    const { privacy, backend } = setup();
    backend.deliveryStatuses = ['pending', 'failed'];

    const error = await rejection(
      privacy.privateSend(await sendQuote(privacy), {
        waitForDelivery: true,
        deliveryPolling: { intervalMs: 1 }
      })
    );

    expect(error).toMatchObject({ code: 'OMS_PRIVACY_DELIVERY_FAILED', deliveryId: 'delivery-1' });
  });

  it('keeps the delivery ID when a status read fails after scheduling', async () => {
    const { privacy, backend } = setup();
    backend.deliveryStatus = async () => {
      throw new Error('status service down');
    };

    const error = await rejection(
      privacy.privateSend(await sendQuote(privacy), {
        waitForDelivery: true,
        deliveryPolling: { intervalMs: 1 }
      })
    );

    expect(error).toMatchObject({
      code: 'OMS_PRIVACY_SERVICE_ERROR',
      stage: 'delivery',
      deliveryId: 'delivery-1',
      txnIds: ['txn-1', 'txn-2']
    });
    expect(error.message).toContain('Do not send it again');
  });

  it.each([
    ['stays pending', () => Promise.resolve({ status: 'pending' as const })],
    ['never answers', () => new Promise<never>(() => {})]
  ])(
    'times out waiting for a delivery that %s, keeping the delivery ID',
    async (_label, deliveryStatus) => {
      const { privacy, backend } = setup();
      backend.deliveryStatus = deliveryStatus;

      const error = await rejection(
        privacy.privateSend(await sendQuote(privacy), {
          waitForDelivery: true,
          deliveryPolling: { intervalMs: 1, timeoutMs: 20 }
        })
      );

      expect(error).toMatchObject({
        code: 'OMS_PRIVACY_DELIVERY_TIMEOUT',
        deliveryId: 'delivery-1',
        txnIds: ['txn-1', 'txn-2']
      });
    }
  );
});

describe('delivery polling beyond the timer range', () => {
  it('waits for a status read that takes a while with a huge timeoutMs', async () => {
    const { privacy, backend } = setup();
    backend.deliveryStatus = async () => {
      await tick();
      return { status: 'delivered' };
    };

    await expect(
      privacy.privateSend(await sendQuote(privacy), {
        waitForDelivery: true,
        deliveryPolling: { timeoutMs: Number.MAX_SAFE_INTEGER }
      })
    ).resolves.toMatchObject({ delivery: { status: 'delivered' } });
  });

  it('does not poll in a busy loop with a huge intervalMs', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { privacy, backend } = setup();
    const read = vi.fn(async () => ({ status: 'pending' as const }));
    backend.deliveryStatus = read;
    const quote = await sendQuote(privacy);

    void privacy
      .privateSend(quote, {
        waitForDelivery: true,
        deliveryPolling: { intervalMs: 2 ** 40, timeoutMs: Number.MAX_SAFE_INTEGER }
      })
      .catch(() => {});
    await vi.advanceTimersByTimeAsync(1_000);

    expect(read).toHaveBeenCalledTimes(1);
  });
});

describe('recover and recoverable balances', () => {
  it.each(['before', 'after'] as const)(
    'says whether a failed recover may have been submitted (service fails %s taking it), without its text',
    async (when) => {
      const { privacy, backend } = setup();
      backend.recoverableList = [{ chainId: NETWORK.id, token: USDC, amount: 50n }];
      const submit = backend.recover.bind(backend);
      backend.recover = async (params) => {
        if (when === 'before') throw new Error('provider relayer 500: internal detail');
        await submit(params);
        throw new Error('provider relayer 500: internal detail');
      };

      const error = await rejection(privacy.recover({ network: NETWORK, token: USDC }));

      expect(error).toMatchObject({
        code: 'OMS_PRIVACY_SERVICE_ERROR',
        txnIds: [],
        message:
          when === 'before'
            ? 'The privacy service failed before the withdrawal was submitted.'
            : expect.stringContaining('may have been submitted')
      });
      expect(error.message).not.toContain('provider');
      expect(error.cause).toBeUndefined();
    }
  );

  it('recovers only to the own wallet, and only when there is something to recover', async () => {
    const { privacy, backend } = setup();

    expect((await rejection(privacy.recover({ network: NETWORK, token: USDC }))).code).toBe(
      'OMS_PRIVACY_NOTHING_TO_RECOVER'
    );

    backend.recoverableList = [{ chainId: NETWORK.id, token: USDC, amount: 50n }];
    const result = await privacy.recover({ network: NETWORK, token: USDC });
    expect(result.txnHashes).toHaveLength(1);
    expect(backend.recoveredTo).toBe(WALLET);
  });

  it('sums recoverable balances per token', async () => {
    const { privacy, backend } = setup();
    backend.recoverableList = [
      { chainId: NETWORK.id, token: USDC, amount: 5n },
      { chainId: NETWORK.id, token: USDC, amount: 2n },
      { chainId: Networks.base.id, token: zeroAddress, amount: 3n }
    ];

    const balances = await privacy.getRecoverableBalances();

    expect(balances).toEqual([
      { network: NETWORK, token: USDC, amount: 7n },
      { network: Networks.base, token: zeroAddress, amount: 3n }
    ]);
    expect(Object.isFrozen(balances[0])).toBe(true);
  });
});

describe('guest sessions', () => {
  it('refuses every operation and derives no keys for a guest', async () => {
    const { privacy, wallet, signReservedMessage } = setup();
    wallet.session = { auth: { type: 'guest' } };

    for (const call of [
      () => privacy.getRecoverableBalances(),
      () => sendQuote(privacy),
      () => privacy.recover({ network: NETWORK, token: USDC })
    ]) {
      expect((await rejection(call())).code).toBe('OMS_PRIVACY_GUEST_SESSION');
    }
    expect(signReservedMessage).not.toHaveBeenCalled();
  });

  it('closes the keys when the session becomes a guest one on the same address', async () => {
    const { privacy, wallet, backend } = setup();
    await privacy.getRecoverableBalances();

    wallet.session = { auth: { type: 'guest' } };
    wallet.emit({ reason: 'signedIn', activeWallet: wallet.activeWallet, session: wallet.session });

    await vi.waitFor(() => expect(backend.destroyed).toBe(true));
  });
});

describe('delivery status', () => {
  it('is not held up by an operation on the keys', async () => {
    const { privacy, backend } = setup();
    backend.recoverableBalances = () => new Promise(() => {});
    void privacy.getRecoverableBalances();

    await expect(privacy.getDeliveryStatus({ deliveryId: 'delivery-1' })).resolves.toMatchObject({
      status: 'delivered'
    });
  });

  it.each([
    ['signed out', (wallet: FakeWallet) => wallet.switchTo(undefined)],
    ['a guest', (wallet: FakeWallet) => (wallet.session = { auth: { type: 'guest' } })]
  ])('is read when %s, with no wallet signature and no keys', async (_state, change) => {
    const { privacy, wallet, signReservedMessage, createBackend } = setup();
    change(wallet);

    await expect(privacy.getDeliveryStatus({ deliveryId: 'delivery-1' })).resolves.toMatchObject({
      status: 'delivered'
    });
    expect(signReservedMessage).not.toHaveBeenCalled();
    expect(createBackend).not.toHaveBeenCalled();
  });
});

describe('service time limits', () => {
  it.each([
    { read: 'recoverable balance', stall: 'recoverableBalances' as const },
    { read: 'delivery status', stall: 'deliveryStatus' as const }
  ])('fails a $read read that never settles and frees the queue', async ({ stall }) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const { privacy, backend } = setup();
      const balances = backend.recoverableBalances.bind(backend);
      backend[stall] = () => new Promise<never>(() => {});

      const stalled = rejection(
        stall === 'deliveryStatus'
          ? privacy.getDeliveryStatus({ deliveryId: 'd1' })
          : privacy.getRecoverableBalances()
      );
      await vi.advanceTimersByTimeAsync(SERVICE_TIMEOUT_MS);
      expect(await stalled).toMatchObject({
        code: 'OMS_PRIVACY_SERVICE_ERROR',
        message: 'The privacy service did not answer in time.'
      });
      backend.recoverableBalances = balances;
      await expect(privacy.getRecoverableBalances()).resolves.toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('fails a setup that does not finish in time, starts over next call, and destroys a late backend', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      // `late` is never handed out by the fixture; the next setup gets `fresh`.
      const late = new FakeBackend();
      const fresh = new FakeBackend();
      const { privacy, createBackend, created } = setup({ backends: [fresh] });
      let resolveLate!: (backend: FakeBackend) => void;
      const original = createBackend.getMockImplementation()!;
      createBackend.mockImplementationOnce(
        () => new Promise<FakeBackend>((resolve) => (resolveLate = resolve)) as never
      );

      const stalled = rejection(privacy.getRecoverableBalances());
      await vi.advanceTimersByTimeAsync(SERVICE_TIMEOUT_MS);
      expect(await stalled).toMatchObject({
        code: 'OMS_PRIVACY_SERVICE_ERROR',
        stage: 'setup',
        message: 'The privacy service did not answer in time.'
      });

      createBackend.mockImplementation(original);
      await expect(privacy.getRecoverableBalances()).resolves.toEqual([]);
      expect(createBackend).toHaveBeenCalledTimes(2);
      expect(created).toEqual([fresh]);

      resolveLate(late);
      await vi.advanceTimersByTimeAsync(0);
      expect(late.destroyed).toBe(true);
      expect(fresh.destroyed).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});
