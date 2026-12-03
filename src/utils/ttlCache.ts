/**
 * Minimal in-process TTL cache for hot-path auth reads (user, role, tenant,
 * subscription, plan, branch validation). These documents change rarely, so a
 * short TTL removes most per-request MongoDB round trips while keeping the
 * staleness window (and thus suspension/plan-change latency) tiny.
 *
 * Intentionally bounded in size with oldest-entry eviction so a compromised or
 * runaway key space cannot grow the heap without limit.
 */
export class TtlCache<T> {
  private store = new Map<string, { value: T; expiresAt: number }>();

  constructor(
    private readonly ttlMs: number,
    private readonly maxEntries = 2000
  ) {}

  get(key: string): T | undefined {
    const entry = this.store.get(key);
    if (!entry) return undefined;
    if (Date.now() > entry.expiresAt) {
      this.store.delete(key);
      return undefined;
    }
    return entry.value;
  }

  set(key: string, value: T): void {
    if (this.store.size >= this.maxEntries) {
      const oldest = this.store.keys().next().value;
      if (oldest !== undefined) this.store.delete(oldest);
    }
    this.store.set(key, { value, expiresAt: Date.now() + this.ttlMs });
  }

  clear(): void {
    this.store.clear();
  }
}
