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

  /** Hydrate in-memory stores from Postgres on cold start (fixes data vanishing on Render rebuild). */
  async hydrate(): Promise<void> {
    if (!this.pg) return;
    try {
      // Direct pool queries bypass RLS when connected as postgres/service_role (Supabase superuser).
      const accRes = await this.pg.pool.query(
        `SELECT id, tenant_id, primary_email, org_name, industry, website_urls, country, timezone, logo_url, brand_color, billing_name, billing_email, billing_phone, billing_address, tax_number, contact_card, terms_version, terms_accepted_at FROM accounts`,
      );
      for (const row of (accRes.rows as Record<string, unknown>[])) {
        const tenantId = String((row as Record<string, unknown>).tenant_id);
        const websiteUrlsRaw = (row as Record<string, unknown>).website_urls as unknown;
        let websiteUrls: string[] = ["https://example.com"];
        if (Array.isArray(websiteUrlsRaw)) websiteUrls = websiteUrlsRaw as string[];
        else if (typeof websiteUrlsRaw === "string") {
          try { const parsed = JSON.parse(websiteUrlsRaw); if (Array.isArray(parsed) && parsed.length) websiteUrls = parsed; } catch {}
        } else if (websiteUrlsRaw && typeof websiteUrlsRaw === "object") {
          // jsonb may already be array
          const arr = websiteUrlsRaw as unknown[];
          if (arr.length) websiteUrls = arr as string[];
        }
        this.stores.accounts.set(tenantId, {
          id: String((row as Record<string, unknown>).id),
          tenantId,
          profile: {
            primaryEmail: String((row as Record<string, unknown>).primary_email),
            orgName: (row as Record<string, unknown>).org_name ? String((row as Record<string, unknown>).org_name) : null,
            industry: (row as Record<string, unknown>).industry ? String((row as Record<string, unknown>).industry) : null,
            websiteUrls,
            country: (row as Record<string, unknown>).country ? String((row as Record<string, unknown>).country) : null,
            timezone: (row as Record<string, unknown>).timezone ? String((row as Record<string, unknown>).timezone) : null,
            logoUrl: (row as Record<string, unknown>).logo_url ? String((row as Record<string, unknown>).logo_url) : null,
            brandColor: (row as Record<string, unknown>).brand_color ? String((row as Record<string, unknown>).brand_color) : null,
            billingName: (row as Record<string, unknown>).billing_name ? String((row as Record<string, unknown>).billing_name) : null,
            billingEmail: (row as Record<string, unknown>).billing_email ? String((row as Record<string, unknown>).billing_email) : null,
            billingPhone: (row as Record<string, unknown>).billing_phone ? String((row as Record<string, unknown>).billing_phone) : null,
            billingAddress: (row as Record<string, unknown>).billing_address ? String((row as Record<string, unknown>).billing_address) : null,
            taxNumber: (row as Record<string, unknown>).tax_number ? String((row as Record<string, unknown>).tax_number) : null,
            contactCard: (row as Record<string, unknown>).contact_card ? String((row as Record<string, unknown>).contact_card) : null,
            termsVersion: String((row as Record<string, unknown>).terms_version),
            termsAcceptedAt: new Date((row as Record<string, unknown>).terms_accepted_at as string).toISOString(),
          },
        });
      }

      const botRes = await this.pg.pool.query(`SELECT id, tenant_id, public_widget_id, status FROM bots`);
      for (const row of (botRes.rows as Record<string, unknown>[])) {
        const botId = String((row as Record<string, unknown>).id);
        this.stores.bots.set(botId, {
          botId,
          tenantId: String((row as Record<string, unknown>).tenant_id),
          publicWidgetId: String((row as Record<string, unknown>).public_widget_id),
          status: String((row as Record<string, unknown>).status),
          contact: null,
        });
      }

      // Bot contacts are stored in bots table? Actually contact is in bots? Check offboard, but also separate query
      try {
        const contactRes = await this.pg.pool.query(`SELECT id, contact FROM bots WHERE contact IS NOT NULL`);
        for (const row of (contactRes.rows as Record<string, unknown>[])) {
          const bot = this.stores.bots.get(String((row as Record<string, unknown>).id));
          if (bot) bot.contact = String((row as Record<string, unknown>).contact);
        }
      } catch {}

      const subRes = await this.pg.pool.query(`SELECT bot_id, tenant_id, plan, status, start_at, end_at, limits, payment_ref FROM subscriptions`);
      for (const row of (subRes.rows as Record<string, unknown>[])) {
        const botId = String((row as Record<string, unknown>).bot_id);
        const limitsRaw = (row as Record<string, unknown>).limits as unknown;
        const limits = typeof limitsRaw === "string" ? JSON.parse(limitsRaw as string) : (limitsRaw as Record<string, unknown>);
        this.stores.subscriptions.set(botId, {
          botId,
          tenantId: String((row as Record<string, unknown>).tenant_id),
          plan: String((row as Record<string, unknown>).plan),
          status: String((row as Record<string, unknown>).status),
          startAt: new Date((row as Record<string, unknown>).start_at as string).toISOString(),
          endAt: new Date((row as Record<string, unknown>).end_at as string).toISOString(),
          limits: {
            messages: Number((limits as Record<string, unknown>).messages),
            tokensIn: Number((limits as Record<string, unknown>).tokensIn ?? (limits as Record<string, unknown>).tokens_in),
            tokensOut: Number((limits as Record<string, unknown>).tokensOut ?? (limits as Record<string, unknown>).tokens_out),
          },
          paymentRef: (row as Record<string, unknown>).payment_ref ? String((row as Record<string, unknown>).payment_ref) : null,
        });
      }

      const oriRes = await this.pg.pool.query(`SELECT bot_id, origin FROM bot_origins`);
      for (const row of (oriRes.rows as Record<string, unknown>[])) {
        const botId = String((row as Record<string, unknown>).bot_id);
        const set = this.stores.origins.get(botId) ?? new Set<string>();
        set.add(String((row as Record<string, unknown>).origin));
        this.stores.origins.set(botId, set);
      }

      const reqRes = await this.pg.pool.query(`SELECT id, tenant_id, intended_use, expected_traffic, planned_sources, requested_plan, status, decide_reason, decided_at, created_at FROM service_requests`);
      for (const row of (reqRes.rows as Record<string, unknown>[])) {
        const id = String((row as Record<string, unknown>).id);
        const plannedRaw = (row as Record<string, unknown>).planned_sources as unknown;
        let planned: string[] | null = null;
        if (Array.isArray(plannedRaw)) planned = plannedRaw as string[];
        else if (typeof plannedRaw === "string" && plannedRaw) { try { const p = JSON.parse(plannedRaw); if (Array.isArray(p)) planned = p; } catch {} }
        this.stores.requests.set(id, {
          id,
          tenantId: String((row as Record<string, unknown>).tenant_id) as never,
          intendedUse: (row as Record<string, unknown>).intended_use ? String((row as Record<string, unknown>).intended_use) : null,
          expectedTraffic: (row as Record<string, unknown>).expected_traffic ? String((row as Record<string, unknown>).expected_traffic) : null,
          plannedSources: planned,
          requestedPlan: (row as Record<string, unknown>).requested_plan ? String((row as Record<string, unknown>).requested_plan) : null,
          status: String((row as Record<string, unknown>).status) as never,
          createdAt: new Date((row as Record<string, unknown>).created_at as string).toISOString(),
          decidedAt: (row as Record<string, unknown>).decided_at ? new Date((row as Record<string, unknown>).decided_at as string).toISOString() : null,
          decideReason: (row as Record<string, unknown>).decide_reason ? String((row as Record<string, unknown>).decide_reason) : null,
        });
      }

      // Users -> googleLinks for session continuity
      try {
        const userRes = await this.pg.pool.query(`SELECT google_sub, tenant_id, role, email FROM users WHERE google_sub IS NOT NULL`);
        for (const row of (userRes.rows as Record<string, unknown>[])) {
          const sub = String((row as Record<string, unknown>).google_sub);
          if (!sub) continue;
          this.stores.googleLinks.set(`google:${sub}`, {
            tenantId: String((row as Record<string, unknown>).tenant_id),
            role: String((row as Record<string, unknown>).role) as never,
          });
        }
      } catch {}
    } catch (err) {
      console.error("hydrate failed (non-fatal, starting with empty memory):", err);
    }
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
