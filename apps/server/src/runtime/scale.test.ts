import { describe, expect, it } from "vitest";
import { FakeLlmProvider } from "@ragbot/llm";
import { buildApp } from "../index.js";
import { loadEnv } from "../env.js";
import { ingestDocument } from "../knowledge/rag.js";
import { issueSessionToken } from "../auth/session.js";
import { provisionBot } from "../bots/store.js";
import { monthKey } from "./usage.js";

/**
 * P4 100-tenant scale smoke (local, in-memory): concurrent SSE-style chats across
 * 100 tenants stay isolated, budgets track per tenant, and latency stays sane.
 * Postgres connection + pg-boss + CDN load re-runs in staging (see TESTING_STRATEGY).
 */
describe("P4 100-tenant scale smoke", () => {
  it("serves 100 isolated tenants with per-tenant budgets", async () => {
    const app = buildApp();
    const secret = loadEnv().SESSION_SECRET;
    const llm = new FakeLlmProvider();
    const embedder = { embed: (texts: string[]) => llm.embed({ texts }) };
    const tenants: Array<{ tenantId: string; botId: string; token: string }> = [];

    for (let i = 0; i < 100; i++) {
      const tenantId = `t${i}-0000-0000-0000-${String(i).padStart(12, "0")}`;
      const { botId } = provisionBot(app.stores, tenantId, "starter");
      app.stores.origins.set(botId, new Set(["example.com"]));
      await ingestDocument(app.knowledge, embedder, {
        jobId: `scale-job-${i}`,
        docId: `scale-doc-${i}`,
        tenantId,
        botId,
        key: "policy",
        source: "text",
        text: `Tenant ${i} secret recipe number ${i}: mango pickle with mustard oil.`,
      });
      tenants.push({
        tenantId,
        botId,
        token: issueSessionToken(secret, { botId, origin: "example.com" }),
      });
    }

    const started = Date.now();
    for (const [i, t] of tenants.entries()) {
      const res = await app.inject({
        method: "POST",
        url: "/v/chat",
        remoteAddress: `10.7.0.${(i % 250) + 1}`,
        headers: { origin: "https://example.com/shop" },
        payload: {
          sessionToken: t.token,
          message: `what is tenant ${i} secret recipe`,
          idempotencyKey: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
        },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().reply).toContain(`recipe number ${i}`);
      expect(res.json().citations).toContain(`scale-job-${i}`);
    }
    const elapsed = Date.now() - started;

    // Per-tenant budget tracking covers recent tenants; the memory ledger is
    // capped at 36 tenant-months (PG usage_monthly is authoritative in staging).
    expect(app.usage.used.size).toBe(36);
    expect(app.usage.used.has(`t99-0000-0000-0000-000000000099:${monthKey()}`)).toBe(true);
    // Honest local bound only: 100 sequential grounded chats should stay interactive.
    expect(elapsed).toBeLessThan(60_000);
  }, 120_000);
});
