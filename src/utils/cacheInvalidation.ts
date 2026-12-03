/**
 * Decoupled cache invalidation bus. Models publish invalidation events from mongoose
 * post-hooks (any write to a cached document), while middleware/auth subscribes to
 * them. This keeps models and middleware from importing each other (circular imports)
 * while guaranteeing auth caches drop stale entries the moment the underlying
 * document changes — no TTL-staleness window for externally-mutated data.
 */
type CacheKey = 'subscription' | 'tenant' | 'user' | 'plan' | 'branch';

const listeners = new Map<CacheKey, Set<() => void>>();

export function onAuthCacheInvalidation(key: CacheKey, fn: () => void): void {
  let set = listeners.get(key);
  if (!set) {
    set = new Set();
    listeners.set(key, set);
  }
  set.add(fn);
}

export function invalidateAuthCache(key: CacheKey): void {
  const set = listeners.get(key);
  if (set) for (const fn of set) fn();
}

export function invalidateAuthCaches(...keys: CacheKey[]): void {
  for (const key of keys) invalidateAuthCache(key);
}
