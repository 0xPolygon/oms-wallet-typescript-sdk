import type { SendTransactionParams, SendTransactionResponse } from '@polygonlabs/oms-wallet';

import {
  Networks,
  OMSWalletTransactionError,
  OMSWalletValidationError
} from '@polygonlabs/oms-wallet';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { useSendTransaction, type UseSendTransactionResult } from '../src/index.js';
import { alice, bob, deferred, fakeOMSWallet } from './fake.js';

afterEach(cleanup);

const transfer = { network: Networks.amoy, to: alice.address as `0x${string}`, value: 1n };
const executed: SendTransactionResponse = {
  txnId: 'txn-1',
  status: 'executed',
  txnHash: '0xhash',
  statusResolution: 'resolved'
};
const timedOut: SendTransactionResponse = {
  txnId: 'txn-1',
  status: 'pending',
  statusResolution: 'timed-out'
};

function setup() {
  const fake = fakeOMSWallet(alice);
  const hook = renderHook(() => useSendTransaction(), {
    wrapper: fake.wrapper,
    reactStrictMode: true
  });
  return { ...fake, ...hook };
}

describe('useSendTransaction', () => {
  it.each(['send', 'callContract'] as const)(
    '%s is pending with the txnId once prepared, then succeeded',
    async (method) => {
      const { result, wallet } = setup();
      const execution = deferred<SendTransactionResponse>();
      const run = async (params: Pick<SendTransactionParams, 'onPrepared'>) => {
        await params.onPrepared?.('txn-1');
        return execution.promise;
      };
      wallet.sendTransaction.mockImplementation(run);
      wallet.callContract.mockImplementation(run);
      const prepared: string[] = [];
      const onPrepared = (id: string) => void prepared.push(id);

      let sent!: Promise<SendTransactionResponse>;
      await act(async () => {
        sent =
          method === 'send'
            ? result.current.send({ ...transfer, onPrepared })
            : result.current.callContract({
                network: Networks.amoy,
                contractAddress: transfer.to,
                method: 'mint',
                onPrepared
              });
      });
      expect(result.current.state).toEqual({ status: 'pending', txnId: 'txn-1' });
      act(() => result.current.reset());
      expect(result.current.state.status).toBe('pending');

      await act(async () => {
        execution.resolve(executed);
        await sent;
      });
      expect(result.current.state).toEqual({
        status: 'succeeded',
        txnId: 'txn-1',
        txnHash: '0xhash'
      });
      expect(prepared).toEqual(['txn-1']);
      act(() => result.current.reset());
      expect(result.current.state).toEqual({ status: 'idle' });
    }
  );

  it('refuses a second transaction in the same tick', async () => {
    const { result, wallet } = setup();
    wallet.sendTransaction.mockResolvedValue(executed);

    await act(async () => {
      const first = result.current.send(transfer);
      const second = result.current.send(transfer);
      const third = result.current.callContract({
        network: Networks.amoy,
        contractAddress: transfer.to,
        method: 'mint'
      });
      await expect(second).rejects.toThrow('already being sent');
      await expect(third).rejects.toBeInstanceOf(OMSWalletValidationError);
      await first;
    });
    expect(wallet.sendTransaction).toHaveBeenCalledTimes(1);
    expect(wallet.callContract).not.toHaveBeenCalled();
    expect(result.current.state.status).toBe('succeeded');
  });

  it('is failed when nothing was submitted or it failed on chain', async () => {
    const { result, wallet } = setup();
    const error = new OMSWalletValidationError({
      code: 'OMS_FEE_OPTION_NOT_SELECTED',
      message: 'No fee option was selected. Nothing was sent.'
    });
    wallet.sendTransaction.mockRejectedValue(error);
    await act(() => expect(result.current.send(transfer)).rejects.toBe(error));
    expect(result.current.state).toEqual({ status: 'failed', error });

    const reverted = { ...executed, status: 'failed' };
    wallet.callContract.mockResolvedValue(reverted);
    await act(async () => {
      await result.current.callContract({
        network: Networks.amoy,
        contractAddress: transfer.to,
        method: 'mint'
      });
    });
    expect(result.current.state).toEqual({ status: 'failed', txnId: 'txn-1', response: reverted });
  });

  it.each([
    'OMS_TRANSACTION_EXECUTION_UNCONFIRMED',
    'OMS_TRANSACTION_STATUS_LOOKUP_FAILED'
  ] as const)('is unknown after %s, and check() reads without resending', async (code) => {
    const { result, wallet } = setup();
    const error = new OMSWalletTransactionError({ code, txnId: 'txn-1', message: code });
    wallet.sendTransaction.mockRejectedValue(error);
    await act(() => expect(result.current.send(transfer)).rejects.toBe(error));
    expect(result.current.state).toMatchObject({ status: 'unknown', txnId: 'txn-1', error });

    const lost = new OMSWalletTransactionError({ txnId: 'txn-1', message: 'offline' });
    wallet.getTransactionStatus.mockRejectedValueOnce(lost);
    const unknown = result.current.state as Extract<
      UseSendTransactionResult['state'],
      { status: 'unknown' }
    >;
    await act(() => expect(unknown.check()).rejects.toBe(lost));
    expect(result.current.state).toMatchObject({ status: 'unknown', error: lost });

    // The later answer arrives first; the earlier one must not undo it.
    const slow = deferred<unknown>();
    wallet.getTransactionStatus
      .mockReturnValueOnce(slow.promise)
      .mockResolvedValueOnce({ status: 'executed', txnHash: '0xhash' });
    await act(async () => {
      const first = unknown.check();
      await unknown.check();
      slow.resolve({ status: 'pending' });
      await first;
    });
    expect(result.current.state).toMatchObject({ status: 'succeeded', txnHash: '0xhash' });
    expect(wallet.sendTransaction).toHaveBeenCalledTimes(1);
  });

  it('is unknown when status polling timed out, and refuses to send until reset', async () => {
    const { result, wallet } = setup();
    wallet.sendTransaction.mockResolvedValue(timedOut);
    await act(async () => {
      await result.current.send(transfer);
    });
    expect(result.current.state).toMatchObject({ status: 'unknown', txnId: 'txn-1' });

    await act(() => expect(result.current.send(transfer)).rejects.toThrow('may still execute'));
    expect(wallet.sendTransaction).toHaveBeenCalledTimes(1);
    act(() => result.current.reset());
    await act(async () => {
      await result.current.send(transfer);
    });
    expect(wallet.sendTransaction).toHaveBeenCalledTimes(2);
  });

  it('shows a transaction only to the wallet that sent it', async () => {
    const { result, wallet, activate } = setup();
    const execution = deferred<SendTransactionResponse>();
    wallet.sendTransaction.mockReturnValue(execution.promise);
    let sent!: Promise<SendTransactionResponse>;
    act(() => {
      sent = result.current.send(transfer);
    });

    act(() => activate(bob));
    expect(result.current.state.status).toBe('pending');
    await act(async () => {
      execution.resolve(timedOut);
      await sent;
    });
    expect(result.current.state).toEqual({ status: 'idle' });
    act(() => activate(undefined));
    expect(result.current.state).toEqual({ status: 'idle' });

    act(() => activate(alice));
    expect(result.current.state.status).toBe('unknown');
  });

  it('keeps refusing after a remount, for each wallet, until the outcome is known', async () => {
    const { result, wallet, activate, wrapper, unmount } = setup();
    wallet.sendTransaction.mockResolvedValue({ ...timedOut, txnHash: '0xhash' });
    await act(async () => {
      await result.current.send(transfer);
    });
    // Another wallet may send, and does not release the first one.
    act(() => activate(bob));
    wallet.sendTransaction.mockResolvedValue(executed);
    await act(async () => {
      await result.current.send(transfer);
    });
    expect(result.current.state.status).toBe('succeeded');
    act(() => activate(alice));
    unmount();

    const { result: next } = renderHook(() => useSendTransaction(), {
      wrapper,
      reactStrictMode: true
    });
    expect(next.current.state).toMatchObject({
      status: 'unknown',
      txnId: 'txn-1',
      txnHash: '0xhash'
    });
    await act(() => expect(next.current.send(transfer)).rejects.toThrow('may still execute'));
    expect(wallet.sendTransaction).toHaveBeenCalledTimes(2);

    wallet.getTransactionStatus.mockResolvedValue({ status: 'executed', txnHash: '0xhash' });
    await act(async () => {
      if (next.current.state.status === 'unknown') await next.current.state.check();
    });
    expect(next.current.state.status).toBe('succeeded');
    await act(async () => {
      await next.current.send(transfer);
    });
    expect(wallet.sendTransaction).toHaveBeenCalledTimes(3);
  });

  it('refuses a send from another component, which does not show the transaction', async () => {
    const { result, wallet, wrapper } = setup();
    const other = renderHook(() => useSendTransaction(), { wrapper });
    const execution = deferred<SendTransactionResponse>();
    wallet.sendTransaction.mockReturnValue(execution.promise);
    let sent!: Promise<SendTransactionResponse>;
    act(() => {
      sent = result.current.send(transfer);
    });
    await act(() => expect(other.result.current.send(transfer)).rejects.toThrow('already being'));
    await act(async () => {
      execution.resolve(timedOut);
      await sent;
    });
    act(() => other.result.current.reset());
    await act(() => expect(other.result.current.send(transfer)).rejects.toThrow('may still'));
    expect(other.result.current.state).toEqual({ status: 'idle' });
    expect(result.current.state.status).toBe('unknown');
    expect(wallet.sendTransaction).toHaveBeenCalledTimes(1);
  });

  it('still answers the caller after unmount', async () => {
    const { result, wallet, unmount } = setup();
    const execution = deferred<SendTransactionResponse>();
    wallet.sendTransaction.mockReturnValue(execution.promise);
    const sent = result.current.send(transfer);

    unmount();
    execution.resolve(executed);
    await expect(sent).resolves.toBe(executed);
  });
});
