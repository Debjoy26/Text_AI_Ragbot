import { describe, expect, it, vi, afterEach } from "vitest";
import { evaluateAnswer } from "./gate.js";
import { matchFaq } from "./matcher.js";
import { createSession, postTranscribe } from "./api.js";

afterEach(() => vi.unstubAllGlobals());

const FAQS = [
  { id: "f1", q: "What is your refund policy?", a: "Returns within 30 days.", contact: null as string | null },
  { id: "f2", q: "What are your opening hours?", a: "9 to 5.", contact: null as string | null },
];

function manifest(version = 2) {
  return {
    botId: "b1",
    version,
    publishedAt: "2026-11-26T00:00:00.000Z",
    faqs: FAQS,
    signature: "sig",
  };
}

function status(over: Partial<{ status: "active" | "suspended"; validUntil: string; manifestMinVersion: number }> = {}) {
  return {
    botId: "b1",
    status: over.status ?? ("active" as const),
    validUntil: over.validUntil ?? new Date(Date.now() + 60_000).toISOString(),
    manifestMinVersion: over.manifestMinVersion ?? 2,
    signature: "sig",
  };
}

describe("deterministic matcher", () => {
  it("hits confident matches without an API call", () => {
    expect(matchFaq("what is your refund policy?", FAQS).kind).toBe("hit");
  });
  it("misses on unrelated queries", () => {
    expect(matchFaq("how do I bake sourdough bread at home?", FAQS).kind).toBe("miss");
  });
  it("treats near-ties as ambiguous (safe fallback)", () => {
    const close = [
      { id: "a", q: "reset my password now" },
      { id: "b", q: "reset my password please" },
    ];
    expect(matchFaq("reset my password", close).kind).toBe("ambiguous");
  });
});

describe("widget answer gate", () => {
  it("answers locally on fresh status + confident match", () => {
    expect(
      evaluateAnswer({ manifest: manifest(), status: status(), query: "refund policy?" }),
    ).toEqual({ kind: "local", faqId: "f1" });
  });
  it("falls back on miss or stale manifest", () => {
    expect(
      evaluateAnswer({ manifest: manifest(), status: status(), query: "sourdough bread recipe" }).kind,
    ).toBe("fallback");
    expect(
      evaluateAnswer({ manifest: manifest(1), status: status(), query: "refund policy?" }).kind,
    ).toBe("fallback");
  });
  it("surfaces the server code when session creation is refused", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ code: "challenge_required" }), { status: 403 })),
    );
    await expect(
      createSession(
        { cdnBase: "https://cdn.example.com", apiBase: "https://api.example.com", botId: "w_x" },
        { publicWidgetId: "w_x", origin: "example.com", challenge: "test-turnstile-pass" },
      ),
    ).rejects.toThrow(/challenge_required/);
  });

  it("transcribes audio and surfaces server codes", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ text: "hello bot", confidence: 0.9 }), { status: 200 })),
    );
    const cfg = { cdnBase: "https://cdn.example.com", apiBase: "https://api.example.com", botId: "w_x" };
    const out = await postTranscribe(cfg, { sessionToken: "s", botId: "w_x", mime: "audio/webm", audioBase64: "AAAA" });
    expect(out).toEqual({ text: "hello bot", confidence: 0.9 });

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ code: "forbidden" }), { status: 403 })),
    );
    await expect(
      postTranscribe(cfg, { sessionToken: "s", botId: "w_x", mime: "audio/webm", audioBase64: "AAAA" }),
    ).rejects.toThrow(/forbidden/);
  });

  it("refuses past expiry and when suspended (fail closed)", () => {
    expect(
      evaluateAnswer({
        manifest: manifest(),
        status: status({ validUntil: new Date(Date.now() - 1000).toISOString() }),
        query: "refund policy?",
      }),
    ).toMatchObject({ kind: "unavailable" });
    expect(
      evaluateAnswer({
        manifest: manifest(),
        status: status({ status: "suspended" }),
        query: "refund policy?",
      }),
    ).toMatchObject({ kind: "unavailable" });
  });
});
