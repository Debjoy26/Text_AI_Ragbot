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

  it("gates transcription on provider-allowed AND client-opted-in (no injected override)", async () => {
    const app = buildApp({ voice: { transcriber: new FakeTranscriber() } });
    const { botId, publicWidgetId } = await botWithOrigin(app);
    const sessionToken = await sessionFor(app, publicWidgetId);
    const talk = (idempotencyKey: string) => app.inject({
      method: "POST", url: "/v/voice/transcribe", headers: hdr,
      payload: { botId, sessionToken, idempotencyKey, mime: "audio/webm", audioBase64: clip() },
    });

    // Closed by default.
    expect((await talk("660e8400-e29b-41d4-a716-446655440010")).statusCode).toBe(403);

    // Provider allows; client has not opted in → still closed.
    const allow = await app.inject({ method: "POST", url: `/p/bots/${botId}/voice`, headers: { authorization: PROVIDER }, payload: { allowed: true } });
    expect(allow.statusCode).toBe(200);
    expect(allow.json().effective).toBe(false);
    expect((await talk("660e8400-e29b-41d4-a716-446655440011")).statusCode).toBe(403);

    // Client opts in with a language hint → open, transcript flows.
    const opt = await app.inject({ method: "POST", url: `/c/bots/${botId}/voice`, headers: { authorization: clientAuth }, payload: { input: true, language: "bn" } });
    expect(opt.statusCode).toBe(200);
    expect(opt.json()).toMatchObject({ settings: { allowed: true, input: true, language: "bn" }, effective: true, usage: { transcribes: 0 } });
    const ok = await talk("660e8400-e29b-41d4-a716-446655440012");
    expect(ok.statusCode).toBe(200);
    expect(ok.json().text.length).toBeGreaterThan(0);

    // Kill switch: provider flips allowed off → closed immediately.
    const kill = await app.inject({ method: "POST", url: `/p/bots/${botId}/voice`, headers: { authorization: PROVIDER }, payload: { allowed: false } });
    expect(kill.json().effective).toBe(false);
    expect((await talk("660e8400-e29b-41d4-a716-446655440013")).statusCode).toBe(403);
  });

  it("isolates voice settings per tenant and to owners", async () => {
    const app = buildApp();
    const { botId } = await botWithOrigin(app);
    const member = `Bearer test-client:${TID}:member`;
    const otherTenant = "eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee";
    const otherAuth = `Bearer test-client:${otherTenant}:owner`;

    const denied = await app.inject({ method: "POST", url: `/c/bots/${botId}/voice`, headers: { authorization: member }, payload: { input: true } });
    expect(denied.statusCode).toBe(403);

    const cross = await app.inject({ method: "POST", url: `/c/bots/${botId}/voice`, headers: { authorization: otherAuth }, payload: { input: true } });
    expect(cross.statusCode).toBe(403);
    const crossRead = await app.inject({ method: "GET", url: `/c/bots/${botId}/voice`, headers: { authorization: otherAuth } });
    expect(crossRead.statusCode).toBe(403);

    const badLang = await app.inject({ method: "POST", url: `/c/bots/${botId}/voice`, headers: { authorization: clientAuth }, payload: { input: true, language: "not-a-lang!!" } });
    expect(badLang.statusCode).toBe(400);

    const missing = await app.inject({ method: "GET", url: "/p/bots/nope/voice", headers: { authorization: PROVIDER } });
    expect(missing.statusCode).toBe(404);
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

