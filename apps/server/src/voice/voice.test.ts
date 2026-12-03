import { afterEach, describe, expect, it, vi } from "vitest";
import { FakeTranscriber } from "@ragbot/speech";
import { buildApp } from "../index.js";

const TID = "dddddddd-dddd-dddd-dddd-dddddddddddd";
const clientAuth = `Bearer test-client:${TID}:owner`;
const PROVIDER = "Bearer test-provider";
const PROFILE = {
  primaryEmail: "owner@example.com", orgName: null, industry: null, websiteUrls: ["https://example.com"],
  country: null, timezone: null, logoUrl: null, brandColor: null, billingName: null, billingEmail: null,
  billingPhone: null, billingAddress: null, taxNumber: null, contactCard: null,
  termsVersion: "v1", termsAcceptedAt: "2026-11-26T00:00:00.000Z",
};

async function botWithOrigin(app: ReturnType<typeof buildApp>) {
  await app.inject({
    method: "POST", url: "/c/requests", headers: { authorization: clientAuth },
    payload: { profile: PROFILE, intendedUse: null, expectedTraffic: null, plannedSources: null, requestedPlan: null },
  });
  const req = [...app.stores.requests.values()].find((r) => r.tenantId === TID)!;
  const approved = await app.inject({ method: "POST", url: `/p/requests/${req.id}/approve`, headers: { authorization: PROVIDER }, payload: {} });
  const provisioned = approved.json().provisioned as { botId: string; publicWidgetId: string };
  await app.inject({
    method: "POST", url: `/c/bots/${provisioned.botId}/origins`, headers: { authorization: clientAuth },
    payload: { origin: "example.com" },
  });
  return provisioned;
}

async function sessionFor(app: ReturnType<typeof buildApp>, publicWidgetId: string): Promise<string> {
  const res = await app.inject({
    method: "POST", url: "/v/session",
    payload: { publicWidgetId, origin: "example.com" },
  });
  expect(res.statusCode).toBe(200);
  return res.json().sessionToken as string;
}

const clip = (text = "hello audio") => Buffer.from(text).toString("base64");
const hdr = { origin: "https://example.com/page" };

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("POST /v/voice/transcribe (V1 M2)", () => {
  it("is disabled by default — fail closed until V1.6 flags land", async () => {
    const app = buildApp();
    const { botId, publicWidgetId } = await botWithOrigin(app);
    const sessionToken = await sessionFor(app, publicWidgetId);
    const res = await app.inject({
      method: "POST", url: "/v/voice/transcribe", headers: hdr,
      payload: { botId, sessionToken, idempotencyKey: "550e8400-e29b-41d4-a716-446655440000", mime: "audio/webm", audioBase64: clip() },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().code).toBe("forbidden");
  });

  it("accepts the public widget id the widget actually knows", async () => {
    const app = buildApp({ voice: { transcriber: new FakeTranscriber(), voiceEnabled: () => true } });
    const { publicWidgetId } = await botWithOrigin(app);
    const sessionToken = await sessionFor(app, publicWidgetId);
    const res = await app.inject({
      method: "POST", url: "/v/voice/transcribe", headers: hdr,
      payload: { botId: publicWidgetId, sessionToken, idempotencyKey: "554e8400-e29b-41d4-a716-446655440004", mime: "audio/webm", audioBase64: clip() },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().text.length).toBeGreaterThan(0);
  });

  it("rejects bad sessions, cross-bot sessions, and origin mismatch", async () => {
    const app = buildApp({ voice: { transcriber: new FakeTranscriber(), voiceEnabled: () => true } });
    const { botId, publicWidgetId } = await botWithOrigin(app);
    const sessionToken = await sessionFor(app, publicWidgetId);
    const body = { botId, sessionToken, idempotencyKey: "550e8400-e29b-41d4-a716-446655440000", mime: "audio/webm", audioBase64: clip() };

    const noToken = await app.inject({ method: "POST", url: "/v/voice/transcribe", headers: hdr, payload: { ...body, sessionToken: "bogus" } });
    expect(noToken.statusCode).toBe(401);

    const crossBot = await app.inject({ method: "POST", url: "/v/voice/transcribe", headers: hdr, payload: { ...body, botId: "other-bot" } });
    expect(crossBot.statusCode).toBe(403);

    const evilOrigin = await app.inject({
      method: "POST", url: "/v/voice/transcribe", headers: { origin: "https://evil.com/" }, payload: body,
    });
    expect(evilOrigin.statusCode).toBe(403);
  });

  it("transcribes with the injected provider and returns editable text", async () => {
    const app = buildApp({ voice: { transcriber: new FakeTranscriber(), voiceEnabled: () => true } });
    const { botId, publicWidgetId } = await botWithOrigin(app);
    const sessionToken = await sessionFor(app, publicWidgetId);
    const res = await app.inject({
      method: "POST", url: "/v/voice/transcribe", headers: hdr,
      payload: { botId, sessionToken, idempotencyKey: "550e8400-e29b-41d4-a716-446655440000", mime: "audio/webm", audioBase64: clip() },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().text.length).toBeGreaterThan(0);
    expect(typeof res.json().confidence).toBe("number");
  });

  it("rejects bad mime and oversize clips before any provider call", async () => {
    let calls = 0;
    const counting = new FakeTranscriber();
    const orig = counting.transcribe.bind(counting);
    counting.transcribe = (async (...a: Parameters<typeof orig>) => { calls++; return orig(...a); }) as typeof orig;
    const app = buildApp({ voice: { transcriber: counting, voiceEnabled: () => true } });
    const { botId, publicWidgetId } = await botWithOrigin(app);
    const sessionToken = await sessionFor(app, publicWidgetId);

    const badMime = await app.inject({
      method: "POST", url: "/v/voice/transcribe", headers: hdr,
      payload: { botId, sessionToken, idempotencyKey: "551e8400-e29b-41d4-a716-446655440001", mime: "audio/mpeg", audioBase64: clip() },
    });
    expect(badMime.statusCode).toBe(400);

    // 2.5 MiB raw → ~3.3 MB base64: passes the transport bodyLimit but fails
    // the contract cap, so the provider is never touched. (Fastify's own
    // bodyLimit + the in-handler byte check stand behind it as backstops.)
    const big = await app.inject({
      method: "POST", url: "/v/voice/transcribe", headers: hdr,
      payload: { botId, sessionToken, idempotencyKey: "550e8400-e29b-41d4-a716-446655440000", mime: "audio/webm", audioBase64: Buffer.alloc(Math.floor(2.5 * 1024 * 1024), 7).toString("base64") },
    });
    expect(big.statusCode).toBe(400);
    expect(calls).toBe(0);
  });

  it("replays the same idempotency key without spending budget or provider twice", async () => {
    let calls = 0;
    const counting = new FakeTranscriber();
    const orig = counting.transcribe.bind(counting);
    counting.transcribe = (async (...a: Parameters<typeof orig>) => { calls++; return orig(...a); }) as typeof orig;
    const app = buildApp({ voice: { transcriber: counting, voiceEnabled: () => true } });
    const { botId, publicWidgetId } = await botWithOrigin(app);
    const sessionToken = await sessionFor(app, publicWidgetId);
    const payload = { botId, sessionToken, idempotencyKey: "552e8400-e29b-41d4-a716-446655440002", mime: "audio/webm", audioBase64: clip() };
    const first = await app.inject({ method: "POST", url: "/v/voice/transcribe", headers: hdr, payload });
    expect(first.statusCode).toBe(200);
    const second = await app.inject({ method: "POST", url: "/v/voice/transcribe", headers: hdr, payload });
    expect(second.statusCode).toBe(200);
    expect(second.json()).toEqual(first.json());
    expect(calls).toBe(1);
  });

  it("forwards the request language hint to the transcriber", async () => {
    let seen: unknown;
    const app = buildApp({
      voice: {
        voiceEnabled: () => true,
        transcriber: { transcribe: async (...a: unknown[]) => { seen = a[2]; return { text: "ashakori bhalo achho?", confidence: null }; } },
      },
    });
    const { botId, publicWidgetId } = await botWithOrigin(app);
    const sessionToken = await sessionFor(app, publicWidgetId);
    const res = await app.inject({
      method: "POST", url: "/v/voice/transcribe", headers: hdr,
      payload: { botId, sessionToken, idempotencyKey: "553e8400-e29b-41d4-a716-446655440003", mime: "audio/webm", audioBase64: clip(), language: "bn" },
    });
    expect(res.statusCode).toBe(200);
    expect(seen).toEqual({ language: "bn" });
  });

  it("maps provider failure to transcribe_failed with text fallback hint", async () => {
    const app = buildApp({
      voice: {
        voiceEnabled: () => true,
        transcriber: { transcribe: async () => { throw new Error("transcribe failed: 503"); } },
      },
    });
    const { botId, publicWidgetId } = await botWithOrigin(app);
    const sessionToken = await sessionFor(app, publicWidgetId);
    const res = await app.inject({
      method: "POST", url: "/v/voice/transcribe", headers: hdr,
      payload: { botId, sessionToken, idempotencyKey: "550e8400-e29b-41d4-a716-446655440000", mime: "audio/webm", audioBase64: clip() },
    });
    expect(res.statusCode).toBe(502);
    expect(res.json().code).toBe("transcribe_failed");
  });
});

