import { afterEach, describe, expect, it, vi } from "vitest";
import { buildApp } from "./index.js";

const TID = "dddddddd-dddd-dddd-dddd-dddddddddddd";
const clientAuth = `Bearer test-client:${TID}:owner`;
const PROVIDER = "Bearer test-provider";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

/** Stubbed Gemini REST: fixed vectors (identical => cosine 1) + canned synthesis. */
function stubGemini() {
  const vec = [0.5, 0.5, 0.5, 0.5];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: unknown, init?: { body?: string }) => {
      const u = String(url);
      if (u.includes("batchEmbedContents")) {
        const body = JSON.parse((init?.body as string) ?? "{}") as { requests?: unknown[] };
        const n = body.requests?.length ?? 1;
        return new Response(JSON.stringify({ embeddings: Array.from({ length: n }, () => ({ values: vec })) }), {
          status: 200,
        });
      }
      if (u.includes(":generateContent")) {
        return new Response(
          JSON.stringify({ candidates: [{ content: { parts: [{ text: "LIVE-SYNTHESIZED-ANSWER about water bottles" }] } }] }),
          { status: 200 },
        );
      }
      throw new Error(`unexpected fetch in test: ${u}`);
    }),
  );
}

async function provisioned(app: ReturnType<typeof buildApp>) {
  await app.inject({
    method: "POST", url: "/c/requests", headers: { authorization: clientAuth },
    payload: { profile: { primaryEmail: "owner@example.com", orgName: null, industry: null, websiteUrls: ["https://example.com"], country: null, timezone: null, logoUrl: null, brandColor: null, billingName: null, billingEmail: null, billingPhone: null, billingAddress: null, taxNumber: null, contactCard: null, termsVersion: "v1", termsAcceptedAt: new Date().toISOString() }, intendedUse: null, expectedTraffic: null, plannedSources: null, requestedPlan: null },
  });
  const req = [...app.stores.requests.values()].find((r) => r.tenantId === TID)!;
  const approved = await app.inject({ method: "POST", url: `/p/requests/${req.id}/approve`, headers: { authorization: PROVIDER }, payload: {} });
  const { botId, publicWidgetId } = approved.json().provisioned as { botId: string; publicWidgetId: string };
  await app.inject({ method: "POST", url: `/c/bots/${botId}/origins`, headers: { authorization: clientAuth }, payload: { origin: "example.com" } });
  return { botId, publicWidgetId };
}

describe("live Gemini path (LLM_PROVIDER=gemini, stubbed REST — no real spend)", () => {
  it("grounds chat in real embeddings and returns synthesized text, not a chunk dump", async () => {
    vi.stubEnv("LLM_PROVIDER", "gemini");
    vi.stubEnv("GEMINI_API_KEY", "test-live-key");
    stubGemini();
    const app = buildApp();
    const { botId, publicWidgetId } = await provisioned(app);
    const ing = await app.inject({
      method: "POST", url: "/c/ingest", headers: { authorization: clientAuth },
      payload: { botId, key: "shop", ingest: { source: "text", content: "Acme Store sells eco-friendly water bottles.", contentType: null } },
    });
    expect(ing.statusCode).toBe(201);
    const session = await app.inject({ method: "POST", url: "/v/session", payload: { publicWidgetId, origin: "example.com", challenge: "test-turnstile-pass" } });
    const token = session.json().sessionToken as string;
    const res = await app.inject({
      method: "POST", url: "/v/chat", headers: { origin: "https://example.com" },
      payload: { sessionToken: token, message: "What do you sell?", idempotencyKey: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().reply).toContain("LIVE-SYNTHESIZED-ANSWER");
    expect(res.json().citations.length).toBeGreaterThan(0);
  });

  it("degrades to structured bullets (never a hallucination) when generation fails", async () => {
    vi.stubEnv("LLM_PROVIDER", "gemini");
    vi.stubEnv("GEMINI_API_KEY", "test-live-key");
    const vec = [0.5, 0.5, 0.5, 0.5];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: unknown) => {
        if (String(url).includes("batchEmbedContents")) {
          return new Response(JSON.stringify({ embeddings: [{ values: vec }] }), { status: 200 });
        }
        return new Response("boom", { status: 500 });
      }),
    );
    const app = buildApp();
    const { botId, publicWidgetId } = await provisioned(app);
    await app.inject({
      method: "POST", url: "/c/ingest", headers: { authorization: clientAuth },
      payload: { botId, key: "shop", ingest: { source: "text", content: "Acme Store sells eco-friendly water bottles.", contentType: null } },
    });
    const session = await app.inject({ method: "POST", url: "/v/session", payload: { publicWidgetId, origin: "example.com", challenge: "test-turnstile-pass" } });
    const token = session.json().sessionToken as string;
    const res = await app.inject({
      method: "POST", url: "/v/chat", headers: { origin: "https://example.com" },
      payload: { sessionToken: token, message: "What do you sell?", idempotencyKey: "cccccccc-cccc-4ccc-8ccc-cccccccccccc" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().reply).toContain("Here's a quick overview");
    expect(res.json().citations.length).toBeGreaterThan(0);
  });

  it("fails closed (503, no fake fallback) in gemini mode without any key", async () => {
    vi.stubEnv("LLM_PROVIDER", "gemini");
    vi.stubEnv("GEMINI_API_KEY", "");
    stubGemini();
    const app = buildApp();
    const { publicWidgetId } = await provisioned(app);
    const session = await app.inject({ method: "POST", url: "/v/session", payload: { publicWidgetId, origin: "example.com", challenge: "test-turnstile-pass" } });
    const token = session.json().sessionToken as string;
    const res = await app.inject({
      method: "POST", url: "/v/chat", headers: { origin: "https://example.com" },
      payload: { sessionToken: token, message: "What do you sell?", idempotencyKey: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb" },
    });
    expect(res.statusCode).toBe(503);
    expect(res.json().code).toBe("key_misconfigured");
  });
});
