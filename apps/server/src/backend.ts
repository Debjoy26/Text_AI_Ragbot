import { Pool } from "pg";
import {
  AccountRepo,
  BotRepo,
  MessageRepo,
  OutboxRepo,
  SubscriptionRepo,
  TenantKeyRepo,
  TenantRepo,
  UsageRepo,
  withTenantTx,
} from "@ragbot/db";
import type { EmailSender, OutgoingEmail } from "@ragbot/email";
import type { Subscription } from "@ragbot/shared";
import { monthKey, UsageLedger, type UsageAlert, type UsageCounters } from "./usage.js";
import type { Stores } from "./store.js";

/**
 * Write-through backend: memory stores stay the read model; Postgres becomes
 * durable for budgets, chat logs, outbox, and status changes when
 * STORE_BACKEND=pg (staging/prod). Memory is the default locally/CI.
 * PG becomes the read model only after live verification at staging.
 */
export interface PgContext {
  pool: Pool;
}

export interface BudgetResult {
  ok: boolean;
  exhausted?: keyof UsageCounters;
  alerts: UsageAlert[];
}

export class Backend {
  constructor(
    private readonly stores: Stores,
    private readonly ledger: UsageLedger,
    private readonly mailer: EmailSender,
    private readonly pg?: PgContext,
  ) {}

  get kind(): "memory" | "pg" {
    return this.pg ? "pg" : "memory";
  }

  /** Graceful shutdown: drain the pool so deploys don't drop in-flight writes. */
  async close(): Promise<void> {
    await this.pg?.pool.end();
  }

  /** Readiness probe target: true when the database path works (or when memory-backed). */
  async checkDb(): Promise<boolean> {
    if (!this.pg) return true;
    try {
      await this.pg.pool.query("SELECT 1");
      return true;
    } catch {
      return false;
    }
  }

  async consumeBudget(
    tenantId: string,
    botId: string,
    sub: Subscription,
    delta: UsageCounters,
    now = new Date(),
  ): Promise<BudgetResult> {
    const mem = this.ledger.consume(tenantId, botId, sub, delta, now);
    if (this.pg) {
      const counters = await withTenantTx(this.pg.pool, tenantId, (db) =>
        UsageRepo.consume(db, tenantId, botId, monthKey(now), delta),
      );
      // PG is authoritative when present; mirror into the memory read model.
      const key = `${tenantId}:${monthKey(now)}`;
      this.ledger.used.set(key, { ...counters });
      if (!mem.ok) return { ...mem, alerts: [] };
      const over =
        counters.messages > sub.limits.messages ||
        counters.tokensIn > sub.limits.tokensIn ||
        counters.tokensOut > sub.limits.tokensOut;
      if (over) {
        return { ok: false, exhausted: "messages", alerts: mem.alerts };
      }
      return { ok: true, alerts: mem.alerts };
    }
    if (!mem.ok) return { ...mem, alerts: [] };
    return mem;
  }

  async logChat(args: {
    tenantId: string;
    botId: string;
    sessionKey: string;
    userText: string;
    replyText: string;
    tokensIn: number;
    tokensOut: number;
    citations: string[];
  }): Promise<void> {
    if (!this.pg) return;
    await withTenantTx(this.pg.pool, args.tenantId, (db) =>
      MessageRepo.log(db, args.tenantId, args.botId, args.sessionKey, [
        { role: "user", content: args.userText, tokensIn: args.tokensIn, tokensOut: 0, citations: [] },
        { role: "assistant", content: args.replyText, tokensIn: 0, tokensOut: args.tokensOut, citations: args.citations },
      ]),
    );
  }

  /** Immediate send (memory sink locally, Brevo in staging) + durable outbox row when on PG. */
  async sendEmail(tenantId: string | null, email: OutgoingEmail): Promise<void> {
    if (this.pg) {
      const tid = tenantId ?? "00000000-0000-0000-0000-000000000000";
      await withTenantTx(this.pg.pool, tid, (db) => OutboxRepo.enqueue(db, tenantId, "email", email));
    }
    await this.mailer.send(email);
  }

  async mirrorStatus(botId: string, tenantId: string, status: string, reason: string): Promise<void> {
    if (!this.pg) return;
    await withTenantTx(this.pg.pool, tenantId, async (db) => {
      await BotRepo.setStatus(db, botId, status);
      await SubscriptionRepo.setStatus(db, botId, status, reason);
    });
  }

  /** Offboarding: null account PII on PG (bots/subs revoked + key reverted by the caller). */
  async mirrorOffboardAccount(tenantId: string): Promise<void> {
    if (!this.pg) return;
    await withTenantTx(this.pg.pool, tenantId, async (db) => {
      await AccountRepo.nullifyPii(db, tenantId);
    });
  }

  /** Persist a bot escalation contact when on PG (memory stores stay the read model). */
  async mirrorBotContact(botId: string, tenantId: string, contact: string | null): Promise<void> {
    if (!this.pg) return;
    await withTenantTx(this.pg.pool, tenantId, async (db) => {
      await BotRepo.setContact(db, botId, contact);
    });
  }

  /** Persist a tenant key change when on PG (memory stores stay the read model). Revert = platform row (no DELETE: the revert stays in-ledger). */
  async mirrorKey(
    tenantId: string,
    row: { mode: string; ciphertext: string | null; iv: string | null; tag: string | null; fingerprint: string | null } | null,
  ): Promise<void> {
    if (!this.pg) return;
    await withTenantTx(this.pg.pool, tenantId, async (db) => {
      await TenantRepo.ensure(db, tenantId);
      if (row === null) await TenantKeyRepo.revertToPlatform(db, tenantId);
      else await TenantKeyRepo.upsert(db, tenantId, row);
    });
  }

  /** Persist a newly provisioned bot + subscription when on PG (memory provision happens in stores). */
  async mirrorProvision(args: {
    tenantId: string;
    botId: string;
    publicWidgetId: string;
    plan: string;
    startAt: string;
    endAt: string;
    messages: number;
    tokensIn: number;
    tokensOut: number;
  }): Promise<void> {
    if (!this.pg) return;
    await withTenantTx(this.pg.pool, args.tenantId, async (db) => {
      await TenantRepo.ensure(db, args.tenantId);
      await BotRepo.provision(db, args.tenantId, args.botId, args.publicWidgetId);
      await SubscriptionRepo.create(db, {
        botId: args.botId,
        tenantId: args.tenantId,
        plan: args.plan,
        status: "active",
        startAt: args.startAt,
        endAt: args.endAt,
        messages: args.messages,
        tokensIn: args.tokensIn,
        tokensOut: args.tokensOut,
        paymentRef: null,
      });
    });
  }
}
