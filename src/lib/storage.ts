// Tiny wrappers around the browser's localStorage.
// They never throw: private windows or blocked storage just fall back to defaults.

export function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

export function writeJson(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage unavailable; the value just won't be remembered.
  }
}

export function removeKeys(...keys: string[]): void {
  try {
    for (const k of keys) localStorage.removeItem(k);
  } catch {
    // Storage unavailable; nothing was kept anyway.
  }
}
