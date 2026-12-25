export interface StorageManager {
  get(key: string): string | null;
  set(key: string, value: string): void;
  delete(key: string): void;
}

/**
 * Browser implementation backed by localStorage.
 * For Node.js or custom runtimes, supply your own StorageManager to OMSWallet.
 */
export class LocalStorageManager implements StorageManager {
  static isAvailable(): boolean {
    return canWrite(() => globalThis.localStorage, '__oms_sdk_storage_probe__');
  }

  get(key: string): string | null {
    return this.storage().getItem(key);
  }
  set(key: string, value: string): void {
    this.storage().setItem(key, value);
  }
  delete(key: string): void {
    this.storage().removeItem(key);
  }

  private storage(): Storage {
    if (!globalThis.localStorage) {
      throw new Error('LocalStorageManager requires globalThis.localStorage');
    }
    return globalThis.localStorage;
  }
}

export class SessionStorageManager implements StorageManager {
  static isAvailable(): boolean {
    return canWrite(() => globalThis.sessionStorage, '__oms_sdk_session_storage_probe__');
  }

  get(key: string): string | null {
    return this.storage().getItem(key);
  }
  set(key: string, value: string): void {
    this.storage().setItem(key, value);
  }
  delete(key: string): void {
    this.storage().removeItem(key);
  }

  private storage(): Storage {
    if (!globalThis.sessionStorage) {
      throw new Error('SessionStorageManager requires globalThis.sessionStorage');
    }
    return globalThis.sessionStorage;
  }
}

export class MemoryStorageManager implements StorageManager {
  private store = new Map<string, string>();

  get(key: string): string | null {
    return this.store.get(key) ?? null;
  }
  set(key: string, value: string): void {
    this.store.set(key, value);
  }
  delete(key: string): void {
    this.store.delete(key);
  }
}

/** Whether the storage exists and accepts a write; reading the global itself can throw. */
function canWrite(getStorage: () => Storage | undefined, probeKey: string): boolean {
  try {
    const storage = getStorage();
    if (!storage) return false;
    storage.setItem(probeKey, probeKey);
    storage.removeItem(probeKey);
    return true;
  } catch {
    return false;
  }
}

export function createDefaultStorage(): StorageManager {
  return LocalStorageManager.isAvailable() ? new LocalStorageManager() : new MemoryStorageManager();
}
