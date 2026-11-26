import { describe, expect, it } from "vitest";
import { evaluateAnswer } from "./gate.js";
import { matchFaq } from "./matcher.js";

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
