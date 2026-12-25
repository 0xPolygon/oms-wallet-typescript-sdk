// Readers of untrusted response values. Each throws a `TypeError` naming the field it rejects.

export type Decode<T> = (value: unknown, path: string) => T;

/** How one property is read: from the response key of the same name, or from `[key, decode]`. */
type Field<T> = Decode<T> | readonly [key: string, decode: Decode<T>];

/**
 * One reader for every property of `T`, so a property added to a public type does not compile until
 * it is read. A property declared `?: undefined` is never read.
 */
type Fields<T> = {
  [K in keyof Required<T> as Required<T>[K] extends never ? never : K]: Field<T[K & keyof T]>;
};

export function record(value: unknown, path: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TypeError(`${path} must be an object`);
  }
  return value as Record<string, unknown>;
}

export function string(value: unknown, path: string): string {
  if (typeof value !== 'string') {
    throw new TypeError(`${path} must be a string`);
  }
  return value;
}

export function number(value: unknown, path: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new TypeError(`${path} must be a finite number`);
  }
  return value;
}

export function boolean(value: unknown, path: string): boolean {
  if (typeof value !== 'boolean') {
    throw new TypeError(`${path} must be a boolean`);
  }
  return value;
}

export function oneOf<const Value extends string>(...allowed: Value[]): Decode<Value> {
  return (value, path) => {
    const text = string(value, path);
    if (!allowed.includes(text as Value)) {
      throw new TypeError(`${path} must be one of ${allowed.join(', ')}`);
    }
    return text as Value;
  };
}

/** Reads `null` and a missing field as undefined. */
export function optional<T>(decode: Decode<T>): Decode<T | undefined> {
  return (value, path) => (value == null ? undefined : decode(value, path));
}

export function list<T>(decode: Decode<T>): Decode<T[]> {
  return (value, path) => {
    if (!Array.isArray(value)) {
      throw new TypeError(`${path} must be an array`);
    }
    return value.map((item, index) => decode(item, `${path}[${index}]`));
  };
}

/** An object with exactly the properties of `T`; errors name it `name`, or else its path. */
export function object<T>(fields: Fields<T>, name?: string): Decode<T> {
  const entries = Object.entries(fields as Record<string, Field<unknown>>);
  return (value, path) => {
    const at = name ?? path;
    const source = record(value, at);
    return Object.fromEntries(
      entries.map(([property, field]) => {
        const [key, decode] = typeof field === 'function' ? [property, field] : field;
        return [property, decode(source[key], `${at}.${key}`)];
      })
    ) as T;
  };
}
