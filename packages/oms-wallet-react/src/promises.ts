import { OMSWalletValidationError } from '@polygonlabs/oms-wallet';

/** The error is also in the hook's state, so ignoring the promise is not an unhandled rejection. */
export function handled<T>(promise: Promise<T>): Promise<T> {
  promise.catch(() => {});
  return promise;
}

export function refused(message: string): Promise<never> {
  return handled(Promise.reject(new OMSWalletValidationError({ message })));
}
