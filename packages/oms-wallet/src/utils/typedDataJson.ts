/**
 * Typed data as the JSON string WaaS reads with exact integers: bigints become decimal strings, and
 * a string is the caller's own JSON, sent as it is. Throws for a number that JavaScript cannot hold
 * exactly or that JSON turns into `null`.
 */
export function typedDataJson(typedData: unknown): string {
  if (typeof typedData === 'string') return typedData;
  const json: string | undefined = JSON.stringify(typedData, (_key, value: unknown) => {
    if (typeof value === 'bigint') return value.toString();
    if (
      typeof value === 'number' &&
      (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value)))
    ) {
      throw new Error(
        'typedData numbers must be finite, and integers within Number.MAX_SAFE_INTEGER: ' +
          'pass a larger value as a bigint or a decimal string'
      );
    }
    return value;
  });
  if (json === undefined) throw new Error('typedData is required');
  return json;
}
