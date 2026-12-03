import type { TenantDb } from "./pg.js";

/**
 * Postgres repositories — one per aggregate, tenant always bound by withTenant().
 * Pure SQL + row mapping; unit-tested with a fake TenantDb (live-DB run is staging-gated).
 * Array-row protocol: SELECTs return { rows } like node-postgres.
 */

export interface RowsDb extends TenantDb {
  query(text: string, params?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
}

export const TenantRepo = {
  /** Idempotent parent row: every tenant-scoped insert depends on it (bots, subscriptions, usage, ...). */
  async ensure(db: RowsDb, tenantId: string): Promise<void> {
    await db.query("INSERT INTO tenants (id) VALUES ($1) ON CONFLICT DO NOTHING", [tenantId]);
  },
};

/** Platform-wide safety switches (e.g. the global LLM stop). Tiny table, upsert-only. */
export const GlobalFlagsRepo = {
  async set(db: RowsDb, key: string, value: string): Promise<void> {
    await db.query(
      "INSERT INTO global_flags (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()",
      [key, value],
    );
  },
  async get(db: RowsDb, key: string): Promise<string | null> {
    const res = await db.query("SELECT value FROM global_flags WHERE key = $1", [key]);
    if (!res.rows.length) return null;
    return String((res.rows[0] as Record<string, unknown>).value);
  },
};

/**
 * Accounts: PII is nulled on offboarding (UPDATE, never DELETE — ledger rows
 * stay for the 12-month audit rule; login is severed by dropping the link).
 */
export interface AccountProfileRow {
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
}

export const AccountRepo = {
  /**
   * Idempotent account write for signup/login continuity: the login link
   * (users.google_sub) is useless after a rebuild if the account row it
   * hangs off was never persisted. Returns the account id for user linking.
   */
  async upsert(db: RowsDb, tenantId: string, p: AccountProfileRow): Promise<string> {
    const res = await db.query(
      `INSERT INTO accounts (tenant_id, primary_email, org_name, industry, website_urls, country, timezone, logo_url, brand_color, billing_name, billing_email, billing_phone, billing_address, tax_number, contact_card, terms_version, terms_accepted_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
       ON CONFLICT (tenant_id) DO UPDATE SET primary_email = EXCLUDED.primary_email, org_name = EXCLUDED.org_name,
         industry = EXCLUDED.industry, website_urls = EXCLUDED.website_urls, country = EXCLUDED.country, timezone = EXCLUDED.timezone,
         logo_url = EXCLUDED.logo_url, brand_color = EXCLUDED.brand_color, billing_name = EXCLUDED.billing_name,
         billing_email = EXCLUDED.billing_email, billing_phone = EXCLUDED.billing_phone, billing_address = EXCLUDED.billing_address,
         tax_number = EXCLUDED.tax_number, contact_card = EXCLUDED.contact_card
       RETURNING id`,
      [
        tenantId, p.primaryEmail, p.orgName, p.industry, JSON.stringify(p.websiteUrls), p.country, p.timezone,
        p.logoUrl, p.brandColor, p.billingName, p.billingEmail, p.billingPhone, p.billingAddress, p.taxNumber,
        p.contactCard, p.termsVersion, p.termsAcceptedAt,
      ],
    );
    return String(res.rows[0].id);
  },
  async nullifyPii(db: RowsDb, tenantId: string): Promise<void> {
    await db.query(
      `UPDATE accounts SET org_name = NULL, industry = NULL, website_urls = NULL, country = NULL,
       timezone = NULL, logo_url = NULL, brand_color = NULL, billing_name = NULL, billing_email = NULL,
       billing_phone = NULL, billing_address = NULL, tax_number = NULL, contact_card = NULL
       WHERE tenant_id = $1`,
      [tenantId],
    );
  },
};

/**
 * Login links: google_sub -> tenant. Without this row, a rebuild forgets
 * which Gmail owns which tenant and re-login mints a fresh empty tenant
 * while the bots (mirrored) stay visible in the provider console.
 */
export const UserRepo = {
  async upsertLink(
    db: RowsDb,
    args: { tenantId: string; accountId: string; googleSub: string; email: string; role: string },
  ): Promise<void> {
    await db.query(
      `INSERT INTO users (tenant_id, account_id, google_sub, email, role, last_sign_in_at)
       VALUES ($1,$2,$3,$4,$5,now())
       ON CONFLICT (account_id, email) DO UPDATE SET google_sub = EXCLUDED.google_sub, role = EXCLUDED.role, last_sign_in_at = now()`,
      [args.tenantId, args.accountId, args.googleSub, args.email, args.role],
    );
  },
};

export interface TenantKeyRow {
  tenantId: string;
  mode: string;
  ciphertext: string | null;
  iv: string | null;
  tag: string | null;
  fingerprint: string | null;
  updatedAt: string;
}

/** Per-tenant Gemini keys. Secrets stay ciphertext; only mode + fingerprint are readable. */
export const TenantKeyRepo = {
  async get(db: RowsDb, tenantId: string): Promise<TenantKeyRow | null> {
    const res = await db.query(
      "SELECT tenant_id, mode, key_ciphertext, key_iv, key_tag, key_fingerprint, updated_at FROM tenant_api_keys WHERE tenant_id = $1",
      [tenantId],
    );
    if (!res.rows.length) return null;
    const r = res.rows[0];
    return {
      tenantId: String(r.tenant_id),
      mode: String(r.mode),
      ciphertext: r.key_ciphertext == null ? null : String(r.key_ciphertext),
      iv: r.key_iv == null ? null : String(r.key_iv),
      tag: r.key_tag == null ? null : String(r.key_tag),
      fingerprint: r.key_fingerprint == null ? null : String(r.key_fingerprint),
      updatedAt: String(r.updated_at),
    };
  },
  async upsert(
    db: RowsDb,
    tenantId: string,
    row: { mode: string; ciphertext: string | null; iv: string | null; tag: string | null; fingerprint: string | null },
  ): Promise<void> {
    await db.query(
      `INSERT INTO tenant_api_keys (tenant_id, mode, key_ciphertext, key_iv, key_tag, key_fingerprint, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, now())
       ON CONFLICT (tenant_id) DO UPDATE SET mode = $2, key_ciphertext = $3, key_iv = $4, key_tag = $5, key_fingerprint = $6, updated_at = now()`,
      [tenantId, row.mode, row.ciphertext, row.iv, row.tag, row.fingerprint],
    );
  },
  /** Revert = upsert a platform row (no DELETE anywhere: revert stays auditable in-ledger). */
  async revertToPlatform(db: RowsDb, tenantId: string): Promise<void> {
    await TenantKeyRepo.upsert(db, tenantId, {
      mode: "platform",
      ciphertext: null,
      iv: null,
      tag: null,
      fingerprint: null,
    });
  },
};

export interface BotRow {
  botId: string;
  tenantId: string;
  publicWidgetId: string;
  status: string;
  contact: string | null;
}

function toBot(r: Record<string, unknown>): BotRow {
  return {
    botId: String(r.bot_id ?? r.botid ?? r.id),
    tenantId: String(r.tenant_id),
    publicWidgetId: String(r.public_widget_id),
    status: String(r.status),
    contact: r.contact == null ? null : String(r.contact),
  };
}

export const BotRepo = {
  async get(db: RowsDb, botId: string): Promise<BotRow | null> {
    const res = await db.query("SELECT bot_id, tenant_id, public_widget_id, status FROM bots WHERE bot_id = $1", [botId]);
    return res.rows.length ? toBot(res.rows[0]) : null;
  },
  async findByPublicId(db: RowsDb, publicWidgetId: string): Promise<BotRow | null> {
    const res = await db.query(
      "SELECT bot_id, tenant_id, public_widget_id, status FROM bots WHERE public_widget_id = $1",
      [publicWidgetId],
    );
    return res.rows.length ? toBot(res.rows[0]) : null;
  },
  async setStatus(db: RowsDb, botId: string, status: string): Promise<void> {
    await db.query("UPDATE bots SET status = $2 WHERE bot_id = $1", [botId, status]);
  },
  /** Escalation contact (handoff target). NULL clears. */
  async setContact(db: RowsDb, botId: string, contact: string | null): Promise<void> {
    await db.query("UPDATE bots SET contact = $2 WHERE bot_id = $1", [botId, contact]);
  },
  async provision(db: RowsDb, tenantId: string, botId: string, publicWidgetId: string): Promise<BotRow> {
    const res = await db.query(
      "INSERT INTO bots (bot_id, tenant_id, public_widget_id, status) VALUES ($1, $2, $3, 'active') RETURNING bot_id, tenant_id, public_widget_id, status",
      [botId, tenantId, publicWidgetId],
    );
    return toBot(res.rows[0]);
  },
};

export interface SubscriptionRow {
  botId: string;
  tenantId: string;
  plan: string;
  status: string;
  startAt: string;
  endAt: string;
  messages: number;
  tokensIn: number;
  tokensOut: number;
  paymentRef: string | null;
}

export const SubscriptionRepo = {
  async create(
    db: RowsDb,
    sub: { botId: string; tenantId: string; plan: string; status: string; startAt: string; endAt: string; messages: number; tokensIn: number; tokensOut: number; paymentRef: string | null },
  ): Promise<void> {
    await db.query(
      "INSERT INTO subscriptions (bot_id, tenant_id, plan, status, start_at, end_at, limits, payment_ref) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
      [
        sub.botId,
        sub.tenantId,
        sub.plan,
        sub.status,
        sub.startAt,
        sub.endAt,
        JSON.stringify({ messages: sub.messages, tokensIn: sub.tokensIn, tokensOut: sub.tokensOut }),
        sub.paymentRef,
      ],
    );
  },
  async get(db: RowsDb, botId: string): Promise<SubscriptionRow | null> {
    const res = await db.query(
      "SELECT bot_id, tenant_id, plan, status, start_at, end_at, (limits->>'messages')::int AS messages, (limits->>'tokensIn')::int AS tokens_in, (limits->>'tokensOut')::int AS tokens_out, payment_ref FROM subscriptions WHERE bot_id = $1",
      [botId],
    );
    if (!res.rows.length) return null;
    const r = res.rows[0];
    return {
      botId: String(r.bot_id),
      tenantId: String(r.tenant_id),
      plan: String(r.plan),
      status: String(r.status),
      startAt: String(r.start_at),
      endAt: String(r.end_at),
      messages: Number(r.messages),
      tokensIn: Number(r.tokens_in),
      tokensOut: Number(r.tokens_out),
      paymentRef: (r.payment_ref as string | null) ?? null,
    };
  },
  async setStatus(db: RowsDb, botId: string, status: string, reason: string): Promise<void> {
    await db.query("UPDATE subscriptions SET status = $2 WHERE bot_id = $1", [botId, status]);
    await db.query(
      "INSERT INTO audit_log (tenant_id, actor, action, entity, reason) VALUES ((SELECT tenant_id FROM bots WHERE bot_id = $1), 'provider', 'subscription.change', $2, $3)",
      [botId, `bot:${botId}`, reason],
    );
  },
};

export const OriginRepo = {
  async list(db: RowsDb, botId: string): Promise<string[]> {
    const res = await db.query("SELECT origin FROM bot_origins WHERE bot_id = $1 ORDER BY origin", [botId]);
    return res.rows.map((r) => String(r.origin));
  },
  async add(db: RowsDb, botId: string, origin: string, addedBy: string): Promise<void> {
    await db.query(
      "INSERT INTO bot_origins (bot_id, tenant_id, origin, added_by) SELECT $1, tenant_id, $2, $3 FROM bots WHERE bot_id = $1 ON CONFLICT DO NOTHING",
      [botId, origin, addedBy],
    );
  },
};

export const RequestRepo = {
  async create(
    db: RowsDb,
    tenantId: string,
    accountId: string,
    req: { intendedUse: string | null; expectedTraffic: string | null; plannedSources: string[] | null; requestedPlan: string | null },
  ): Promise<string> {
    const res = await db.query(
      "INSERT INTO service_requests (tenant_id, account_id, intended_use, expected_traffic, planned_sources, requested_plan, status) VALUES ($1, $2, $3, $4, $5, $6, 'pending') RETURNING id",
      [tenantId, accountId, req.intendedUse, req.expectedTraffic, JSON.stringify(req.plannedSources), req.requestedPlan],
    );
    return String(res.rows[0].id);
  },
  async decide(db: RowsDb, requestId: string, status: "approved" | "rejected", reason: string | null): Promise<void> {
    await db.query(
      "UPDATE service_requests SET status = $2, decide_reason = $3, decided_at = now() WHERE id = $1",
      [requestId, status, reason],
    );
  },
  /**
   * Idempotent create with the caller's id so the PG row matches the
   * in-memory request (approve/reject decisions target the same row).
   * Retries are safe: replays do nothing.
   */
  async createWithId(
    db: RowsDb,
    id: string,
    tenantId: string,
    accountId: string,
    req: { intendedUse: string | null; expectedTraffic: string | null; plannedSources: string[] | null; requestedPlan: string | null },
  ): Promise<void> {
    await db.query(
      "INSERT INTO service_requests (id, tenant_id, account_id, intended_use, expected_traffic, planned_sources, requested_plan, status) VALUES ($1, $2, $3, $4, $5, $6, $7, 'pending') ON CONFLICT (id) DO NOTHING",
      [id, tenantId, accountId, req.intendedUse, req.expectedTraffic, JSON.stringify(req.plannedSources), req.requestedPlan],
    );
  },
};

export interface ChunkRow {
  chunkIndex: number;
  text: string;
  embedding: number[];
}

export const KnowledgeRepo = {
  /** Atomic ingest: insert doc + chunks, supersede previous active version of the same key. */
  async ingest(
    db: RowsDb,
    args: { tenantId: string; botId: string; key: string; source: string; chunks: { text: string; embedding: number[] }[] },
  ): Promise<{ docId: string; version: number }> {
    const doc = await db.query(
      "INSERT INTO documents (tenant_id, bot_id, source, uri, status, version, embedding_model) VALUES ($1, $2, $3, $4, 'active', (SELECT COALESCE(MAX(version), 0) + 1 FROM documents WHERE bot_id = $2 AND uri = $4), 'gemini-embedding-2') RETURNING id, version",
      [args.tenantId, args.botId, args.source, args.key],
    );
    const docId = String(doc.rows[0].id);
    const version = Number(doc.rows[0].version);
    await db.query("UPDATE documents SET status = 'superseded' WHERE bot_id = $1 AND uri = $2 AND id <> $3 AND status = 'active'", [
      args.botId,
      args.key,
      docId,
    ]);
    for (const [i, c] of args.chunks.entries()) {
      await db.query(
        "INSERT INTO chunks (tenant_id, document_id, chunk_index, text, token_estimate, embedding) VALUES ($1, $2, $3, $4, $5, $6)",
        [args.tenantId, docId, i, c.text, Math.ceil(c.text.length / 4), JSON.stringify(c.embedding)],
      );
    }
    await db.query("INSERT INTO ingest_jobs (tenant_id, bot_id, document_id, source, status, version, chunk_count) VALUES ($1, $2, $3, $4, 'active', $5, $6)", [
      args.tenantId,
      args.botId,
      docId,
      args.source,
      version,
      args.chunks.length,
    ]);
    return { docId, version };
  },
  async activeChunks(db: RowsDb, botId: string, queryEmbedding: number[], topK: number): Promise<ChunkRow[]> {
    const res = await db.query(
      `SELECT chunk_index, text FROM chunks WHERE document_id IN
         (SELECT id FROM documents WHERE bot_id = $1 AND status = 'active')
       ORDER BY embedding <=> $2 LIMIT $3`,
      [botId, JSON.stringify(queryEmbedding), topK],
    );
    return res.rows.map((r) => ({ chunkIndex: Number(r.chunk_index), text: String(r.text), embedding: [] }));
  },
};

export const FaqRepo = {
  async author(db: RowsDb, tenantId: string, botId: string, q: string, a: string, contact: string | null): Promise<string> {
    const res = await db.query(
      "INSERT INTO faqs (tenant_id, bot_id, q, a, contact, status) VALUES ($1, $2, $3, $4, $5, 'draft') RETURNING id",
      [tenantId, botId, q, a, contact],
    );
    return String(res.rows[0].id);
  },
  async approve(db: RowsDb, faqId: string): Promise<void> {
    await db.query("UPDATE faqs SET status = 'approved', disclosure_confirmed_at = now() WHERE id = $1", [faqId]);
  },
  async approved(db: RowsDb, botId: string): Promise<{ id: string; q: string; a: string; contact: string | null }[]> {
    const res = await db.query("SELECT id, q, a, contact FROM faqs WHERE bot_id = $1 AND status = 'approved' ORDER BY created_at", [botId]);
    return res.rows.map((r) => ({
      id: String(r.id),
      q: String(r.q),
      a: String(r.a),
      contact: (r.contact as string | null) ?? null,
    }));
  },
  async publish(db: RowsDb, tenantId: string, botId: string, faqs: { id: string; q: string; a: string; contact: string | null }[], signature: string): Promise<number> {
    const cur = await db.query("SELECT COALESCE(MAX(version), 0) AS v FROM manifests WHERE bot_id = $1", [botId]);
    const version = Number(cur.rows[0]?.v ?? 0) + 1;
    await db.query("INSERT INTO manifests (tenant_id, bot_id, version, faqs, signature) VALUES ($1, $2, $3, $4, $5)", [
      tenantId,
      botId,
      version,
      JSON.stringify(faqs),
      signature,
    ]);
    await db.query("UPDATE faqs SET manifest_version = $2 WHERE bot_id = $1 AND status = 'approved'", [botId, version]);
    return version;
  },
};

export interface UsageDelta {
  messages: number;
  tokensIn: number;
  tokensOut: number;
}

export const UsageRepo = {
  /** Row-level atomic upsert; returns post-update counters for limit comparison. */
  async consume(
    db: RowsDb,
    tenantId: string,
    botId: string,
    month: string,
    delta: UsageDelta,
  ): Promise<{ messages: number; tokensIn: number; tokensOut: number }> {
    const res = await db.query(
      `INSERT INTO usage_monthly (tenant_id, bot_id, month, messages, tokens_in, tokens_out)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (tenant_id, bot_id, month) DO UPDATE SET
         messages = usage_monthly.messages + EXCLUDED.messages,
         tokens_in = usage_monthly.tokens_in + EXCLUDED.tokens_in,
         tokens_out = usage_monthly.tokens_out + EXCLUDED.tokens_out
       RETURNING messages, tokens_in, tokens_out`,
      [tenantId, botId, month, delta.messages, delta.tokensIn, delta.tokensOut],
    );
    const r = res.rows[0];
    return { messages: Number(r.messages), tokensIn: Number(r.tokens_in), tokensOut: Number(r.tokens_out) };
  },
  async read(db: RowsDb, tenantId: string, botId: string, month: string): Promise<UsageDelta> {
    const res = await db.query("SELECT messages, tokens_in, tokens_out FROM usage_monthly WHERE tenant_id = $1 AND bot_id = $2 AND month = $3", [
      tenantId,
      botId,
      month,
    ]);
    if (!res.rows.length) return { messages: 0, tokensIn: 0, tokensOut: 0 };
    const r = res.rows[0];
    return { messages: Number(r.messages), tokensIn: Number(r.tokens_in), tokensOut: Number(r.tokens_out) };
  },
};

export const MessageRepo = {
  async log(
    db: RowsDb,
    tenantId: string,
    botId: string,
    conversationKey: string,
    turns: { role: string; content: string; tokensIn: number; tokensOut: number; citations: string[] }[],
  ): Promise<void> {
    const conv = await db.query(
      "INSERT INTO conversations (tenant_id, bot_id, visitor_key, status) VALUES ($1, $2, $3, 'open') RETURNING id",
      [tenantId, botId, conversationKey],
    );
    const convId = String(conv.rows[0].id);
    for (const t of turns) {
      await db.query(
        "INSERT INTO messages (tenant_id, conversation_id, role, content, tokens_in, tokens_out, citations) VALUES ($1, $2, $3, $4, $5, $6, $7)",
        [tenantId, convId, t.role, t.content, t.tokensIn, t.tokensOut, JSON.stringify(t.citations)],
      );
    }
  },
};

export const OutboxRepo = {
  async enqueue(db: RowsDb, tenantId: string | null, kind: "email" | "purge" | "notice", payload: unknown): Promise<void> {
    await db.query("INSERT INTO outbox (tenant_id, kind, payload, status) VALUES ($1, $2, $3, 'pending')", [
      tenantId,
      kind,
      JSON.stringify(payload),
    ]);
  },
};

/**
 * V1.7 voice flags + per-second ledger. Settings upsert is authoritative
 * (kill switch must survive rebuilds); usage is an atomic monthly rollup.
 */
export interface VoiceSettingsRow {
  allowed: boolean;
  input: boolean;
  language: string | null;
}

export const VoiceRepo = {
  async upsertSettings(db: RowsDb, tenantId: string, botId: string, s: VoiceSettingsRow): Promise<void> {
    await db.query(
      `INSERT INTO voice_settings (bot_id, tenant_id, allowed, input, language)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (bot_id) DO UPDATE SET
         tenant_id = EXCLUDED.tenant_id,
         allowed = EXCLUDED.allowed,
         input = EXCLUDED.input,
         language = EXCLUDED.language,
         updated_at = now()`,
      [botId, tenantId, s.allowed, s.input, s.language],
    );
  },
  async recordUsage(db: RowsDb, tenantId: string, botId: string, month: string, seconds: number): Promise<void> {
    await db.query(
      `INSERT INTO voice_usage_monthly (tenant_id, bot_id, month, clips, input_seconds)
       VALUES ($1, $2, $3, 1, $4)
       ON CONFLICT (tenant_id, bot_id, month) DO UPDATE SET
         clips = voice_usage_monthly.clips + 1,
         input_seconds = voice_usage_monthly.input_seconds + EXCLUDED.input_seconds`,
      [tenantId, botId, month, Math.max(0, Math.floor(seconds))],
    );
  },
};
