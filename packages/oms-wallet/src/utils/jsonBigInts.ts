/**
 * Typed data as the JSON string WaaS reads with exact integers: bigints become decimal strings, and
 * a string is the caller's own JSON, sent as it is.
 */
export function typedDataJson(typedData: unknown): string {
  if (typeof typedData === 'string') return typedData;
  const json: string | undefined = JSON.stringify(typedData, (_key, value: unknown) =>
    typeof value === 'bigint' ? value.toString() : value
  );
  if (json === undefined) throw new Error('typedData is required');
  return json;
}
