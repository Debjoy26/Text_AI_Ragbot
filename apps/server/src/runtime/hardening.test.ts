import { describe, expect, it } from "vitest";
import { buildApp } from "../index.js";
import { issueSessionToken, originMatches, verifySessionToken, verifyTurnstile } from "../auth/session.js";
import { IdempotencyCache } from "./idempotency.js";
import { loadEnv } from "../env.js";
import { clientContextFromHeader, providerContextFromHeader } from "../auth/auth.js";

const TENANT_A = "11111111-1111-1111-1111-111111111111";
const clientAuth = (t: string, r = "owner") => `Bearer test-client:${t}:${r}`;
const PROVIDER = "Bearer test-provider";

const PROFILE = {
  primaryEmail: "owner@example.com",
  orgName: null,
  industry: null,
  websiteUrls: ["https://example.com"],
  country: null,
  timezone: null,
  logoUrl: null,
  brandColor: null,
  billingName: null,
  billingEmail: null,
  billingPhone: null,
  billingAddress: null,
  taxNumber: null,
  contactCard: null,
  termsVersion: "v1",
  termsAcceptedAt: "2026-11-26T00:00:00.000Z",
};

async function botWithOrigin(app: ReturnType<typeof buildApp>) {
  await app.inject({
    method: "POST",
    url: "/c/requests",
    headers: { authorization: clientAuth(TENANT_A) },
    payload: {
      profile: PROFILE,
      intendedUse: null,
      expectedTraffic: null,
      plannedSources: null,
      requestedPlan: null,
    },
  });
  const req = [...app.stores.requests.values()].find((r) => r.tenantId === TENANT_A);
  const approved = await app.inject({
    method: "POST",
    url: `/p/requests/${req?.id}/approve`,
    headers: { authorization: PROVIDER },
    payload: {},
  });
  const provisioned = approved.json().provisioned as { botId: string; publicWidgetId: string };
  await app.inject({
    method: "POST",
    url: `/c/bots/${provisioned.botId}/origins`,
    headers: { authorization: clientAuth(TENANT_A) },
    payload: { origin: "example.com" },
  });
  const session = await app.inject({
    method: "POST",
    url: "/v/session",
    payload: { publicWidgetId: provisioned.publicWidgetId, origin: "example.com", challenge: "test-turnstile-pass" },
  });
  return { ...provisioned, sessionToken: session.json().sessionToken as string };
}

describe("origin binding (exact hostname)", () => {
  it("rejects lookalike and subdomain-spoofed origins", () => {
    expect(originMatches("https://example.com/page", "example.com")).toBe(true);
    expect(originMatches("https://evilexample.com/x", "example.com")).toBe(false);
    expect(originMatches("https://example.com.evil.com/x", "example.com")).toBe(false);
    expect(originMatches("https://sub.example.com/x", "example.com")).toBe(false);
    expect(originMatches(undefined, "example.com")).toBe(true);
  });

  it("blocks spoofed Origin headers on chat", async () => {
    const app = buildApp();
    const { sessionToken } = await botWithOrigin(app);
    const res = await app.inject({
      method: "POST",
      url: "/v/chat",
      headers: { origin: "https://evilexample.com/x" },
      payload: {
        sessionToken,
        message: "hi",
        idempotencyKey: "c10e8400-e29b-41d4-a716-446655440000",
      },
    });
    expect(res.statusCode).toBe(403);
  });
});

describe("idempotent chat", () => {
  it("replays cached responses without consuming budget twice", async () => {
    const app = buildApp();
    const { botId, sessionToken } = await botWithOrigin(app);
    const key = "c20e8400-e29b-41d4-a716-446655440000";
    const payload = { sessionToken, message: "hello", idempotencyKey: key };
    const first = await app.inject({ method: "POST", url: "/v/chat", payload });
    expect(first.statusCode).toBe(200);
    const second = await app.inject({ method: "POST", url: "/v/chat", payload });
    expect(second.statusCode).toBe(200);
    // Same answer replayed; auditCount differs by design (replays don't re-consume).
    expect(second.json().reply).toBe(first.json().reply);
    expect(second.json().citations).toEqual(first.json().citations);
    const sub = app.stores.subscriptions.get(botId)!;
    expect(app.usage.peek(sub.tenantId as string).messages).toBe(1);
  });

  it("evicts expired entries (unit)", () => {
    const cache = new IdempotencyCache<string>(2, 1000);
    cache.set("a", "x", 0);
    expect(cache.get("a", 500)).toBe("x");
    expect(cache.get("a", 5000)).toBeUndefined();
  });
});

describe("SSE chat stream", () => {
  it("streams token frames plus a done frame with citations", async () => {
    const app = buildApp();
    const { sessionToken } = await botWithOrigin(app);
    await app.inject({
      method: "POST",
      url: "/c/ingest",
      headers: { authorization: clientAuth(TENANT_A) },
      payload: {
        botId: [...app.stores.bots.values()][0].botId,
        key: "sse-doc",
        ingest: { source: "text", content: "Streaming replies arrive token by token here.", contentType: null },
      },
    });
    const res = await app.inject({
      method: "POST",
      url: "/v/chat",
      headers: { accept: "text/event-stream" },
      payload: {
        sessionToken,
        message: "how do streaming replies arrive",
        idempotencyKey: "c30e8400-e29b-41d4-a716-446655440000",
      },
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("text/event-stream");
    expect(res.body).toContain("event: token");
    expect(res.body).toContain("event: done");
    expect(res.body).toContain("citations");
  });
});

describe("proxy, CORS, headers", () => {
  it("echoes CORS only for allowlisted portal origins and sets security headers", async () => {
    const app = buildApp();
    await app.ready();
    const ok = await app.inject({
      method: "GET",
      url: "/health",
      headers: { origin: "http://localhost:5173" },
    });
    expect(ok.headers["access-control-allow-origin"]).toBe("http://localhost:5173");
    expect(ok.headers["x-content-type-options"]).toBe("nosniff");
    expect(ok.headers["x-frame-options"]).toBe("DENY");
    const evil = await app.inject({
      method: "GET",
      url: "/health",
      headers: { origin: "https://evil.example" },
    });
    expect(evil.headers["access-control-allow-origin"]).toBeUndefined();
    expect(ok.headers["x-ragbot-version"]).toBeTruthy();
  });

  it("reflects any client origin on the public widget surface, keeps APIs allowlisted", async () => {
    const app = buildApp();
    await app.ready();
    // Visitor paths: any website origin is accepted at the CORS layer
    // (the real gates are bot-registered origins + HMAC sessions, tested above).
    const visitor = await app.inject({
      method: "POST",
      url: "/v/session",
      headers: { origin: "https://brand-new-client.example" },
      payload: { publicWidgetId: "w_missing", origin: "https://brand-new-client.example", challenge: "test-turnstile-pass" },
    });
    expect(visitor.headers["access-control-allow-origin"]).toBe("https://brand-new-client.example");
    const manifest = await app.inject({
      method: "GET",
      url: "/m/some-bot/status",
      headers: { origin: "https://brand-new-client.example" },
    });
    expect(manifest.headers["access-control-allow-origin"]).toBe("https://brand-new-client.example");
    // Preflight on the visitor path succeeds with the reflected origin.
    const preflight = await app.inject({
      method: "OPTIONS",
      url: "/v/chat",
      headers: { origin: "https://brand-new-client.example", "access-control-request-method": "POST" },
    });
    expect(preflight.statusCode).toBe(204);
    expect(preflight.headers["access-control-allow-origin"]).toBe("https://brand-new-client.example");
    // Client + provider APIs stay strict.
    const apiCall = await app.inject({
      method: "GET",
      url: "/c/bots",
      headers: { origin: "https://brand-new-client.example" },
    });
    expect(apiCall.headers["access-control-allow-origin"]).toBeUndefined();
  });
});

describe("session clock skew", () => {
  it("tolerates 30s of skew, then expires", () => {
    const secret = "hardening-test-secret";
    const token = issueSessionToken(secret, { botId: "b", origin: "example.com", ttlSec: 60, now: 1_000 });
    expect(() => verifySessionToken(secret, token, 61_000 + 20_000)).not.toThrow();
    expect(() => verifySessionToken(secret, token, 61_000 + 60_000)).toThrow(/expired/);
  });
});

describe("production guards (debug mode off)", () => {
  const OLD = process.env.NODE_ENV;
  it("refuses dev secrets, test tokens, and test challenges in production", async () => {
    process.env.NODE_ENV = "production";
    try {
      expect(() => loadEnv({ NODE_ENV: "production" })).toThrow(/production/);
      expect(() =>
        clientContextFromHeader("Bearer test-client:11111111-1111-1111-1111-111111111111:owner"),
      ).toThrow(/production/);
      expect(() => providerContextFromHeader("Bearer test-provider")).toThrow(/production/);
      expect(await verifyTurnstile("test-turnstile-pass")).toBe(false);
    } finally {
      if (OLD === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = OLD;
    }
  });
  it("refuses the transaction-mode pooler", () => {
    process.env.STORE_BACKEND = "pg";
    process.env.SESSION_POOLER_URL = "postgres://u:p@host:6543/db";
    try {
      expect(() => buildApp()).toThrow(/:6543/);
    } finally {
      delete process.env.STORE_BACKEND;
      delete process.env.SESSION_POOLER_URL;
    }
  });
});

describe("authenticated-route rate limiting", () => {
  it("429s past 120/min per IP on non-visitor routes", async () => {
    const app = buildApp();
    let last = 0;
    for (let i = 0; i < 121; i++) {
      const res = await app.inject({ method: "GET", url: "/m/nope/status" });
      last = res.statusCode;
    }
    expect(last).toBe(429);
  });
});

describe("unanswered queue", () => {
  it("records no-answer questions for client review, tenant-scoped", async () => {
    const app = buildApp();
    const { botId, sessionToken } = await botWithOrigin(app);
    await app.inject({
      method: "POST",
      url: "/v/chat",
      payload: {
        sessionToken,
        message: "an unanswerable question about zyxwvu",
        idempotencyKey: "c40e8400-e29b-41d4-a716-446655440000",
      },
    });
    const mine = await app.inject({
      method: "GET",
      url: `/c/unanswered?botId=${botId}`,
      headers: { authorization: clientAuth(TENANT_A) },
    });
    expect(mine.json().unanswered.length).toBeGreaterThan(0);
    const other = await app.inject({
      method: "GET",
      url: `/c/unanswered?botId=${botId}`,
      headers: { authorization: clientAuth("22222222-2222-2222-2222-222222222222") },
    });
    expect(other.json().unanswered).toEqual([]);
  });
});
