/**
 * Idempotency for retry-safe chat: same key returns the stored response
 * without consuming budget twice. Bounded LRU-ish cache (Map insertion order).
 */
export class IdempotencyCache<T = unknown> {
  private readonly map = new Map<string, { expires: number; value: T }>();
  constructor(
    private readonly maxEntries = 1000,
    private readonly ttlMs = 10 * 60 * 1000,
  ) {}

  get(key: string, now = Date.now()): T | undefined {
    const hit = this.map.get(key);
    if (!hit) return undefined;
    if (hit.expires <= now) {
      this.map.delete(key);
      return undefined;
    }
    return hit.value;
  }

  set(key: string, value: T, now = Date.now()): void {
    if (this.map.size >= this.maxEntries) {
      const oldest = this.map.keys().next().value;
      if (oldest !== undefined) this.map.delete(oldest);
    }
    this.map.set(key, { expires: now + this.ttlMs, value });
  }

  get size(): number {
    return this.map.size;
  }
}
