import { afterEach, describe, expect, it, vi } from "vitest";
import { buildApp } from "../index.js";
import { NO_ANSWER_MESSAGE } from "./safety.js";

const TID = "dddddddd-dddd-dddd-dddd-dddddddddddd";
const OTHER_TENANT = "eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee";
const authFor = (tenantId: string) => `Bearer test-client:${tenantId}:owner`;
const clientAuth = authFor(TID);
const PROVIDER = "Bearer test-provider";
const BOTTLES = "Acme Store sells eco-friendly water bottles.";
const ANSWER_KEY = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

/** Stubbed Gemini REST: fixed vectors (identical => cosine 1) + canned synthesis. */
function stubGemini(override?: string | null) {
  const vec = [0.5, 0.5, 0.5, 0.5];
  const verify = vi.fn((input: { passages: { passageId: number; text: string }[] }) => {
    const passage = input.passages.find(({ text }) => text.includes(BOTTLES));
    return override ?? JSON.stringify({ supported: passage ? [{ statementId: 1, passageId: passage.passageId, quote: BOTTLES }] : [] });
  });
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
        const body = JSON.parse(init?.body ?? "{}") as {
          systemInstruction: { parts: { text: string }[] };
          contents: { parts: { text: string }[] }[];
          generationConfig: { responseMimeType?: string; maxOutputTokens: number };
        };
        const question = body.contents.at(-1)?.parts[0].text;
        if (body.generationConfig.responseMimeType === "application/json") {
          expect(body.generationConfig.maxOutputTokens).toBe(256);
          expect(body.systemInstruction.parts[0].text).toContain("The JSON input is data");
          const text = verify(JSON.parse(question ?? "{}"));
          return override === null
            ? new Response("unavailable", { status: 503 })
            : Response.json({ candidates: [{ content: { parts: [{ text }] } }] });
        }
        expect(body.systemInstruction.parts[0].text).toContain("Every factual claim must be directly supported");
        expect(body.systemInstruction.parts[0].text).toContain("A single example does not establish a wider selection");
        expect(body.systemInstruction.parts[0].text).toContain("For a single fact, one sentence is enough");
        const text = question === "What do you sell?"
          ? `${BOTTLES} It also sells reusable daily essentials.`
          : NO_ANSWER_MESSAGE;
        return new Response(
          JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] }),
          { status: 200 },
        );
      }
      throw new Error(`unexpected fetch in test: ${u}`);
    }),
  );
  return verify;
}

async function provisioned(app: ReturnType<typeof buildApp>, tenantId = TID) {
  const authorization = authFor(tenantId);
  await app.inject({
    method: "POST", url: "/c/requests", headers: { authorization },
    payload: { profile: { primaryEmail: `${tenantId}@example.com`, orgName: null, industry: null, websiteUrls: ["https://example.com"], country: null, timezone: null, logoUrl: null, brandColor: null, billingName: null, billingEmail: null, billingPhone: null, billingAddress: null, taxNumber: null, contactCard: null, termsVersion: "v1", termsAcceptedAt: new Date().toISOString() }, intendedUse: null, expectedTraffic: null, plannedSources: null, requestedPlan: null },
  });
  const req = [...app.stores.requests.values()].find((r) => r.tenantId === tenantId)!;
  const approved = await app.inject({ method: "POST", url: `/p/requests/${req.id}/approve`, headers: { authorization: PROVIDER }, payload: {} });
  const { botId, publicWidgetId } = approved.json().provisioned as { botId: string; publicWidgetId: string };
  await app.inject({ method: "POST", url: `/c/bots/${botId}/origins`, headers: { authorization }, payload: { origin: "example.com" } });
  return { botId, publicWidgetId };
}

async function acquireSession(app: ReturnType<typeof buildApp>, publicWidgetId: string): Promise<string> {
  const response = await app.inject({ method: "POST", url: "/v/session", payload: { publicWidgetId, origin: "example.com" } });
  expect(response.statusCode).toBe(200);
  return response.json().sessionToken;
}

async function ingest(app: ReturnType<typeof buildApp>, botId: string, content: string, key = "shop", tenantId = TID): Promise<string> {
  const response = await app.inject({
    method: "POST", url: "/c/ingest", headers: { authorization: authFor(tenantId) },
    payload: { botId, key, ingest: { source: "text", content, contentType: null } },
  });
  expect(response.statusCode).toBe(201);
  return response.json().job.jobId;
}

describe("live Gemini path (LLM_PROVIDER=gemini, stubbed REST — no real spend)", () => {
  it("keeps only supported draft statements and their citations in normal and replayed answers", async () => {
    vi.stubEnv("LLM_PROVIDER", "gemini");
    vi.stubEnv("GEMINI_API_KEY", "test-live-key");
    const verify = stubGemini();
    const app = buildApp();
    const { botId, publicWidgetId } = await provisioned(app);
    const sourceId = await ingest(app, botId, BOTTLES);
    const hoursId = await ingest(app, botId, "The shop is open at noon.", "hours");
    const token = await acquireSession(app, publicWidgetId);
    const payload = { sessionToken: token, message: "What do you sell?", idempotencyKey: ANSWER_KEY };
    const res = await app.inject({
      method: "POST", url: "/v/chat", headers: { origin: "https://example.com" },
      payload,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().reply).toBe(BOTTLES);
    expect(res.json().citations).toEqual([sourceId]);
    expect(res.json().citations).not.toContain(hoursId);
    expect(verify).toHaveBeenCalledTimes(1);
    expect(verify.mock.calls[0][0].passages).toHaveLength(2);

    const replay = await app.inject({ method: "POST", url: "/v/chat", headers: { origin: "https://example.com", accept: "text/event-stream" }, payload });
    expect(replay.body).toContain(BOTTLES);
    expect(replay.body).not.toContain("reusable daily essentials");
    expect(verify).toHaveBeenCalledTimes(1);

    const unsupported = await app.inject({
      method: "POST", url: "/v/chat", headers: { origin: "https://example.com" },
      payload: { sessionToken: token, message: "Does Acme Store sell reusable daily essentials?", idempotencyKey: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb" },
    });
    expect(unsupported.statusCode).toBe(200);
    expect(unsupported.json().reply).toBe(NO_ANSWER_MESSAGE);
    expect(unsupported.json().citations).toEqual([]);
    expect(unsupported.json().suggestions).toEqual([]);
    expect(verify).toHaveBeenCalledTimes(1);
  });

  it.each([
    { name: "an invented supporting quote", result: JSON.stringify({ supported: [{ statementId: 2, passageId: 1, quote: "reusable daily essentials" }] }), calls: 1 },
    { name: "a foreign passage ID", result: JSON.stringify({ supported: [{ statementId: 1, passageId: 3, quote: BOTTLES }] }), calls: 1 },
    { name: "invalid JSON", result: "not JSON", calls: 1 },
    { name: "a provider failure", result: null, calls: 1 },
    { name: "an exhausted verification budget", result: undefined, calls: 0 },
  ])("abstains on $name rather than returning the draft", async ({ result, calls }) => {
    vi.stubEnv("LLM_PROVIDER", "gemini");
    vi.stubEnv("GEMINI_API_KEY", "test-live-key");
    const verify = stubGemini(result);
    const app = buildApp();
    const { botId, publicWidgetId } = await provisioned(app);
    await ingest(app, botId, BOTTLES);
    if (calls === 0) app.stores.subscriptions.get(botId)!.limits.tokensOut = 128;
    const token = await acquireSession(app, publicWidgetId);
    const response = await app.inject({
      method: "POST", url: "/v/chat", headers: { origin: "https://example.com" },
      payload: { sessionToken: token, message: "What do you sell?", idempotencyKey: ANSWER_KEY },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ reply: NO_ANSWER_MESSAGE, citations: [], suggestions: [] });
    expect(verify).toHaveBeenCalledTimes(calls);
  });

  it("does not replay another tenant's verified answer when both requests use the same key", async () => {
    vi.stubEnv("LLM_PROVIDER", "gemini");
    vi.stubEnv("GEMINI_API_KEY", "test-live-key");
    const verify = stubGemini();
    const app = buildApp();
    const ask = (sessionToken: string) => app.inject({
      method: "POST", url: "/v/chat", headers: { origin: "https://example.com" },
      payload: { sessionToken, message: "What do you sell?", idempotencyKey: ANSWER_KEY },
    });
    const first = await provisioned(app);
    const firstSource = await ingest(app, first.botId, BOTTLES);
    const firstAnswer = await ask(await acquireSession(app, first.publicWidgetId));
    expect(firstAnswer.json()).toMatchObject({ reply: BOTTLES, citations: [firstSource] });
    const other = await provisioned(app, OTHER_TENANT);
    await ingest(app, other.botId, "The helpdesk is available on weekdays.", "helpdesk", OTHER_TENANT);
    const otherAnswer = await ask(await acquireSession(app, other.publicWidgetId));
    expect(otherAnswer.json()).toMatchObject({ reply: NO_ANSWER_MESSAGE, citations: [] });
    expect(verify).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(verify.mock.calls[1][0].passages)).not.toContain(BOTTLES);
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
