import { afterEach, describe, expect, it, vi } from 'vitest';
import { stringToHex } from 'viem';

import {
  type FeeOptionSelector,
  Networks,
  OMSWallet,
  OMSWalletSessionError,
  OMSWalletValidationError
} from '../src';
import { MemoryStorageManager } from '../src/storageManager';
import { FakeWaas } from './fixtures/fakeWaas.js';
import { MockSigner, holdSignerCheck, jsonResponse, quoteResponse } from './fixtures/helpers.js';
vi.mock('../src/attestedFetch', async (importOriginal) =>
  (await import('./fixtures/signInAttestation')).withoutSignInAttestation(importOriginal)
);

const otherAddress: `0x${string}` = '0x2222222222222222222222222222222222222222';
const reservedMessage = 'OMS Wallet reserved message: test key v1';
const publishableKey = 'pk_dev_sdbx_project_key';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** Signs in; the identity then owns a second wallet, `other-id`, to switch to. */
async function signedInOms(waas: FakeWaas, signer = new MockSigner()): Promise<OMSWallet> {
  const oms = new OMSWallet({
    publishableKey,
    storage: new MemoryStorageManager(),
    credentialSigner: signer
  });
  await oms.wallet.startEmailAuth({ email: 'user@example.com' });
  await oms.wallet.completeEmailAuth({ code: waas.sentCodes.get('user@example.com')! });
  waas.addWallet(waas.emailIdentity('user@example.com'), {
    id: 'other-id',
    address: otherAddress
  });
  return oms;
}

function quote(waas: FakeWaas, options: { sponsored?: boolean; feeOptions?: unknown[] } = {}) {
  waas.on('PrepareEthereumTransaction', () =>
    quoteResponse({
      feeOptions: options.feeOptions ?? [],
      sponsored: options.sponsored ?? true
    })
  );
  waas.on('Execute', () => jsonResponse({ status: 'pending' }));
}

async function switchActiveWallet(oms: OMSWallet): Promise<void> {
  await oms.wallet.useWallet({ walletId: 'other-id' });
}

describe('reserved messages', () => {
  it('refuses reserved messages in signMessage, as text or hex, without a request', async () => {
    const waas = new FakeWaas();
    waas.install();
    const oms = await signedInOms(waas);
    const before = waas.requests.length;

    for (const message of [
      reservedMessage,
      stringToHex(reservedMessage),
      `${stringToHex(reservedMessage)}ff` as const
    ]) {
      await expect(oms.wallet.signMessage({ network: Networks.polygon, message })).rejects.toThrow(
        OMSWalletValidationError
      );
    }
    expect(waas.requests).toHaveLength(before);
  });

  it('signs reserved messages through the extension context only', async () => {
    const waas = new FakeWaas();
    waas.install();
    const oms = await signedInOms(waas);
    const results: Promise<string>[] = [];
    oms.extend((_oms, context) => {
      results.push(
        context.signReservedMessage({ network: Networks.polygon, message: reservedMessage }),
        context.signReservedMessage({ network: Networks.polygon, message: 'hello' })
      );
      return {};
    });

    await expect(results[0]).resolves.toMatch(/^0x/);
    expect(waas.requestsOf('SignMessage')[0].body).toMatchObject({ message: reservedMessage });
    await expect(results[1]).rejects.toThrow(OMSWalletValidationError);
    expect(waas.requestsOf('SignMessage')).toHaveLength(1);
  });
});

describe('wallet binding', () => {
  it('fails, without a request, when another wallet becomes active while the call waits', async () => {
    const waas = new FakeWaas();
    waas.install();
    const signer = new MockSigner();
    const oms = await signedInOms(waas, signer);
    const wallet = oms.wallet;
    const originalWalletId = wallet.activeWallet!.id;
    const calls = [
      () => wallet.signMessage({ network: Networks.polygon, message: 'hello' }),
      () => wallet.signTypedData({ network: Networks.polygon, typedData: {} }),
      () => wallet.sendTransaction({ network: Networks.polygon, to: otherAddress, value: 1n })
    ];

    for (const call of calls) {
      const release = holdSignerCheck(signer);
      const pending = call();
      await switchActiveWallet(oms);
      const before = waas.requests.length;
      release();
      await expect(pending).rejects.toThrow(OMSWalletSessionError);
      await expect(pending).rejects.toThrow('Active wallet session changed');
      expect(waas.requests).toHaveLength(before);
      await wallet.useWallet({ walletId: originalWalletId });
    }
  });

  it('uses the arguments as they were when the call was made', async () => {
    const waas = new FakeWaas();
    waas.install();
    const oms = await signedInOms(waas);
    waas.fail('PrepareEthereumTransaction', 'InvalidRequest');
    const message = { network: Networks.polygon, message: 'ordinary' };
    const signing = oms.wallet.signMessage(message);
    message.message = reservedMessage;
    await signing;
    const transaction = { network: Networks.polygon, to: otherAddress, value: 1n };
    const sending = oms.wallet.sendTransaction(transaction);
    transaction.to = '0x3333333333333333333333333333333333333333';
    transaction.value = 2n;
    await sending.catch(() => undefined);

    expect(waas.requestsOf('SignMessage')[0].body).toMatchObject({ message: 'ordinary' });
    expect(waas.requestsOf('PrepareEthereumTransaction')[0].body).toMatchObject({
      to: otherAddress,
      value: '1'
    });
  });

  it('shows fee balances of the call wallet and stops before Execute after a switch', async () => {
    const waas = new FakeWaas();
    waas.install();
    const oms = await signedInOms(waas);
    const walletAddress = oms.wallet.activeWallet!.address;
    quote(waas, {
      sponsored: false,
      feeOptions: [
        {
          token: { network: '137', name: 'POL', symbol: 'POL', type: 'NATIVE' },
          value: '1',
          displayValue: '0.000000000000000001'
        }
      ]
    });
    waas.on('GetTokenBalancesDetails', () =>
      jsonResponse({
        page: { page: 0, pageSize: 40, more: false },
        nativeBalances: [],
        balances: []
      })
    );
    const network = { ...Networks.polygon };
    const selectFeeOption = vi.fn(
      (options: Parameters<FeeOptionSelector>[0]) => options[0]!.selection
    );

    await expect(
      oms.wallet.sendTransaction({
        network,
        to: otherAddress,
        value: 1n,
        selectFeeOption,
        onPrepared: async () => {
          await switchActiveWallet(oms);
          (network as { id: number }).id = Networks.mainnet.id;
        }
      })
    ).rejects.toThrow('Active wallet session changed');

    expect(waas.requestsOf('GetTokenBalancesDetails')[0].body).toMatchObject({
      chainIds: [137],
      filter: { accountAddresses: [walletAddress] }
    });
    expect(selectFeeOption).toHaveBeenCalledOnce();
    expect(waas.requestsOf('Execute')).toHaveLength(0);
  });
});

describe('onPrepared', () => {
  it('reports the transaction ID after Prepare and before Execute', async () => {
    const waas = new FakeWaas();
    waas.install();
    const oms = await signedInOms(waas);
    quote(waas);
    const seen: Array<{ txnId: string; methods: string[] }> = [];

    await oms.wallet.sendTransaction({
      network: Networks.polygon,
      to: otherAddress,
      value: 1n,
      waitForStatus: false,
      onPrepared: (txnId) => {
        seen.push({ txnId, methods: waas.methods() });
      }
    });

    expect(seen).toHaveLength(1);
    expect(seen[0].txnId).toBe('txn-1');
    expect(seen[0].methods).toContain('PrepareEthereumTransaction');
    expect(seen[0].methods).not.toContain('Execute');
    expect(waas.requestsOf('Execute')).toHaveLength(1);
  });

  it('stops the transaction before Execute when the callback throws', async () => {
    const waas = new FakeWaas();
    waas.install();
    const oms = await signedInOms(waas);
    quote(waas);

    await expect(
      oms.wallet.sendTransaction({
        network: Networks.polygon,
        to: otherAddress,
        value: 1n,
        onPrepared: () => {
          throw new Error('cannot persist');
        }
      })
    ).rejects.toThrow('cannot persist');
    expect(waas.requestsOf('Execute')).toHaveLength(0);
  });
});

describe('OMSWallet.extend', () => {
  const create = () => new OMSWallet({ publishableKey });

  it('returns an extended OMSWallet without changing the original', () => {
    const base = create();
    const extended = base.extend(() => ({ a: 1 }));

    expect(extended).toBeInstanceOf(OMSWallet);
    expect(extended.a).toBe(1);
    expect(extended.wallet).toBe(base.wallet);
    expect(extended.indexer).toBe(base.indexer);
    expect('a' in base).toBe(false);
  });

  it('adds several extensions in order, the same as chained calls', () => {
    const second = (inner: OMSWallet) => ({ b: (inner as OMSWallet & { a: number }).a + 1 });
    const base = create();

    for (const oms of [
      base.extend(() => ({ a: 1 }), second),
      base.extend(() => ({ a: 1 })).extend(second)
    ]) {
      expect(oms.a).toBe(1);
      expect(oms.b).toBe(2);
    }
  });

  it('refuses a repeated member, naming it, and an empty call', () => {
    const base = create();
    const extend = base.extend.bind(base) as (...extensions: unknown[]) => unknown;
    const repeated =
      '"a" is already added to this OMSWallet by an extension. Add each extension once.';

    expect(() =>
      extend(
        () => ({ a: 1 }),
        () => ({ a: 2 })
      )
    ).toThrow(repeated);
    const once = base.extend(() => ({ a: 1 }));
    expect(() => (once.extend as typeof extend)(() => ({ a: 1 }))).toThrow(repeated);
    expect(() => extend()).toThrow('Pass at least one OMSWallet extension');
    expect('a' in base).toBe(false);
  });

  it('refuses reserved and existing members', () => {
    const base = create().extend(() => ({ a: 1 }));

    for (const key of ['wallet', 'indexer', 'extend', 'a']) {
      expect(() => base.extend(() => ({ [key]: 1 }) as object)).toThrow(OMSWalletValidationError);
    }
    expect(() => base.extend(() => ({ toString: 1 }) as object)).toThrow(
      'An OMSWallet extension cannot replace "toString"'
    );
  });

  it('refuses class instances, whose prototype methods would be lost', () => {
    class Plugin {
      run() {
        return 1;
      }
    }
    expect(() => create().extend(() => new Plugin())).toThrow(
      'An OMSWallet extension must return a plain object, not a class instance'
    );
    const bare = Object.assign(Object.create(null) as object, { run: () => 1 });
    expect(
      create()
        .extend(() => bare)
        .run()
    ).toBe(1);
  });

  it('keeps getters as getters', () => {
    let count = 1;
    const oms = create().extend(() => ({
      get count() {
        return count;
      }
    }));
    count = 2;
    expect(oms.count).toBe(2);
  });
});
