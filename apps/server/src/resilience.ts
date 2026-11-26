/**
 * Minimal circuit breaker for provider calls (LLM, email, CDN purge).
 * Closed: calls pass through. After `failures` consecutive errors it opens for
 * `cooldownMs`; one trial call half-opens it. Prevents retry storms from
 * cascading into per-tenant budgets and request latency.
 */
export type BreakerState = "closed" | "open" | "half-open";

export class Breaker {
  private failures = 0;
  private openedAt = 0;
  private state: BreakerState = "closed";

  constructor(
    private readonly threshold = 3,
    private readonly cooldownMs = 30_000,
    private readonly now: () => number = Date.now,
  ) {}

  get current(): BreakerState {
    if (this.state === "open" && this.now() - this.openedAt >= this.cooldownMs) {
      this.state = "half-open";
    }
    return this.state;
  }

  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.current === "open") throw new Error("circuit open");
    try {
      const out = await fn();
      this.failures = 0;
      this.state = "closed";
      return out;
    } catch (err) {
      this.failures += 1;
      if (this.failures >= this.threshold) {
        this.state = "open";
        this.openedAt = this.now();
      } else if (this.current === "half-open") {
        this.state = "open";
        this.openedAt = this.now();
      }
      throw err;
    }
  }
}
