import { Pool } from "pg";
import {
  AccountRepo,
  type AccountProfileRow,
  BotRepo,
  FaqRepo,
  GlobalFlagsRepo,
  KnowledgeRepo,
  MessageRepo,
  OriginRepo,
  OutboxRepo,
  RequestRepo,
  type RowsDb,
  SubscriptionRepo,
  TenantKeyRepo,
  TenantRepo,
  UsageRepo,
  UserRepo,
  VoiceRepo,
  withTenantTx,
} from "@ragbot/db";
import type { EmailSender, OutgoingEmail } from "@ragbot/email";
import type { Subscription } from "@ragbot/shared";
import { setAuditPersister, auditEvents, MAX_AUDIT_EVENTS } from "./tenant.js";
import { monthKey, UsageLedger, type UsageAlert, type UsageCounters } from "./usage.js";
import type { Stores } from "../bots/store.js";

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
        `SELECT id, tenant_id, primary_email, org_name, industry, website_urls, country, timezone, logo_url, brand_color, billing_name, billing_email, billing_phone, billing_address, tax_number, contact_card, terms_version, terms_accepted_at, created_at FROM accounts`,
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
          createdAt: (row as Record<string, unknown>).created_at
            ? new Date((row as Record<string, unknown>).created_at as string).toISOString()
            : new Date(0).toISOString(),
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

      const botRes = await this.pg.pool.query(`SELECT bot_id, tenant_id, public_widget_id, status, created_at FROM bots`);
      for (const row of (botRes.rows as Record<string, unknown>[])) {
        const botId = String((row as Record<string, unknown>).bot_id);
        this.stores.bots.set(botId, {
          botId,
          tenantId: String((row as Record<string, unknown>).tenant_id),
          publicWidgetId: String((row as Record<string, unknown>).public_widget_id),
          status: String((row as Record<string, unknown>).status),
          contact: null,
          createdAt: (row as Record<string, unknown>).created_at
            ? new Date((row as Record<string, unknown>).created_at as string).toISOString()
            : new Date(0).toISOString(),
        });
      }

      // Bot contacts are stored in bots table? Actually contact is in bots? Check offboard, but also separate query
      try {
        const contactRes = await this.pg.pool.query(`SELECT bot_id, contact FROM bots WHERE contact IS NOT NULL`);
        for (const row of (contactRes.rows as Record<string, unknown>[])) {
          const bot = this.stores.bots.get(String((row as Record<string, unknown>).bot_id));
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
          tenantId: String((row as Record<string, unknown>).tenant_id) as never,
          plan: String((row as Record<string, unknown>).plan),
          status: String((row as Record<string, unknown>).status) as never,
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

      // Provider-access grants
      try {
        const grantRes = await this.pg.pool.query(`SELECT id, tenant_id, scope, expires_at, revoked_at, reason, created_at FROM grants`);
        for (const row of (grantRes.rows as Record<string, unknown>[])) {
          this.stores.grants.set(String((row as Record<string, unknown>).id), {
            id: String((row as Record<string, unknown>).id),
            tenantId: String((row as Record<string, unknown>).tenant_id),
            scope: String((row as Record<string, unknown>).scope) as never,
            expiresAt: new Date((row as Record<string, unknown>).expires_at as string).toISOString(),
            revokedAt: (row as Record<string, unknown>).revoked_at ? new Date((row as Record<string, unknown>).revoked_at as string).toISOString() : null,
            reason: (row as Record<string, unknown>).reason ? String((row as Record<string, unknown>).reason) : null,
            createdAt: new Date((row as Record<string, unknown>).created_at as string).toISOString(),
          });
        }
      } catch {}

      // Tenant Gemini keys (ciphertext preserved so BYOK/managed keep working after restart)
      try {
        const keyRes = await this.pg.pool.query(`SELECT tenant_id, mode, key_ciphertext, key_iv, key_tag, key_fingerprint, updated_at FROM tenant_api_keys`);
        for (const row of (keyRes.rows as Record<string, unknown>[])) {
          this.stores.tenantKeys.set(String((row as Record<string, unknown>).tenant_id), {
            mode: String((row as Record<string, unknown>).mode) as never,
            iv: (row as Record<string, unknown>).key_iv ? String((row as Record<string, unknown>).key_iv) : null,
            ciphertext: (row as Record<string, unknown>).key_ciphertext ? String((row as Record<string, unknown>).key_ciphertext) : null,
            tag: (row as Record<string, unknown>).key_tag ? String((row as Record<string, unknown>).key_tag) : null,
            fingerprint: (row as Record<string, unknown>).key_fingerprint ? String((row as Record<string, unknown>).key_fingerprint) : null,
            updatedAt: new Date((row as Record<string, unknown>).updated_at as string).toISOString(),
          });
        }
      } catch {}

      // Monthly usage counters into the memory ledger
      try {
        const useRes = await this.pg.pool.query(`SELECT tenant_id, bot_id, month, messages, tokens_in, tokens_out FROM usage_monthly`);
        for (const row of (useRes.rows as Record<string, unknown>[])) {
          this.ledger.used.set(`${String((row as Record<string, unknown>).tenant_id)}:${String((row as Record<string, unknown>).month)}`, {
            messages: Number((row as Record<string, unknown>).messages),
            tokensIn: Number((row as Record<string, unknown>).tokens_in),
            tokensOut: Number((row as Record<string, unknown>).tokens_out),
          });
        }
      } catch {}

      // Website configs / branding gates / watermark (009 tables may not exist on old DBs — non-fatal)
      try {
        const cfgRes = await this.pg.pool.query(`SELECT bot_id, display_name, welcome_message, brand_color, tone, instructions, placement, starters_enabled, visibility, challenge_required FROM website_configs`);
        for (const row of (cfgRes.rows as Record<string, unknown>[])) {
          this.stores.websiteConfigs.set(String((row as Record<string, unknown>).bot_id), {
            displayName: (row as Record<string, unknown>).display_name ? String((row as Record<string, unknown>).display_name) : null,
            welcomeMessage: (row as Record<string, unknown>).welcome_message ? String((row as Record<string, unknown>).welcome_message) : null,
            brandColor: (row as Record<string, unknown>).brand_color ? String((row as Record<string, unknown>).brand_color) : null,
            tone: (row as Record<string, unknown>).tone ? (String((row as Record<string, unknown>).tone) as never) : null,
            instructions: (row as Record<string, unknown>).instructions ? String((row as Record<string, unknown>).instructions) : null,
            placement: (row as Record<string, unknown>).placement ? (String((row as Record<string, unknown>).placement) as never) : null,
        startersEnabled: (row as Record<string, unknown>).starters_enabled == null ? null : Boolean((row as Record<string, unknown>).starters_enabled),
        visibility: (row as Record<string, unknown>).visibility == null ? null : Boolean((row as Record<string, unknown>).visibility),
        challengeRequired: (row as Record<string, unknown>).challenge_required == null ? null : Boolean((row as Record<string, unknown>).challenge_required),
      });
      }
      } catch {}
      try {
        const brandRes = await this.pg.pool.query(`SELECT bot_id, enabled FROM branding_allowed`);
        for (const row of (brandRes.rows as Record<string, unknown>[])) {
          if ((row as Record<string, unknown>).enabled !== false) {
            this.stores.brandingAllowed.add(String((row as Record<string, unknown>).bot_id));
          }
        }
      } catch {}
      try {
        const wmRes = await this.pg.pool.query(`SELECT text, link FROM watermark_global WHERE id = 1`);
        const w = (wmRes.rows as Record<string, unknown>[])[0];
        if (w) this.stores.watermark = { text: String(w.text), link: w.link ? String(w.link) : null };
      } catch {}
      try {
        const gaRes = await this.pg.pool.query(`SELECT display_name, welcome_message, brand_color, tone, instructions, placement, starters_enabled, visibility FROM global_appearance WHERE id = 1`);
        const ga = (gaRes.rows as Record<string, unknown>[])[0];
        if (ga) {
          this.stores.globalAppearance = {
            displayName: ga.display_name ? String(ga.display_name) : null,
            welcomeMessage: ga.welcome_message ? String(ga.welcome_message) : null,
            brandColor: ga.brand_color ? String(ga.brand_color) : null,
            tone: ga.tone ? (String(ga.tone) as never) : null,
            instructions: ga.instructions ? String(ga.instructions) : null,
            placement: ga.placement ? (String(ga.placement) as never) : null,
            startersEnabled: ga.starters_enabled == null ? null : Boolean(ga.starters_enabled),
            visibility: ga.visibility == null ? null : Boolean(ga.visibility),
            // No global-appearance column for this yet: provider default is per-bot.
            challengeRequired: null,
          };
        }
      } catch {}
      try {
        const wdRes = await this.pg.pool.query(`SELECT bot_id, enabled FROM watermark_override`);
        for (const row of (wdRes.rows as Record<string, unknown>[])) {
          if ((row as Record<string, unknown>).enabled === false) {
            this.stores.watermarkDisabled.add(String((row as Record<string, unknown>).bot_id));
          }
        }
      } catch {}
      // Global safety switches (011 table may not exist on old DBs — non-fatal)
      try {
        const flagRes = await this.pg.pool.query(`SELECT value FROM global_flags WHERE key = 'llm_stopped'`);
        const v = (flagRes.rows as Record<string, unknown>[])[0];
        if (v) this.stores.flags.llmStopped = String(v.value) === "1";
      } catch {}
      // V1.7 voice flags (013 table may not exist on old DBs — non-fatal;
      // absence means closed, so a pre-migration boot stays voice-off).
      try {
        const vsRes = await this.pg.pool.query(`SELECT bot_id, allowed, input, language, updated_at FROM voice_settings`);
        for (const row of (vsRes.rows as Record<string, unknown>[])) {
          this.stores.voiceSettings.set(String((row as Record<string, unknown>).bot_id), {
            allowed: Boolean((row as Record<string, unknown>).allowed),
            input: Boolean((row as Record<string, unknown>).input),
            language: (row as Record<string, unknown>).language ? String((row as Record<string, unknown>).language) : null,
            updatedAt: (row as Record<string, unknown>).updated_at
              ? new Date((row as Record<string, unknown>).updated_at as string).toISOString()
              : new Date(0).toISOString(),
          });
        }
      } catch {}
    } catch (err) {
      console.error("hydrate failed (non-fatal, starting with empty memory):", err);
    }
  }

  /** Hydrate the in-memory vector store from PG documents/chunks (best-effort, keeps serving after restart). */
  async hydrateKnowledge(store: { docs: Map<string, unknown>; jobs: Map<string, unknown> }): Promise<void> {
    if (!this.pg) return;
    try {
      const docRes = await this.pg.pool.query(
        `SELECT id, tenant_id, bot_id, source, uri, status, version FROM documents WHERE status IN ('active','superseded','failed') ORDER BY created_at`,
      );
      const { KnowledgeStore } = await import("../knowledge/rag.js");
      void KnowledgeStore;
      for (const row of (docRes.rows as Record<string, unknown>[])) {
        const docId = String((row as Record<string, unknown>).id);
        const chunkRes = await this.pg.pool.query(
          `SELECT chunk_index, text, token_estimate, embedding FROM chunks WHERE document_id = $1 ORDER BY chunk_index`,
          [docId],
        );
        const chunks = (chunkRes.rows as Record<string, unknown>[]).map((c, i) => {
          let embedding: number[] = [];
          const raw = (c as Record<string, unknown>).embedding as unknown;
          try {
            if (Array.isArray(raw)) embedding = raw as number[];
            else if (typeof raw === "string") {
              const parsed: unknown = JSON.parse(raw);
              if (Array.isArray(parsed)) embedding = parsed as number[];
            }
          } catch { embedding = []; }
          return {
            index: Number((c as Record<string, unknown>).chunk_index ?? i),
            text: String((c as Record<string, unknown>).text),
            embedding,
          };
        });
        (store.docs as Map<string, { docId: string; jobId: string; tenantId: string; botId: string; key: string; source: string; version: number; status: string; chunks: { index: number; text: string; embedding: number[] }[] }>).set(docId, {
          docId,
          jobId: `pg-${docId.slice(0, 8)}`,
          tenantId: String((row as Record<string, unknown>).tenant_id),
          botId: String((row as Record<string, unknown>).bot_id),
          key: (row as Record<string, unknown>).uri ? String((row as Record<string, unknown>).uri) : docId,
          source: String((row as Record<string, unknown>).source),
          version: Number((row as Record<string, unknown>).version ?? 1),
          status: String((row as Record<string, unknown>).status) as never,
          chunks: chunks.map((c) => ({ index: c.index, text: c.text, embedding: c.embedding })),
        });
      }
      try {
        const jobRes = await this.pg.pool.query(`SELECT id, tenant_id, bot_id, document_id, source, status, version, chunk_count, error FROM ingest_jobs ORDER BY created_at DESC LIMIT 200`);
        for (const row of (jobRes.rows as Record<string, unknown>[])) {
          (store.jobs as Map<string, Record<string, unknown>>).set(String((row as Record<string, unknown>).id), {
            jobId: String((row as Record<string, unknown>).id),
            tenantId: String((row as Record<string, unknown>).tenant_id),
            botId: String((row as Record<string, unknown>).bot_id),
            docId: (row as Record<string, unknown>).document_id ? String((row as Record<string, unknown>).document_id) : null,
            source: String((row as Record<string, unknown>).source),
            status: String((row as Record<string, unknown>).status),
            error: (row as Record<string, unknown>).error ? String((row as Record<string, unknown>).error) : null,
            chunkCount: Number((row as Record<string, unknown>).chunk_count ?? 0),
          });
        }
      } catch {}
    } catch (err) {
      console.error("hydrateKnowledge failed (non-fatal):", err);
    }
  }

  /** Hydrate in-memory FAQs + manifests from PG (best-effort). */
  async hydrateManifests(service: { faqs: Map<string, unknown>; manifests: Map<string, unknown> }): Promise<void> {
    if (!this.pg) return;
    try {
      const faqRes = await this.pg.pool.query(
        `SELECT id, tenant_id, bot_id, q, a, contact, status, disclosure_confirmed_at FROM faqs ORDER BY created_at`,
      );
      for (const row of (faqRes.rows as Record<string, unknown>[])) {
        (service.faqs as Map<string, Record<string, unknown>>).set(String((row as Record<string, unknown>).id), {
          id: String((row as Record<string, unknown>).id),
          tenantId: String((row as Record<string, unknown>).tenant_id),
          botId: String((row as Record<string, unknown>).bot_id),
          q: String((row as Record<string, unknown>).q),
          a: String((row as Record<string, unknown>).a),
          contact: (row as Record<string, unknown>).contact ? String((row as Record<string, unknown>).contact) : null,
          status: String((row as Record<string, unknown>).status),
          disclosureConfirmedAt: (row as Record<string, unknown>).disclosure_confirmed_at
            ? new Date((row as Record<string, unknown>).disclosure_confirmed_at as string).toISOString()
            : null,
        });
      }
      const manRes = await this.pg.pool.query(`SELECT bot_id, tenant_id, version, faqs, signature, published_at FROM manifests ORDER BY version`);
      for (const row of (manRes.rows as Record<string, unknown>[])) {
        const botId = String((row as Record<string, unknown>).bot_id);
        const version = Number((row as Record<string, unknown>).version);
        let faqs: unknown = (row as Record<string, unknown>).faqs;
        if (typeof faqs === "string") {
          try { faqs = JSON.parse(faqs); } catch { faqs = []; }
        }
        (service.manifests as Map<string, Record<string, unknown>>).set(`${botId}:v${version}`, {
          botId,
          version,
          publishedAt: new Date((row as Record<string, unknown>).published_at as string).toISOString(),
          faqs: (faqs ?? []) as unknown,
          signature: String((row as Record<string, unknown>).signature),
        });
      }
    } catch (err) {
      console.error("hydrateManifests failed (non-fatal):", err);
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

  /**
   * Persist the global LLM kill switch. Throws on PG failure so the route
   * can fail fast instead of silently losing the switch on the next rebuild.
   * No-op on memory backend. Direct pool query (no tenant scope — the table
   * is global and the service role bypasses RLS).
   */
  async mirrorLlmFlag(stopped: boolean): Promise<void> {
    if (!this.pg) return;
    // Single-statement upsert: connect a client directly (no tenant scope — the table is global).
    const client = await this.pg.pool.connect();
    try {
      await GlobalFlagsRepo.set(client as unknown as RowsDb, "llm_stopped", stopped ? "1" : "0");
    } finally {
      client.release();
    }
  }

  /**
   * Persist an allowed origin. Throws on PG failure so the route can fail
   * fast instead of silently losing the origin on the next rebuild.
   * No-op on memory backend.
   */
  async mirrorOrigin(tenantId: string, botId: string, origin: string, addedBy: string): Promise<void> {
    if (!this.pg) return;
    await withTenantTx(this.pg.pool, tenantId, async (db) => {
      await TenantRepo.ensure(db, tenantId);
      await OriginRepo.add(db, botId, origin, addedBy);
    });
  }

  /**
   * Persist a service request with the same id as the in-memory row, so
   * approve/reject decisions target the same row after a rebuild. Throws on
   * PG failure so the route can fail fast instead of silently losing the
   * request. No-op on memory backend.
   */
  async mirrorRequestCreate(args: {
    id: string;
    tenantId: string;
    profile: AccountProfileRow;
    intendedUse: string | null;
    expectedTraffic: string | null;
    plannedSources: string[] | null;
    requestedPlan: string | null;
  }): Promise<void> {
    if (!this.pg) return;
    await withTenantTx(this.pg.pool, args.tenantId, async (db) => {
      await TenantRepo.ensure(db, args.tenantId);
      const accountId = await AccountRepo.upsert(db, args.tenantId, args.profile);
      await RequestRepo.createWithId(db, args.id, args.tenantId, accountId, {
        intendedUse: args.intendedUse,
        expectedTraffic: args.expectedTraffic,
        plannedSources: args.plannedSources,
        requestedPlan: args.requestedPlan,
      });
    });
  }

  /** Persist an approve/reject decision. Throws on PG failure (fail fast). No-op on memory backend. */
  async mirrorRequestDecide(requestId: string, tenantId: string, status: "approved" | "rejected", reason: string | null): Promise<void> {
    if (!this.pg) return;
    await withTenantTx(this.pg.pool, tenantId, async (db) => {
      await RequestRepo.decide(db, requestId, status, reason);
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

  /** Persist ingested knowledge when on PG (memory KnowledgeStore stays the read model). */
  async mirrorKnowledge(args: {
    tenantId: string;
    botId: string;
    key: string;
    source: string;
    chunks: { text: string; embedding: number[] }[];
  }): Promise<void> {
    if (!this.pg) return;
    try {
      await withTenantTx(this.pg.pool, args.tenantId, async (db) => {
        await KnowledgeRepo.ingest(db, {
          tenantId: args.tenantId,
          botId: args.botId,
          key: args.key,
          source: args.source,
          chunks: args.chunks,
        });
      });
    } catch (err) {
      console.error("mirrorKnowledge failed (non-fatal):", err);
    }
  }

  /** Persist FAQ author/approve when on PG (memory ManifestService stays the read model). */
  async mirrorFaqAuthor(tenantId: string, botId: string, faqId: string, q: string, a: string, contact: string | null): Promise<void> {
    if (!this.pg) return;
    try {
      await withTenantTx(this.pg.pool, tenantId, async (db) => {
        await db.query(
          "INSERT INTO faqs (id, tenant_id, bot_id, q, a, contact, status) VALUES ($1, $2, $3, $4, $5, $6, 'draft') ON CONFLICT (id) DO NOTHING",
          [faqId, tenantId, botId, q, a, contact],
        );
      });
    } catch (err) {
      console.error("mirrorFaqAuthor failed (non-fatal):", err);
    }
  }

  async mirrorFaqApprove(tenantId: string, faqId: string): Promise<void> {
    if (!this.pg) return;
    try {
      await withTenantTx(this.pg.pool, tenantId, async (db) => {
        await FaqRepo.approve(db, faqId);
      });
    } catch (err) {
      console.error("mirrorFaqApprove failed (non-fatal):", err);
    }
  }

  /** Persist manifest publish when on PG (memory manifests stay the read model). */
  async mirrorManifestPublish(
    tenantId: string,
    botId: string,
    faqs: { id: string; q: string; a: string; contact: string | null }[],
    signature: string,
  ): Promise<number | null> {
    if (!this.pg) return null;
    try {
      return await withTenantTx(this.pg.pool, tenantId, async (db) => {
        return await FaqRepo.publish(db, tenantId, botId, faqs, signature);
      });
    } catch (err) {
      console.error("mirrorManifestPublish failed (non-fatal):", err);
      return null;
    }
  }

  /** Persist website config / branding gates / watermark when on PG (memory stays the read model). */
  async mirrorWebsiteConfig(tenantId: string, botId: string, cfg: Record<string, unknown>): Promise<void> {
    if (!this.pg) return;
    try {
      await withTenantTx(this.pg.pool, tenantId, async (db) => {
        await db.query(
          `INSERT INTO website_configs (bot_id, tenant_id, display_name, welcome_message, brand_color, tone, instructions, placement, starters_enabled, visibility, challenge_required, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, now())
           ON CONFLICT (bot_id) DO UPDATE SET display_name = $3, welcome_message = $4, brand_color = $5, tone = $6, instructions = $7, placement = $8, starters_enabled = $9, visibility = $10, challenge_required = $11, updated_at = now()`,
          [botId, tenantId, (cfg as Record<string, unknown>).displayName ?? null, (cfg as Record<string, unknown>).welcomeMessage ?? null, (cfg as Record<string, unknown>).brandColor ?? null, (cfg as Record<string, unknown>).tone ?? null, (cfg as Record<string, unknown>).instructions ?? null, (cfg as Record<string, unknown>).placement ?? null, (cfg as Record<string, unknown>).startersEnabled ?? null, (cfg as Record<string, unknown>).visibility ?? null, (cfg as Record<string, unknown>).challengeRequired ?? null],
        );
      });
    } catch (err) {
      console.error("mirrorWebsiteConfig failed (non-fatal):", err);
    }
  }

  async mirrorBranding(tenantId: string, botId: string, enabled: boolean): Promise<void> {
    if (!this.pg) return;
    try {
      await withTenantTx(this.pg.pool, tenantId, async (db) => {
        await db.query(
          `INSERT INTO branding_allowed (bot_id, tenant_id, enabled) VALUES ($1, $2, $3)
           ON CONFLICT (bot_id) DO UPDATE SET enabled = $3, tenant_id = $2`,
          [botId, tenantId, enabled],
        );
      });
    } catch (err) {
      console.error("mirrorBranding failed (non-fatal):", err);
    }
  }

  async mirrorWatermarkGlobal(text: string, link: string | null): Promise<void> {
    if (!this.pg) return;
    try {
      await this.pg.pool.query(
        "INSERT INTO watermark_global (id, text, link, updated_at) VALUES (1, $1, $2, now()) ON CONFLICT (id) DO UPDATE SET text = $1, link = $2, updated_at = now()",
        [text, link],
      );
    } catch (err) {
      console.error("mirrorWatermarkGlobal failed (non-fatal):", err);
    }
  }

  /**
   * Persist voice flags when on PG. THROWS on failure (unlike knowledge mirrors):
   * a kill switch that silently vanishes is worse than a loud 500 + retry.
   */
  async mirrorVoiceSettings(tenantId: string, botId: string, s: { allowed: boolean; input: boolean; language: string | null }): Promise<void> {
    if (!this.pg) return;
    await withTenantTx(this.pg.pool, tenantId, async (db) => {
      await VoiceRepo.upsertSettings(db, tenantId, botId, s);
    });
  }

  /** Per-second voice ledger (non-fatal; audit_log stays the source of truth). */
  async mirrorVoiceUsage(tenantId: string, botId: string, seconds: number): Promise<void> {
    if (!this.pg) return;
    try {
      const month = new Date().toISOString().slice(0, 7);
      await withTenantTx(this.pg.pool, tenantId, async (db) => {
        await VoiceRepo.recordUsage(db, tenantId, botId, month, seconds);
      });
    } catch (err) {
      console.error("mirrorVoiceUsage failed (non-fatal):", err);
    }
  }

  async mirrorWatermarkToggle(tenantId: string, botId: string, enabled: boolean): Promise<void> {
    if (!this.pg) return;
    try {
      await withTenantTx(this.pg.pool, tenantId, async (db) => {
        await db.query(
          `INSERT INTO watermark_override (bot_id, tenant_id, enabled) VALUES ($1, $2, $3)
           ON CONFLICT (bot_id) DO UPDATE SET enabled = $3, tenant_id = $2`,
          [botId, tenantId, enabled],
        );
      });
    } catch (err) {
      console.error("mirrorWatermarkToggle failed (non-fatal):", err);
    }
  }

  /**
   * Durable timestamp log for every visitor, client, and provider action.
   * Fire-and-forget via the audit() hook; direct pool query (service role
   * bypasses RLS) so provider-global events with null tenant also persist.
   */
  async mirrorAudit(args: { tenantId: string | null; actor: string; action: string; entity: string; reason?: string }): Promise<void> {
    if (!this.pg) return;
    try {
      await this.pg.pool.query(
        "INSERT INTO audit_log (tenant_id, actor, action, entity, reason) VALUES ($1, $2, $3, $4, $5)",
        [args.tenantId, args.actor, args.action, args.entity, args.reason ?? null],
      );
    } catch (err) {
      console.error("mirrorAudit failed (non-fatal):", err);
    }
  }

  /** Attach the durable sink so every audit() call (visitor/client/provider) also lands in PG. */
  attachAuditPersister(): void {
    if (!this.pg) return;
    setAuditPersister((e) => {
      void this.mirrorAudit({ tenantId: e.tenantId, actor: e.actor, action: e.action, entity: e.entity, reason: e.reason }).catch(() => {});
    });
  }

  /**
   * Load recent audit history into memory on cold start. Only fills when memory
   * is empty (fresh boot), so repeated hydrates never duplicate entries.
   */
  async hydrateAudit(): Promise<void> {
    if (!this.pg) return;
    if (auditEvents.length > 0) return;
    try {
      const res = await this.pg.pool.query(
        "SELECT tenant_id, actor, action, entity, reason, created_at FROM audit_log ORDER BY created_at DESC LIMIT 1000",
      );
      const rows = (res.rows as Record<string, unknown>[]).reverse();
      for (const row of rows) {
        auditEvents.push({
          at: new Date((row as Record<string, unknown>).created_at as string).toISOString(),
          actor: String((row as Record<string, unknown>).actor),
          action: String((row as Record<string, unknown>).action),
          entity: String((row as Record<string, unknown>).entity),
          tenantId: (row as Record<string, unknown>).tenant_id ? String((row as Record<string, unknown>).tenant_id) : null,
          reason: (row as Record<string, unknown>).reason ? String((row as Record<string, unknown>).reason) : undefined,
        });
        while (auditEvents.length > MAX_AUDIT_EVENTS) auditEvents.shift();
      }
    } catch (err) {
      console.error("hydrateAudit failed (non-fatal):", err);
    }
  }

  /** Persist provider-wide appearance defaults when on PG (memory stays the read model). */
  async mirrorGlobalAppearance(cfg: Record<string, unknown>): Promise<void> {
    if (!this.pg) return;
    try {
      await this.pg.pool.query(
        `INSERT INTO global_appearance (id, display_name, welcome_message, brand_color, tone, instructions, placement, starters_enabled, visibility, updated_at)
         VALUES (1, $1, $2, $3, $4, $5, $6, $7, $8, now())
         ON CONFLICT (id) DO UPDATE SET display_name = $1, welcome_message = $2, brand_color = $3, tone = $4, instructions = $5, placement = $6, starters_enabled = $7, visibility = $8, updated_at = now()`,
        [cfg.displayName ?? null, cfg.welcomeMessage ?? null, cfg.brandColor ?? null, cfg.tone ?? null, cfg.instructions ?? null, cfg.placement ?? null, cfg.startersEnabled ?? null, cfg.visibility ?? null],
      );
    } catch (err) {
      console.error("mirrorGlobalAppearance failed (non-fatal):", err);
    }
  }

  /** Persist provider-access grants when on PG (memory stays the read model). */
  async mirrorGrantCreate(entry: { id: string; tenantId: string; scope: string; expiresAt: string; reason: string | null; createdAt: string }): Promise<void> {
    if (!this.pg) return;
    try {
      await withTenantTx(this.pg.pool, entry.tenantId, async (db) => {
        await db.query(
          "INSERT INTO grants (id, tenant_id, scope, expires_at, reason, created_at) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (id) DO NOTHING",
          [entry.id, entry.tenantId, entry.scope, entry.expiresAt, entry.reason, entry.createdAt],
        );
      });
    } catch (err) {
      console.error("mirrorGrantCreate failed (non-fatal):", err);
    }
  }

  async mirrorGrantRevoke(tenantId: string, grantId: string, revokedAt: string): Promise<void> {
    if (!this.pg) return;
    try {
      await withTenantTx(this.pg.pool, tenantId, async (db) => {
        await db.query("UPDATE grants SET revoked_at = $2 WHERE id = $1", [grantId, revokedAt]);
      });
    } catch (err) {
      console.error("mirrorGrantRevoke failed (non-fatal):", err);
    }
  }

  /** Persist a newly provisioned bot + subscription when on PG (memory provision happens in stores). */
  /**
   * Persist signup/login continuity: account row + google_sub link. Without
   * this, a rebuild rehydrates bots but forgets who owns them, and the next
   * sign-in mints a fresh empty tenant (portal empty, console full).
   * Non-fatal on failure: memory stays usable for this instance; the error
   * is logged so the gap is visible instead of silent.
   */
  async mirrorSignup(args: {
    tenantId: string;
    profile: {
      primaryEmail: string;
      orgName: string | null;
      industry: string | null;
      websiteUrls: string[];
      country: string | null;
      timezone: string | null;
      logoUrl: string | null;
      brandColor: string | null;
      billingName: string | null;
      billingEmail: string | null;
      billingPhone: string | null;
      billingAddress: string | null;
      taxNumber: string | null;
      contactCard: string | null;
      termsVersion: string;
      termsAcceptedAt: string;
    };
    googleSub: string;
    email: string;
    role: string;
  }): Promise<void> {
    if (!this.pg) return;
    try {
      await withTenantTx(this.pg.pool, args.tenantId, async (db) => {
        await TenantRepo.ensure(db, args.tenantId);
        const accountId = await AccountRepo.upsert(db, args.tenantId, args.profile);
        await UserRepo.upsertLink(db, {
          tenantId: args.tenantId,
          accountId,
          googleSub: args.googleSub,
          email: args.email,
          role: args.role,
        });
      });
    } catch (err) {
      console.error("mirrorSignup failed (non-fatal):", err);
    }
  }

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
