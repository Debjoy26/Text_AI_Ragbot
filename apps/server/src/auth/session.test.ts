import { afterEach, describe, expect, it, vi } from "vitest";
import { buildApp } from "../index.js";
import { issueSessionToken, RateLimiter, verifySessionToken, verifyTurnstile } from "./session.js";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  delete process.env.TURNSTILE_SECRET;
});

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

describe("session tokens + rate limiter (unit)", () => {
  it("round-trips and rejects tampered/expired tokens", () => {
    const secret = "s3cret-min-8-chars";
    const token = issueSessionToken(secret, { botId: "b", origin: "example.com" });
    expect(verifySessionToken(secret, token).botId).toBe("b");
    const last = token[token.length - 1] === "0" ? "1" : "0";
    expect(() => verifySessionToken(secret, token.slice(0, -1) + last)).toThrow();
    const old = issueSessionToken(secret, { botId: "b", origin: "example.com", ttlSec: 1, now: 1000 });
    expect(() => verifySessionToken(secret, old, 1_000_000)).toThrow(/expired/);
  });
  it("turnstile: test tokens pass locally, real verification otherwise", async () => {
    expect(await verifyTurnstile("test-turnstile-pass")).toBe(true);
    expect(await verifyTurnstile("real-token")).toBe(false);
    expect(await verifyTurnstile(undefined)).toBe(false);
    const okFetch = (async () => new Response(JSON.stringify({ success: true }), { status: 200 })) as typeof fetch;
    expect(await verifyTurnstile("real-token", { secret: "s3cr3t", fetchImpl: okFetch })).toBe(true);
    const badFetch = (async () => new Response(JSON.stringify({ success: false }), { status: 200 })) as typeof fetch;
    expect(await verifyTurnstile("real-token", { secret: "s3cr3t", fetchImpl: badFetch })).toBe(false);
  });
  it("rate limiter allows burst then 429s with retry-after", () => {
    const limiter = new RateLimiter(2, 60_000);
    expect(limiter.allow("k").ok).toBe(true);
    expect(limiter.allow("k").ok).toBe(true);
    const third = limiter.allow("k");
    expect(third.ok).toBe(false);
    expect(third.retryAfterMs).toBeGreaterThan(0);
  });
});

describe("P3 visitor session + chat gating", () => {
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
    return provisioned;
  }

  it("issues sessions only for registered origins (challenge is per-bot opt-in)", async () => {
    const app = buildApp();
    const { publicWidgetId } = await botWithOrigin(app);
    // Default: no bot check — junk or missing challenge still passes.
    const noChallenge = await app.inject({
      method: "POST",
      url: "/v/session",
      payload: { publicWidgetId, origin: "example.com" },
    });
    expect(noChallenge.statusCode).toBe(200);
    const wrongOrigin = await app.inject({
      method: "POST",
      url: "/v/session",
      payload: { publicWidgetId, origin: "evil.com", challenge: "test-turnstile-pass" },
    });
    expect(wrongOrigin.statusCode).toBe(403);
    const ok = await app.inject({
      method: "POST",
      url: "/v/session",
      payload: { publicWidgetId, origin: "example.com", challenge: "test-turnstile-pass" },
    });
    expect(ok.statusCode).toBe(200);
    expect(typeof ok.json().sessionToken).toBe("string");
  });

  it("enforces Turnstile only when the provider enabled the bot check", async () => {
    const app = buildApp();
    const { botId, publicWidgetId } = await botWithOrigin(app);
    const payload = (challenge?: string) => ({
      publicWidgetId,
      origin: "example.com",
      ...(challenge === undefined ? {} : { challenge }),
    });
    // Off by default: junk challenge is ignored.
    const lax = await app.inject({ method: "POST", url: "/v/session", payload: payload("junk-token") });
    expect(lax.statusCode).toBe(200);
    // Provider turns the check on for this bot.
    const enabled = await app.inject({
      method: "POST", url: `/p/bots/${botId}/config`, headers: { authorization: PROVIDER },
      payload: { config: { challengeRequired: true } },
    });
    expect(enabled.statusCode).toBe(200);
    // No server Turnstile secret in tests: fail closed with a clear code, not a silent pass.
    const missing = await app.inject({ method: "POST", url: "/v/session", payload: payload() });
    expect(missing.statusCode).toBe(503);
    expect(missing.json().code).toBe("challenge_unconfigured");
    const junk = await app.inject({ method: "POST", url: "/v/session", payload: payload("junk-token") });
    expect(junk.statusCode).toBe(503);
    // With a secret + passing verification, sessions flow again.
    vi.stubEnv("TURNSTILE_SECRET", "s3cr3t");
    const fetchImpl = (async () => new Response(JSON.stringify({ success: true }), { status: 200 })) as typeof fetch;
    vi.stubGlobal("fetch", vi.fn(fetchImpl));
    try {
      const ok = await app.inject({ method: "POST", url: "/v/session", payload: payload("real-token") });
      expect(ok.statusCode).toBe(200);
      expect(typeof ok.json().sessionToken).toBe("string");
    } finally {
      vi.unstubAllGlobals();
      delete process.env.TURNSTILE_SECRET;
    }
    // Real verification that fails still 403s.
    vi.stubEnv("TURNSTILE_SECRET", "s3cr3t");
    const badFetch = (async () => new Response(JSON.stringify({ success: false }), { status: 200 })) as typeof fetch;
    vi.stubGlobal("fetch", vi.fn(badFetch));
    try {
      const bad = await app.inject({ method: "POST", url: "/v/session", payload: payload("real-token") });
      expect(bad.statusCode).toBe(403);
      expect(bad.json().code).toBe("challenge_required");
    } finally {
      vi.unstubAllGlobals();
      delete process.env.TURNSTILE_SECRET;
    }
  });

  it("chats only with a valid session on an active bot", async () => {
    const app = buildApp();
    const { botId, publicWidgetId } = await botWithOrigin(app);
    const noToken = await app.inject({
      method: "POST",
      url: "/v/chat",
      payload: {
        sessionToken: "bogus",
        message: "hi",
        idempotencyKey: "550e8400-e29b-41d4-a716-446655440000",
      },
    });
    expect(noToken.statusCode).toBe(401);

    const session = await app.inject({
      method: "POST",
      url: "/v/session",
      payload: { publicWidgetId, origin: "example.com", challenge: "test-turnstile-pass" },
    });
    // No approved knowledge yet: safe no-answer, no citations.
    const empty = await app.inject({
      method: "POST",
      url: "/v/chat",
      headers: { origin: "https://example.com/page" },
      payload: {
        sessionToken: session.json().sessionToken,
        message: "hello bot",
        idempotencyKey: "550e8400-e29b-41d4-a716-446655440000",
      },
    });
    expect(empty.statusCode).toBe(200);
    expect(empty.json().reply).toContain("don't have that information");
    expect(empty.json().citations).toEqual([]);

    // Regression: a real question containing "you" + "the" must never take the
    // thanks path ("the" is one edit from "thx") — it retrieves like anything else.
    const notThanks = await app.inject({
      method: "POST",
      url: "/v/chat",
      headers: { origin: "https://example.com/page" },
      payload: {
        sessionToken: session.json().sessionToken,
        message: "can you tell me about the existing projects?",
        idempotencyKey: "551e8400-e29b-41d4-a716-446655440000",
      },
    });
    expect(notThanks.statusCode).toBe(200);
    expect(notThanks.json().reply).not.toMatch(/You're welcome|Anytime|Happy to help/);

    // After ingestion the same question grounds in approved knowledge.
    await app.inject({
      method: "POST",
      url: "/c/ingest",
      headers: { authorization: clientAuth(TENANT_A) },
      payload: {
        botId,
        key: "policy",
        ingest: { source: "text", content: "Our refund policy allows returns within 30 days.", contentType: null },
      },
    });
    const chat = await app.inject({
      method: "POST",
      url: "/v/chat",
      headers: { origin: "https://example.com/page" },
      payload: {
        sessionToken: session.json().sessionToken,
        message: "what is the refund policy",
        idempotencyKey: "770e8400-e29b-41d4-a716-446655440000",
      },
    });
    expect(chat.statusCode).toBe(200);
    expect(chat.json().reply).toContain("30 days");
    expect(chat.json().citations.length).toBeGreaterThan(0);

    await app.inject({
      method: "PUT",
      url: `/p/subscriptions/${botId}`,
      headers: { authorization: PROVIDER },
      payload: { status: "revoked", reason: "takedown", confirm: true },
    });
    const after = await app.inject({
      method: "POST",
      url: "/v/chat",
      payload: {
        sessionToken: session.json().sessionToken,
        message: "are you still there?",
        idempotencyKey: "660e8400-e29b-41d4-a716-446655440000",
      },
    });
    expect(after.statusCode).toBe(403);
    expect(after.json().code).toBe("service-unavailable");
  });
});
