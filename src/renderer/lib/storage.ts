/** Safe `localStorage` helpers that swallow quota and disabled-storage errors. */

function getStorage(): Storage | null {
  if (typeof window !== 'undefined' && window.localStorage) return window.localStorage;
  return typeof localStorage !== 'undefined' ? localStorage : null;
}

export function readStorage(key: string): string | null {
  try {
    return getStorage()?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

export function writeStorage(key: string, value: string): void {
  try {
    getStorage()?.setItem(key, value);
  } catch {
    // Ignore quota or disabled storage errors
  }
}

export function removeStorage(key: string): void {
  try {
    getStorage()?.removeItem(key);
  } catch {
    // Ignore quota or disabled storage errors
  }
}

export function readStorageJson<T>(key: string, fallback: T): T {
  const raw = readStorage(key);
  if (raw === null) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function writeStorageJson(key: string, value: unknown): void {
  try {
    const serialized = JSON.stringify(value);
    if (serialized === undefined) return;
    writeStorage(key, serialized);
  } catch {
    // Ignore serialization or storage errors
  }
}
