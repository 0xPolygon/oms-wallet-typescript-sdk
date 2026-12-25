import { OMSWalletRequestError } from '@polygonlabs/oms-wallet';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { useEmailSignIn } from '../src/index.js';
import { deferred, fakeOMSWallet } from './fake.js';

afterEach(cleanup);

const email = { email: 'a@example.com' };

async function atCodeStep() {
  const fake = fakeOMSWallet();
  const hook = renderHook(() => useEmailSignIn(), {
    wrapper: fake.wrapper,
    reactStrictMode: true
  });
  await act(() => hook.result.current.start(email));
  return { ...fake, ...hook };
}

describe('useEmailSignIn', () => {
  it('goes from email to code and back once signed in', async () => {
    const { result } = await atCodeStep();
    expect(result.current.step).toBe('code');

    await act(async () => {
      await result.current.complete({ code: '123456' });
    });
    expect(result.current).toMatchObject({ step: 'email', isPending: false, error: undefined });
  });

  it.each([
    ['OMS_CODE_INCORRECT', 'code'],
    ['OMS_CODE_EXPIRED', 'email']
  ] as const)('after %s is at the %s step', async (code, step) => {
    const { result, wallet } = await atCodeStep();
    const error = new OMSWalletRequestError({ code, message: code });
    wallet.completeEmailAuth.mockRejectedValue(error);

    await act(() => expect(result.current.complete({ code: '000000' })).rejects.toBe(error));
    expect(result.current).toMatchObject({ step, error, isPending: false });
  });

  it('refuses a second request in the same tick', async () => {
    const { result, wallet } = await atCodeStep();

    await act(async () => {
      const first = result.current.complete({ code: '123456' });
      await expect(result.current.complete({ code: '123456' })).rejects.toThrow(
        'already in progress'
      );
      await first;
    });
    expect(wallet.completeEmailAuth).toHaveBeenCalledTimes(1);
    expect(result.current.error).toBeUndefined();
  });

  it('ignores the answer to a request that was reset', async () => {
    const { result, wallet } = await atCodeStep();
    const resend = deferred<void>();
    wallet.startEmailAuth.mockReturnValue(resend.promise);

    let pending!: Promise<void>;
    act(() => {
      pending = result.current.start(email);
    });
    expect(result.current.isPending).toBe(true);
    act(() => result.current.reset());
    await act(async () => {
      resend.resolve();
      await pending;
    });
    expect(result.current).toMatchObject({ step: 'email', isPending: false });
  });
});
