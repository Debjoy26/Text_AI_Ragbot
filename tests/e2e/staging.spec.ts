import { expect, test } from "@playwright/test";

// Staging e2e — mirrors scripts/smoke.mjs through the Playwright request
// fixture: request → approve → origin → session → ingest → grounded chat →
// FAQ → publish → status → suspend → 403 → restore. Writes nothing in
// production; skipped unless the SMOKE_* env trio is set (staging gate).

const BASE = process.env.SMOKE_BASE_URL ?? "";
const CLIENT = process.env.SMOKE_CLIENT_TOKEN ?? "";
const PROVIDER = process.env.SMOKE_PROVIDER_TOKEN ?? "";
const ORIGIN = process.env.SMOKE_ORIGIN ?? "example.com";

test.describe("staging lifecycle", () => {
  test.skip(!BASE || !CLIENT || !PROVIDER, "SMOKE_BASE_URL/CLIENT_TOKEN/PROVIDER_TOKEN required");

  test("request to restore", async ({ request }) => {
    const NULLS = {
      orgName: null, industry: null, websiteUrls: ["https://example.com"], country: null, timezone: null,
      logoUrl: null, brandColor: null, billingName: null, billingEmail: null, billingPhone: null,
      billingAddress: null, taxNumber: null, contactCard: null,
    };
    async function call(label: string, path: string, opts: { method?: string; auth?: string; body?: unknown } = {}) {
      const res = await request.fetch(`${BASE}${path}`, {
        method: opts.method ?? "GET",
        headers: {
          "content-type": "application/json",
          ...(opts.auth ? { authorization: `Bearer ${opts.auth}` } : {}),
        },
        data: opts.body === undefined ? undefined : opts.body,
      });
      expect(res.status(), `${label}: HTTP ${res.status()}`).toBeLessThan(400);
      return res.json();
    }

    const health = await call("health", "/health");
    expect(health.model).toBe("gemini-3.5-flash-lite");

    const created = await call("service request", "/c/requests", {
      method: "POST",
      auth: CLIENT,
      body: {
        profile: { ...NULLS, primaryEmail: "e2e@example.com", termsVersion: "v1", termsAcceptedAt: new Date().toISOString() },
        intendedUse: "e2e",
        expectedTraffic: null,
        plannedSources: null,
        requestedPlan: null,
      },
    });
    const approved = await call("provider approve", `/p/requests/${created.requestId}/approve`, {
      method: "POST",
      auth: PROVIDER,
      body: {},
    });
    const { botId, publicWidgetId } = approved.provisioned as { botId: string; publicWidgetId: string };
    await call("add origin", `/c/bots/${botId}/origins`, {
      method: "POST",
      auth: CLIENT,
      body: { origin: ORIGIN },
    });
    const session = await call("visitor session", "/v/session", {
      method: "POST",
      body: { publicWidgetId, origin: ORIGIN, challenge: "test-turnstile-pass" },
    });
    await call("ingest", "/c/ingest", {
      method: "POST",
      auth: CLIENT,
      body: { botId, key: "e2e-policy", ingest: { source: "text", content: "E2E policy: returns within 30 days.", contentType: null } },
    });
    const chat = await call("grounded chat", "/v/chat", {
      method: "POST",
      body: { sessionToken: session.sessionToken, message: "what is the e2e policy", idempotencyKey: crypto.randomUUID() },
    });
    expect(chat.reply).toContain("30 days");
    expect(chat.citations.length).toBeGreaterThan(0);
    const faq = await call("author faq", "/c/faqs", {
      method: "POST",
      auth: CLIENT,
      body: { botId, faq: { q: "E2E question?", a: "E2E answer.", contact: null } },
    });
    await call("approve faq", `/c/faqs/${faq.faq.id}/approve`, {
      method: "POST",
      auth: CLIENT,
      body: { disclosureConfirmed: true },
    });
    await call("publish manifest", "/c/manifests/publish", { method: "POST", auth: CLIENT, body: { botId } });
    const status = await call("status active", `/m/${botId}/status`);
    expect(status.status).toBe("active");
    await call("provider suspend", `/p/subscriptions/${botId}`, {
      method: "PUT",
      auth: PROVIDER,
      body: { status: "suspended", reason: "e2e", confirm: true },
    });
    const blocked = await request.fetch(`${BASE}/v/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      data: { sessionToken: session.sessionToken, message: "hi", idempotencyKey: crypto.randomUUID() },
    });
    expect(blocked.status()).toBe(403);
    await call("provider restore", `/p/subscriptions/${botId}`, {
      method: "PUT",
      auth: PROVIDER,
      body: { status: "active", reason: "e2e done", confirm: true },
    });
  });
});
