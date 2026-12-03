import { describe, expect, it, vi } from "vitest";
import { Pool } from "pg";
import { MemoryEmailSink } from "@ragbot/email";
import type { Subscription } from "@ragbot/shared";
import { TenantId } from "@ragbot/shared";
import { Backend } from "./backend.js";
import { createStores } from "../bots/store.js";
import { UsageLedger } from "./usage.js";

const TID = TenantId.parse("11111111-1111-1111-1111-111111111111");
const sub: Subscription = {
  botId: "b",
  tenantId: TID,
  plan: "s",
  status: "active",
  startAt: "2026-11-01T00:00:00.000Z",
  endAt: "2026-12-01T00:00:00.000Z",
  limits: { messages: 5, tokensIn: 1000, tokensOut: 1000 },
  paymentRef: null,
};

/** Fake pg pool: canned rows per query kind, records everything. */
function fakePool(log: string[]) {
  return {
    connect: async () => ({
      query: vi.fn(async (text: string) => {
        log.push(text.split("\n").map((s) => s.trim()).filter(Boolean).join(" "));
        if (text.includes("usage_monthly")) {
          return { rows: [{ messages: 1, tokens_in: 10, tokens_out: 0 }] };
        }
        if (text.includes("RETURNING id")) return { rows: [{ id: "x1" }] };
        return { rows: [{}] };
      }),
      release: vi.fn(),
    }),
  } as unknown as Pool;
}

describe("backend (memory)", () => {
  it("consumes budgets, logs nothing, sends mail directly", async () => {
    const sink = new MemoryEmailSink();
    const backend = new Backend(createStores(), new UsageLedger(), sink);
    expect(backend.kind).toBe("memory");
    const r = await backend.consumeBudget(TID, "b", sub, { messages: 1, tokensIn: 10, tokensOut: 0 });
    expect(r.ok).toBe(true);
    await backend.logChat({
      tenantId: TID,
      botId: "b",
      sessionKey: "o",
      userText: "hi",
      replyText: "hello",
      tokensIn: 1,
      tokensOut: 1,
      citations: [],
    });
    await backend.sendEmail(TID, { to: "a@b.c", subject: "s", body: "b" });
    expect(sink.sent).toHaveLength(1);
    await backend.mirrorStatus("b", TID, "suspended", "r");
    await backend.mirrorProvision({
      tenantId: TID,
      botId: "b",
      publicWidgetId: "w",
      plan: "s",
      startAt: "a",
      endAt: "e",
      messages: 5,
      tokensIn: 1,
      tokensOut: 2,
    });
  });
});

describe("backend (pg write-through)", () => {
  it("persists budgets, chat, mail, and status to Postgres", async () => {
    const log: string[] = [];
    const sink = new MemoryEmailSink();
    const backend = new Backend(createStores(), new UsageLedger(), sink, { pool: fakePool(log) });
    expect(backend.kind).toBe("pg");
    const r = await backend.consumeBudget(TID, "b", sub, { messages: 1, tokensIn: 10, tokensOut: 0 });
    expect(r.ok).toBe(true);
    expect(log.some((q) => q.includes("usage_monthly") && q.includes("ON CONFLICT"))).toBe(true);
    await backend.logChat({
      tenantId: TID,
      botId: "b",
      sessionKey: "sess",
      userText: "hi",
      replyText: "hello",
      tokensIn: 1,
      tokensOut: 1,
      citations: ["j1"],
    });
    expect(log.some((q) => q.includes("INSERT INTO messages"))).toBe(true);
    await backend.sendEmail(TID, { to: "a@b.c", subject: "s", body: "b" });
    expect(sink.sent).toHaveLength(1);
    expect(log.some((q) => q.includes("INSERT INTO outbox"))).toBe(true);
    await backend.mirrorStatus("b", TID, "suspended", "abuse");
    expect(log.some((q) => q.includes("UPDATE bots SET status"))).toBe(true);
    await backend.mirrorKey(TID, { mode: "managed", ciphertext: "c", iv: "i", tag: "g", fingerprint: "f" });
    expect(log.some((q) => q.includes("INSERT INTO tenant_api_keys"))).toBe(true);
    await backend.mirrorKey(TID, null);
    expect(log.some((q) => q.includes("INSERT INTO tenant_api_keys"))).toBe(true);
    await backend.mirrorOffboardAccount(TID);
    expect(log.some((q) => q.includes("UPDATE accounts SET"))).toBe(true);
    await backend.mirrorBotContact("b", TID, "help@example.com");
    expect(log.some((q) => q.includes("UPDATE bots SET contact"))).toBe(true);
    await backend.mirrorOrigin(TID, "b", "example.com", "client:owner");
    expect(log.some((q) => q.includes("INSERT INTO bot_origins"))).toBe(true);
    await backend.mirrorLlmFlag(true);
    expect(log.some((q) => q.includes("INSERT INTO global_flags"))).toBe(true);
    await backend.mirrorRequestCreate({
      id: "r1", tenantId: TID,
      profile: {
        primaryEmail: "owner@example.com", orgName: null, industry: null, websiteUrls: ["https://example.com"],
        country: null, timezone: null, logoUrl: null, brandColor: null, billingName: null, billingEmail: null,
        billingPhone: null, billingAddress: null, taxNumber: null, contactCard: null,
        termsVersion: "v1", termsAcceptedAt: "2026-11-01T00:00:00.000Z",
      },
      intendedUse: null, expectedTraffic: null, plannedSources: null, requestedPlan: null,
    });
    expect(log.some((q) => q.includes("INSERT INTO service_requests"))).toBe(true);
    await backend.mirrorVoiceSettings(TID, "b", { allowed: true, input: false, language: null });
    expect(log.some((q) => q.includes("INSERT INTO voice_settings"))).toBe(true);
    await backend.mirrorVoiceUsage(TID, "b", 12);
    expect(log.some((q) => q.includes("INSERT INTO voice_usage_monthly"))).toBe(true);
    const failing = new Backend(createStores(), new UsageLedger(), sink, {
      pool: { connect: async () => { throw new Error("db down"); } } as unknown as Pool,
    });
    // Kill-switch durability: a failed mirror must scream, never silently drop.
    await expect(failing.mirrorVoiceSettings(TID, "b", { allowed: false, input: false, language: null })).rejects.toThrow("db down");
    await backend.mirrorRequestDecide("r1", TID, "approved", null);
    expect(log.some((q) => q.includes("UPDATE service_requests SET status"))).toBe(true);
    await backend.mirrorSignup({
      tenantId: TID,
      profile: {
        primaryEmail: "owner@example.com", orgName: null, industry: null, websiteUrls: ["https://example.com"],
        country: null, timezone: null, logoUrl: null, brandColor: null, billingName: null, billingEmail: null,
        billingPhone: null, billingAddress: null, taxNumber: null, contactCard: null,
        termsVersion: "v1", termsAcceptedAt: "2026-11-01T00:00:00.000Z",
      },
      googleSub: "g1",
      email: "owner@example.com",
      role: "owner",
    });
    expect(log.some((q) => q.includes("INSERT INTO accounts"))).toBe(true);
    expect(log.some((q) => q.includes("INSERT INTO users"))).toBe(true);
    await backend.mirrorProvision({
      tenantId: TID,
      botId: "b",
      publicWidgetId: "w_x",
      plan: "s",
      startAt: "2026-11-01T00:00:00.000Z",
      endAt: "2026-12-01T00:00:00.000Z",
      messages: 5,
      tokensIn: 1000,
      tokensOut: 1000,
    });
    expect(log.some((q) => q.includes("INSERT INTO subscriptions"))).toBe(true);
    expect(log.some((q) => q.includes("INSERT INTO tenants"))).toBe(true);
    expect(log.some((q) => q.includes("SET LOCAL app.tenant_id"))).toBe(true);
  });

  it("hydrates voice flags on boot (absence stays closed)", async () => {
    const rowsFor = async (text: string) => {
      if (text.includes("FROM voice_settings")) {
        return { rows: [{ bot_id: "b", allowed: true, input: true, language: "bn", updated_at: "2026-11-30T00:00:00.000Z" }] };
      }
      return { rows: [] };
    };
    const pool = {
      query: vi.fn(rowsFor),
      connect: async () => ({ query: vi.fn(rowsFor), release: vi.fn() }),
    } as unknown as Pool;
    const stores = createStores();
    const backend = new Backend(stores, new UsageLedger(), new MemoryEmailSink(), { pool });
    await backend.hydrate();
    expect(stores.voiceSettings.get("b")).toMatchObject({ allowed: true, input: true, language: "bn" });
    expect(stores.voiceSettings.has("other")).toBe(false);
  });
});
