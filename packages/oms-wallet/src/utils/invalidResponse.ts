/** A list WaaS answers with; a response without it is not one of WaaS's. */
export function requireList<T>(value: T[] | undefined, name: string): T[] {
  if (!Array.isArray(value)) throw invalidResponseError(`Response is missing ${name}`);
  return value;
}

export function invalidResponseError(message: string): Error {
  const error = new Error(message);
  error.name = 'OMSWalletInvalidResponseError';
  return error;
}
