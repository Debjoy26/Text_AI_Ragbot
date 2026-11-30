import { describe, expect, it, vi, afterEach } from "vitest";
import type { Pool } from "pg";
import { MemoryEmailSink } from "@ragbot/email";
import { Backend } from "./backend.js";
import { buildApp } from "../index.js";
import { createStores } from "../bots/store.js";
import { KnowledgeStore } from "../knowledge/rag.js";
import { ManifestService } from "../bots/manifest.js";
import { UsageLedger } from "./usage.js";
import { audit, auditEvents, setAuditPersister } from "./tenant.js";

const TID = "33333333-3333-3333-3333-333333333333";
const NOW = "2026-11-28T00:00:00.000Z";

afterEach(() => {
  setAuditPersister(null);
});

/** Fake PG pool: canned rows per table, records writes. Direct pool.query (service-role path). */
function fakePgPool(captured: { text: string; params: unknown[] }[]) {
  const q = async (text: string, params: unknown[] = []) => {
    captured.push({ text: text.split("\n").map((s) => s.trim()).filter(Boolean).join(" "), params });
    if (text.includes("FROM audit_log")) {
      return { rows: [{ tenant_id: TID, actor: "visitor", action: "chat.answer", entity: "conversation", reason: "hi", created_at: NOW }] };
    }
    if (text.includes("FROM accounts")) {
      return { rows: [{ id: "acc1", tenant_id: TID, primary_email: "o@e.com", org_name: null, industry: null, website_urls: ["https://example.com"], country: null, timezone: null, logo_url: null, brand_color: null, billing_name: null, billing_email: null, billing_phone: null, billing_address: null, tax_number: null, contact_card: null, terms_version: "v1", terms_accepted_at: NOW }] };
    }
    if (text.includes("contact FROM bots")) return { rows: [] };
    if (text.includes("FROM bots")) {
      return { rows: [{ id: "b2", tenant_id: TID, public_widget_id: "w_test2", status: "active" }] };
    }
    if (text.includes("FROM subscriptions")) {
      return { rows: [{ bot_id: "b2", tenant_id: TID, plan: "starter", status: "active", start_at: NOW, end_at: "2026-12-28T00:00:00.000Z", limits: { messages: 5, tokensIn: 1, tokensOut: 1 }, payment_ref: null }] };
    }
    if (text.includes("FROM bot_origins")) return { rows: [{ bot_id: "b2", origin: "example.com" }] };
    if (text.includes("FROM service_requests")) {
      return { rows: [{ id: "r1", tenant_id: TID, intended_use: null, expected_traffic: null, planned_sources: null, requested_plan: null, status: "pending", decide_reason: null, decided_at: null, created_at: NOW }] };
    }
    if (text.includes("FROM users")) {
      return { rows: [{ google_sub: "g-1", tenant_id: TID, role: "owner", email: "o@e.com" }] };
    }
    if (text.includes("FROM grants")) {
      return { rows: [{ id: "gr1", tenant_id: TID, scope: "view", expires_at: NOW, revoked_at: null, reason: "help", created_at: NOW }] };
    }
    if (text.includes("FROM tenant_api_keys")) {
      return { rows: [{ tenant_id: TID, mode: "platform", key_ciphertext: null, key_iv: null, key_tag: null, key_fingerprint: null, updated_at: NOW }] };
    }
    if (text.includes("FROM usage_monthly")) {
      return { rows: [{ tenant_id: TID, bot_id: "b2", month: "2026-11", messages: 3, tokens_in: 10, tokens_out: 5 }] };
    }
    if (text.includes("FROM website_configs")) {
      return { rows: [{ bot_id: "b2", display_name: "Acme", welcome_message: null, brand_color: null, tone: null, instructions: null, placement: "bottom-right", starters_enabled: true, visibility: true, challenge_required: true }] };
    }
    if (text.includes("FROM branding_allowed")) return { rows: [{ bot_id: "b2", enabled: true }] };
    if (text.includes("FROM watermark_global")) return { rows: [{ text: "Powered by RAGbot", link: null }] };
    if (text.includes("FROM watermark_override") || text.includes("FROM watermark_disabled")) return { rows: [] };
    if (text.includes("FROM global_flags")) return { rows: [{ value: "1" }] };
    if (text.includes("FROM documents")) {
      return { rows: [{ id: "d1", tenant_id: TID, bot_id: "b2", source: "text", uri: "k", status: "active", version: 1 }] };
    }
    if (text.includes("FROM chunks")) {
      return { rows: [{ chunk_index: 0, text: "hello world policy", token_estimate: 5, embedding: "[0.1,0.2]" }] };
    }
    if (text.includes("FROM ingest_jobs")) {
      return { rows: [{ id: "j1", tenant_id: TID, bot_id: "b2", document_id: "d1", source: "text", status: "active", version: 1, chunk_count: 1, error: null }] };
    }
    if (text.includes("FROM faqs")) {
      return { rows: [{ id: "f1", tenant_id: TID, bot_id: "b2", q: "q?", a: "a!", contact: null, status: "approved", disclosure_confirmed_at: NOW }] };
    }
    if (text.includes("FROM manifests")) {
      return { rows: [{ bot_id: "b2", tenant_id: TID, version: 1, faqs: "[]", signature: "sig", published_at: NOW }] };
    }
    return { rows: [] };
  };
  return { query: vi.fn(q) } as unknown as Pool;
}

describe("durable audit timeline (visitor + client + provider)", () => {
  it("persists every audit() call to PG audit_log with timestamp", async () => {
    const captured: { text: string; params: unknown[] }[] = [];
    const backend = new Backend(createStores(), new UsageLedger(), new MemoryEmailSink(), { pool: fakePgPool(captured) });
    backend.attachAuditPersister();
    audit({ tenantId: TID, actor: "visitor", role: "visitor" }, "chat.answer", "conversation", "hello");
    await new Promise((r) => setTimeout(r, 10));
    const insert = captured.find((c) => c.text.includes("INSERT INTO audit_log"));
    expect(insert).toBeDefined();
    expect(insert!.params).toContain("chat.answer");
    expect(insert!.params).toContain("visitor");
  });

  it("hydrates recent audit history on cold start without duplicating on re-run", async () => {
    auditEvents.splice(0, auditEvents.length);
    const captured: { text: string; params: unknown[] }[] = [];
    const backend = new Backend(createStores(), new UsageLedger(), new MemoryEmailSink(), { pool: fakePgPool(captured) });
    const before = auditEvents.length;
    await backend.hydrateAudit();
    expect(auditEvents.length).toBeGreaterThan(before);
    expect(auditEvents.length).toBe(before + 1);
    expect(auditEvents[auditEvents.length - 1]).toMatchObject({ actor: "visitor", action: "chat.answer", tenantId: TID });
    expect(typeof auditEvents[auditEvents.length - 1].at).toBe("string");
    await backend.hydrateAudit();
    expect(captured.filter((c) => c.text.includes("FROM audit_log")).length).toBe(1);
  });

  it("GET /p/audit returns visitor, client, and provider events with timestamps", async () => {
    const app = buildApp();
    const t = "44444444-4444-4444-4444-444444444444";
    audit({ tenantId: t, actor: "visitor", role: "visitor" }, "chat.answer", "conversation", "hi");
    audit({ tenantId: t, actor: "client:owner", role: "client" }, "config.update", "bot:b1");
    audit({ tenantId: t, actor: "provider", role: "provider" }, "bot.kill", "bot:b1", "abuse");
    const res = await app.inject({ method: "GET", url: `/p/audit?tenantId=${t}`, headers: { authorization: "Bearer test-provider" } });
    expect(res.statusCode).toBe(200);
    const actors = (res.json().audit as { actor: string; at: string }[]).map((e) => e.actor);
    expect(actors).toContain("visitor");
    expect(actors).toContain("client:owner");
    expect(actors).toContain("provider");
    for (const e of res.json().audit as { at: string }[]) {
      expect(typeof e.at).toBe("string");
    }
  });
});

describe("hydrate everything without duplication (cold-start persistence)", () => {
  it("rehydrates registry, knowledge, FAQs, manifests, grants, keys, usage, configs, branding, watermark exactly once", async () => {
    const captured: { text: string; params: unknown[] }[] = [];
    const stores = createStores();
    const backend = new Backend(stores, new UsageLedger(), new MemoryEmailSink(), { pool: fakePgPool(captured) });
    const knowledge = new KnowledgeStore();
    const manifests = new ManifestService("test-secret");
    await backend.hydrate();
    await backend.hydrateKnowledge(knowledge);
    await backend.hydrateManifests(manifests);
    // Second run must not duplicate anything (idempotent Maps + upserts).
    await backend.hydrate();
    await backend.hydrateKnowledge(knowledge);
    await backend.hydrateManifests(manifests);

    expect(stores.accounts.size).toBe(1);
    expect(stores.bots.size).toBe(1);
    expect(stores.subscriptions.size).toBe(1);
    expect(stores.origins.get("b2")?.size).toBe(1);
    expect(stores.requests.size).toBe(1);
    expect(stores.googleLinks.size).toBe(1);
    expect(stores.grants.size).toBe(1);
    expect(stores.tenantKeys.size).toBe(1);
    expect(stores.websiteConfigs.size).toBe(1);
    expect(stores.websiteConfigs.get("b2")?.challengeRequired).toBe(true);
    expect(stores.brandingAllowed.size).toBe(1);
    expect(stores.flags.llmStopped).toBe(true);
    expect(stores.watermark.text).toBe("Powered by RAGbot");
    expect(stores.watermarkDisabled.size).toBe(0);
    expect(knowledge.docs.size).toBe(1);
    expect(knowledge.jobs.size).toBe(1);
    expect(manifests.faqs.size).toBe(1);
    expect(manifests.manifests.size).toBe(1);
    const used = (backend as unknown as { ledger: { used: Map<string, { messages: number }> } }).ledger.used;
    expect(used.get(`${TID}:2026-11`)?.messages).toBe(3);
  });
});
