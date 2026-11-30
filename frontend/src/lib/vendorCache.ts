/**
 * Last data each vendor-portal page loaded, kept while the app is open.
 * A page opens instantly with what it showed last time, then refreshes quietly —
 * so switching tabs never flashes "Loading…".
 */
const store = new Map<string, unknown>();

export function peek<T>(key: string): T | null {
  return (store.get(key) as T | undefined) ?? null;
}

export function keep<T>(key: string, value: T): T {
  store.set(key, value);
  return value;
}

export function forgetAll() {
  store.clear();
}
