/** Replaces every bigint in a JSON value with its decimal string. */
export function normalizeJsonBigInts<T>(value: T): T {
  return JSON.parse(
    JSON.stringify(value, (_key, nestedValue) => {
      return typeof nestedValue === 'bigint' ? nestedValue.toString() : nestedValue;
    })
  ) as T;
}
