import { describe, expect, it, vi } from "vitest";
import {
  AccountRepo,
  BotRepo,
  FaqRepo,
  GlobalFlagsRepo,
  KnowledgeRepo,
  MessageRepo,
  OriginRepo,
  OutboxRepo,
  RequestRepo,
  SubscriptionRepo,
  TenantKeyRepo,
  TenantRepo,
  UsageRepo,
  UserRepo,
  VoiceRepo,
  type RowsDb,
} from "./repos.js";

function fakeDb(rows: Record<string, unknown>[] = [], log: string[] = []): RowsDb {
  return {
    query: vi.fn(async (text: string) => {
      log.push(text.split("\n").map((s) => s.trim()).filter(Boolean).join(" "));
      return { rows };
    }),
  } as unknown as RowsDb;
}

describe("pg repositories (fake client)", () => {
  it("loads bots by id and public id", async () => {
    const row = { bot_id: "b", tenant_id: "t", public_widget_id: "w_x", status: "active" };
    const db = fakeDb([row]);
    expect((await BotRepo.get(db, "b"))?.publicWidgetId).toBe("w_x");
    expect((await BotRepo.findByPublicId(db, "w_x"))?.botId).toBe("b");
    await BotRepo.setStatus(db, "b", "suspended");
    expect(vi.mocked(db.query).mock.calls.at(-1)?.[1]).toEqual(["b", "suspended"]);
  });

  it("maps subscriptions with JSON limits and audits status changes", async () => {
    const db = fakeDb([
      { bot_id: "b", tenant_id: "t", plan: "s", status: "active", start_at: "a", end_at: "e", messages: 5, tokens_in: 1, tokens_out: 2, payment_ref: null },
    ]);
    const sub = await SubscriptionRepo.get(db, "b");
    expect(sub?.messages).toBe(5);
    await SubscriptionRepo.setStatus(db, "b", "suspended", "abuse");
    const calls = vi.mocked(db.query).mock.calls.map((c) => String(c[0]));
    expect(calls.some((c) => c.includes("audit_log"))).toBe(true);
  });

  it("creates subscriptions", async () => {
    const log: string[] = [];
    const db = fakeDb([], log);
    await SubscriptionRepo.create(db, {
      botId: "b",
      tenantId: "t",
      plan: "s",
      status: "active",
      startAt: "a",
      endAt: "e",
      messages: 5,
      tokensIn: 1,
      tokensOut: 2,
      paymentRef: null,
    });
    expect(log[0]).toContain("INSERT INTO subscriptions");
  });

  it("upserts accounts and login links idempotently (rebuild keeps logins working)", async () => {
    const profile = {
      primaryEmail: "owner@example.com", orgName: null, industry: null, websiteUrls: ["https://example.com"],
      country: null, timezone: null, logoUrl: null, brandColor: null, billingName: null, billingEmail: null,
      billingPhone: null, billingAddress: null, taxNumber: null, contactCard: null,
      termsVersion: "v1", termsAcceptedAt: "2026-11-26T00:00:00.000Z",
    };
    const log: string[] = [];
    const id = await AccountRepo.upsert(fakeDb([{ id: "a1" }], log), "t", profile);
    expect(id).toBe("a1");
    expect(log[0]).toContain("INSERT INTO accounts");
    expect(log[0]).toContain("ON CONFLICT (tenant_id)");
    const ulog: string[] = [];
    await UserRepo.upsertLink(fakeDb([], ulog), { tenantId: "t", accountId: "a1", googleSub: "g1", email: "owner@example.com", role: "owner" });
    expect(ulog[0]).toContain("INSERT INTO users");
    expect(ulog[0]).toContain("ON CONFLICT (account_id, email)");
  });

  it("upserts and reads global safety flags", async () => {
    const log: string[] = [];
    const db = fakeDb([{ value: "1" }], log);
    await GlobalFlagsRepo.set(db, "llm_stopped", "1");
    expect(log[0]).toContain("INSERT INTO global_flags");
    expect(log[0]).toContain("ON CONFLICT (key) DO UPDATE");
    expect(await GlobalFlagsRepo.get(db, "llm_stopped")).toBe("1");
    expect(await GlobalFlagsRepo.get(fakeDb([]), "missing")).toBeNull();
  });

  it("ensures the tenant parent row idempotently", async () => {
    const log: string[] = [];
    const db = fakeDb([], log);
    await TenantRepo.ensure(db, "t");
    expect(log[0]).toContain("INSERT INTO tenants");
    expect(log[0]).toContain("ON CONFLICT DO NOTHING");
  });

  it("manages origins idempotently", async () => {
    const log: string[] = [];
    const db = fakeDb([{ origin: "example.com" }], log);
    expect(await OriginRepo.list(db, "b")).toEqual(["example.com"]);
    await OriginRepo.add(db, "b", "example.com", "owner");
    expect(log.at(-1)).toContain("ON CONFLICT DO NOTHING");
  });

  it("creates and decides service requests", async () => {
    const db = fakeDb([{ id: "r1" }]);
    expect(
      await RequestRepo.create(db, "t", "a", { intendedUse: null, expectedTraffic: null, plannedSources: null, requestedPlan: null }),
    ).toBe("r1");
    await RequestRepo.decide(db, "r1", "approved", null);
    expect(vi.mocked(db.query).mock.calls.at(-1)?.[1]).toEqual(["r1", "approved", null]);
  });

  it("creates service requests idempotently with the caller id (rebuild-safe)", async () => {
    const log: string[] = [];
    const db = fakeDb([], log);
    await RequestRepo.createWithId(db, "r9", "t", "a", { intendedUse: "x", expectedTraffic: null, plannedSources: ["s"], requestedPlan: null });
    expect(log[0]).toContain("INSERT INTO service_requests");
    expect(log[0]).toContain("ON CONFLICT (id) DO NOTHING");
    expect(vi.mocked(db.query).mock.calls[0]?.[1]?.[0]).toBe("r9");
  });

  it("ingests atomically: doc + versioned supersede + chunks + job", async () => {
    const log: string[] = [];
    const versions = [{ id: "d2", version: 2 }];
    const db = fakeDb(versions, log);
    const out = await KnowledgeRepo.ingest(db, {
      tenantId: "t",
      botId: "b",
      key: "policy",
      source: "text",
      chunks: [{ text: "hello world", embedding: [0.1, 0.2] }],
    });
    expect(out).toEqual({ docId: "d2", version: 2 });
    expect(log.some((q) => q.includes("superseded"))).toBe(true);
    expect(log.some((q) => q.includes("ingest_jobs"))).toBe(true);
    const hits = await KnowledgeRepo.activeChunks(fakeDb([{ chunk_index: 0, text: "hi" }]), "b", [0.5], 5);
    expect(hits[0].chunkIndex).toBe(0);
  });

  it("authors, approves, lists, and publishes FAQs with versioning", async () => {
    const db = fakeDb([{ id: "f1" }]);
    expect(await FaqRepo.author(db, "t", "b", "Q?", "A.", null)).toBe("f1");
    await FaqRepo.approve(db, "f1");
    const listed = await FaqRepo.approved(fakeDb([{ id: "f1", q: "Q?", a: "A.", contact: null }]), "b");
    expect(listed).toHaveLength(1);
    const v = await FaqRepo.publish(fakeDb([{ v: 3 }]), "t", "b", [], "sig");
    expect(v).toBe(4);
  });

  it("upserts usage atomically and reads zero-state", async () => {
    const db = fakeDb([{ messages: 2, tokens_in: 10, tokens_out: 5 }]);
    const c = await UsageRepo.consume(db, "t", "b", "2026-11", { messages: 1, tokensIn: 5, tokensOut: 0 });
    expect(c).toEqual({ messages: 2, tokensIn: 10, tokensOut: 5 });
    expect(String(vi.mocked(db.query).mock.calls[0][0])).toContain("ON CONFLICT");
    expect(await UsageRepo.read(fakeDb([]), "t", "b", "2026-11")).toEqual({ messages: 0, tokensIn: 0, tokensOut: 0 });
  });

  it("logs conversations and enqueues outbox jobs", async () => {
    const db = fakeDb([{ id: "c1" }]);
    await MessageRepo.log(db, "t", "b", "sess", [
      { role: "user", content: "hi", tokensIn: 1, tokensOut: 0, citations: [] },
    ]);
    expect(vi.mocked(db.query).mock.calls.length).toBe(2);
    const log: string[] = [];
    await OutboxRepo.enqueue(fakeDb([], log), "t", "email", { to: "a@b.c" });
    expect(log[0]).toContain("outbox");
  });

  it("upserts, reads, and removes tenant keys without ever selecting secrets", async () => {
    const row = { tenant_id: "t", mode: "managed", key_ciphertext: "c", key_iv: "i", key_tag: "g", key_fingerprint: "f", updated_at: "u" };
    const db = fakeDb([row]);
    const got = await TenantKeyRepo.get(db, "t");
    expect(got?.mode).toBe("managed");
    expect(got?.fingerprint).toBe("f");
    expect(got?.ciphertext).toBe("c");
    await TenantKeyRepo.upsert(db, "t", { mode: "byok", ciphertext: "c", iv: "i", tag: "g", fingerprint: "f" });
    expect(String(vi.mocked(db.query).mock.calls.at(-1)?.[0])).toContain("ON CONFLICT (tenant_id)");
    await TenantKeyRepo.revertToPlatform(db, "t");
    const last = vi.mocked(db.query).mock.calls.at(-1);
    expect(String(last?.[0])).toContain("ON CONFLICT (tenant_id)");
    expect(last?.[1]).toEqual(["t", "platform", null, null, null, null]);
    expect(await TenantKeyRepo.get(fakeDb([]), "t")).toBeNull();
  });

  it("reads and writes bot handoff contacts", async () => {
    const withContact = fakeDb([{ bot_id: "b", tenant_id: "t", public_widget_id: "w", status: "active", contact: "help@x.y" }]);
    expect((await BotRepo.get(withContact, "b"))?.contact).toBe("help@x.y");
    const without = fakeDb([{ bot_id: "b", tenant_id: "t", public_widget_id: "w", status: "active" }]);
    expect((await BotRepo.get(without, "b"))?.contact).toBeNull();
    const log: string[] = [];
    await BotRepo.setContact(fakeDb([], log), "b", "help@x.y");
    expect(log[0]).toContain("UPDATE bots SET contact");
  });

  it("upserts voice settings and rolls up per-second usage", async () => {
    const log: string[] = [];
    const db = fakeDb([], log);
    await VoiceRepo.upsertSettings(db, "t", "b", { allowed: true, input: true, language: "bn" });
    expect(log[0]).toContain("INSERT INTO voice_settings");
    expect(log[0]).toContain("ON CONFLICT (bot_id)");
    const params = vi.mocked(db.query).mock.calls.at(-1)?.[1];
    expect(params).toEqual(["b", "t", true, true, "bn"]);
    await VoiceRepo.recordUsage(db, "t", "b", "2026-11", 12.7);
    expect(log[1]).toContain("INSERT INTO voice_usage_monthly");
    expect(log[1]).toContain("ON CONFLICT (tenant_id, bot_id, month)");
    expect(vi.mocked(db.query).mock.calls.at(-1)?.[1]).toEqual(["t", "b", "2026-11", 12]);
    // Seconds floor at zero — negative input can never decrement the ledger.
    await VoiceRepo.recordUsage(db, "t", "b", "2026-11", -5);
    expect(vi.mocked(db.query).mock.calls.at(-1)?.[1]?.[3]).toBe(0);
  });
});
