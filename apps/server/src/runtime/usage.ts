import type { Subscription } from "@ragbot/shared";

/**
 * P4 usage budgets (per-tenant, per calendar month). Request-time authoritative:
 * chat/search consume tokens; exhausted tenants get 429 until the provider raises limits.
 * Spend alerts fire at 50/80/100% (in-memory + audit; Brevo provider-alerts in staging).
 */

export interface UsageCounters {
  messages: number;
  tokensIn: number;
  tokensOut: number;
}

export interface UsageAlert {
  tenantId: string;
  botId: string;
  level: 50 | 80 | 100;
  at: string;
}

export type UsageKey = string; // `${tenantId}:${YYYY-MM}`

export function monthKey(now = new Date()): string {
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
}

export class UsageLedger {
  readonly used = new Map<UsageKey, UsageCounters>();
  readonly alerts: UsageAlert[] = [];
  private readonly fired = new Set<string>();

  private counters(key: UsageKey): UsageCounters {
    let c = this.used.get(key);
    if (!c) {
      c = { messages: 0, tokensIn: 0, tokensOut: 0 };
      this.used.set(key, c);
      // Bound memory: keep only the most recent 36 tenant-months (PG is authoritative).
      while (this.used.size > 36) {
        const oldest = this.used.keys().next().value;
        if (oldest === undefined) break;
        this.used.delete(oldest);
      }
    }
    return c;
  }

  peek(tenantId: string, now = new Date()): UsageCounters {
    return { ...this.counters(`${tenantId}:${monthKey(now)}`) };
  }

  /**
   * Check-then-consume atomically (single process at P4; row-level locking in PG later).
   * Returns ok:false when any limit would be exceeded — nothing is consumed.
   */
  consume(
    tenantId: string,
    botId: string,
    sub: Subscription,
    delta: UsageCounters,
    now = new Date(),
  ): { ok: true; alerts: UsageAlert[] } | { ok: false; exhausted: keyof UsageCounters } {
    const key = `${tenantId}:${monthKey(now)}`;
    const c = this.counters(key);
    const next = {
      messages: c.messages + delta.messages,
      tokensIn: c.tokensIn + delta.tokensIn,
      tokensOut: c.tokensOut + delta.tokensOut,
    };
    if (next.messages > sub.limits.messages) return { ok: false, exhausted: "messages" };
    if (next.tokensIn > sub.limits.tokensIn) return { ok: false, exhausted: "tokensIn" };
    if (next.tokensOut > sub.limits.tokensOut) return { ok: false, exhausted: "tokensOut" };
    c.messages = next.messages;
    c.tokensIn = next.tokensIn;
    c.tokensOut = next.tokensOut;
    const fresh: UsageAlert[] = [];
    for (const level of [50, 80, 100] as const) {
      const hit =
        (next.messages / sub.limits.messages) * 100 >= level ||
        (next.tokensIn / sub.limits.tokensIn) * 100 >= level ||
        (next.tokensOut / sub.limits.tokensOut) * 100 >= level;
      const flag = `${key}:${level}`;
      if (hit && !this.fired.has(flag)) {
        this.fired.add(flag);
        const alert: UsageAlert = { tenantId, botId, level, at: now.toISOString() };
        this.alerts.push(alert);
        fresh.push(alert);
      }
    }
    return { ok: true, alerts: fresh };
  }
}
