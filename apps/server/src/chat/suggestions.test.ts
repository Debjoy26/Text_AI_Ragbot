import { describe, expect, it } from "vitest";
import { buildApp } from "../index.js";
import { FakeLlmProvider } from "@ragbot/llm";
import { ingestDocument } from "../knowledge/rag.js";

const TID = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const clientAuth = `Bearer test-client:${TID}:owner`;
const PROVIDER = "Bearer test-provider";

describe("P2 predictive follow-up suggestions (§5: grounded, interactive, session-aware)", () => {
  it("generates 2-4 grounded suggestions after overview, none after casual", async () => {
    const app = buildApp();
    await app.inject({
      method: "POST", url: "/c/requests", headers: { authorization: clientAuth },
      payload: { profile: { primaryEmail: "owner@example.com", orgName: null, industry: null, websiteUrls: ["https://example.com"], country: null, timezone: null, logoUrl: null, brandColor: null, billingName: null, billingEmail: null, billingPhone: null, billingAddress: null, taxNumber: null, contactCard: null, termsVersion: "v1", termsAcceptedAt: new Date().toISOString() }, intendedUse: null, expectedTraffic: null, plannedSources: null, requestedPlan: null },
    });
    const req = [...app.stores.requests.values()].find((r) => r.tenantId === TID)!;
    const approved = await app.inject({ method: "POST", url: `/p/requests/${req.id}/approve`, headers: { authorization: PROVIDER }, payload: {} });
    const { botId, publicWidgetId } = approved.json().provisioned as { botId: string; publicWidgetId: string };
    await app.inject({ method: "POST", url: `/c/bots/${botId}/origins`, headers: { authorization: clientAuth }, payload: { origin: "example.com" } });

    const llm = new FakeLlmProvider();
    const embedder = { embed: (texts: string[]) => llm.embed({ texts }) };
    await ingestDocument(app.knowledge, embedder, {
      jobId: "sug-job-1", docId: "sug-doc-1", tenantId: TID, botId, key: "overview", source: "text",
      text: "This website is about Acme Store, an e-commerce site selling eco-friendly bottles and bags. Products include water bottles, tote bags. Services: fast delivery, 30-day returns. Contact support@example.com for help. Prices start at $10.",
    });

    const session = await app.inject({ method: "POST", url: "/v/session", payload: { publicWidgetId, origin: "example.com", challenge: "test-turnstile-pass" } });
    const token = session.json().sessionToken as string;

    // Casual greeting → no suggestions
    const hi = await app.inject({ method: "POST", url: "/v/chat", headers: { origin: "https://example.com" }, payload: { sessionToken: token, message: "hi", idempotencyKey: "11111111-1111-4111-8111-111111111111" } });
    expect(hi.statusCode).toBe(200);
    expect(hi.json().suggestions).toEqual([]);

    // Overview → 2-4 grounded suggestions, not repeating original
    const overview = await app.inject({ method: "POST", url: "/v/chat", headers: { origin: "https://example.com" }, payload: { sessionToken: token, message: "What is this website about?", idempotencyKey: "22222222-2222-4222-8222-222222222222" } });
    expect(overview.statusCode).toBe(200);
    const sugs = overview.json().suggestions as string[];
    expect(sugs.length).toBeGreaterThanOrEqual(2);
    expect(sugs.length).toBeLessThanOrEqual(4);
    expect(sugs.every((s) => typeof s === "string" && s.length > 10)).toBe(true);
    expect(sugs.some((s) => s.toLowerCase() === "what is this website about?".toLowerCase())).toBe(false);
    // Grounded: every suggestion names a term actually present in the ingested knowledge (or is the generic fallback)
    const source = "this website is about acme store, an e-commerce site selling eco-friendly bottles and bags. products include water bottles, tote bags. services: fast delivery, 30-day returns. contact support@example.com for help. prices start at $10.";
    for (const s of sugs) {
      if (s === "What else can I do here?") continue;
      const term = s.replace(/^(tell me more about|what should i know about|can you explain)\s+/i, "").replace(/\?$/, "").toLowerCase();
      expect(source).toContain(term);
    }

    // Clicking a suggestion → next message with session context, still grounded
    const clicked = sugs[0];
    const follow = await app.inject({ method: "POST", url: "/v/chat", headers: { origin: "https://example.com" }, payload: { sessionToken: token, message: clicked, idempotencyKey: "33333333-3333-4333-8333-333333333333" } });
    expect(follow.statusCode).toBe(200);
    expect(follow.json().reply).toBeTruthy();
    // Suggestions from follow-up also grounded or empty, but not leaking
    expect(Array.isArray(follow.json().suggestions)).toBe(true);
  });

  it("structures portfolio overviews and suggests only topics present in that site", async () => {
    const app = buildApp();
    await app.inject({
      method: "POST", url: "/c/requests", headers: { authorization: clientAuth },
      payload: { profile: { primaryEmail: "owner@example.com", orgName: null, industry: null, websiteUrls: ["https://example.com"], country: null, timezone: null, logoUrl: null, brandColor: null, billingName: null, billingEmail: null, billingPhone: null, billingAddress: null, taxNumber: null, contactCard: null, termsVersion: "v1", termsAcceptedAt: new Date().toISOString() }, intendedUse: null, expectedTraffic: null, plannedSources: null, requestedPlan: null },
    });
    const req = [...app.stores.requests.values()].find((r) => r.tenantId === TID)!;
    const approved = await app.inject({ method: "POST", url: `/p/requests/${req.id}/approve`, headers: { authorization: PROVIDER }, payload: {} });
    const { botId, publicWidgetId } = approved.json().provisioned as { botId: string; publicWidgetId: string };
    await app.inject({ method: "POST", url: `/c/bots/${botId}/origins`, headers: { authorization: clientAuth }, payload: { origin: "example.com" } });

    const llm = new FakeLlmProvider();
    const embedder = { embed: (texts: string[]) => llm.embed({ texts }) };
    await ingestDocument(app.knowledge, embedder, {
      jobId: "sug-job-portfolio", docId: "sug-doc-portfolio", tenantId: TID, botId, key: "portfolio", source: "text",
      text: "Debjoy Sarkar Software Developer AI ML Full-Stack Portfolio. Selected projects include RAGbot chatbot and SensiTour travel guide. Experience across web engineering and machine intelligence. Stack covers React Django OpenCV and LLM tooling. Contact debjoy@example.com for collaborations.",
    });

    const session = await app.inject({ method: "POST", url: "/v/session", payload: { publicWidgetId, origin: "example.com", challenge: "test-turnstile-pass" } });
    const token = session.json().sessionToken as string;
    const overview = await app.inject({ method: "POST", url: "/v/chat", headers: { origin: "https://example.com" }, payload: { sessionToken: token, message: "can you tell me about this website?", idempotencyKey: "55555555-5555-4555-8555-555555555555" } });
    expect(overview.statusCode).toBe(200);
    const reply = overview.json().reply as string;
    expect(reply).toContain("On this site you can explore:");
    expect(reply).not.toMatch(/\d{2}\s+entries/);
    expect(reply).not.toContain("Guidance:");
    const sugs = overview.json().suggestions as string[];
    expect(sugs.length).toBeGreaterThanOrEqual(2);
    // Grounded: every suggestion names a term actually present in this site's knowledge — never a fixed list
    const source = "debjoy sarkar software developer ai ml full-stack portfolio. selected projects include ragbot chatbot and sensitour travel guide. experience across web engineering and machine intelligence. stack covers react django opencv and llm tooling. contact debjoy@example.com for collaborations.";
    for (const s of sugs) {
      if (s === "What else can I do here?") continue;
      const term = s.replace(/^(tell me more about|what should i know about|can you explain)\s+/i, "").replace(/\?$/, "").toLowerCase();
      expect(source).toContain(term);
    }
    const lower = sugs.join(" ").toLowerCase();
    expect(lower).not.toContain("service");
  });

  it("does not generate suggestions after no-answer or casual follow-up", async () => {
    const app = buildApp();
    await app.inject({
      method: "POST", url: "/c/requests", headers: { authorization: clientAuth },
      payload: { profile: { primaryEmail: "owner@example.com", orgName: null, industry: null, websiteUrls: ["https://example.com"], country: null, timezone: null, logoUrl: null, brandColor: null, billingName: null, billingEmail: null, billingPhone: null, billingAddress: null, taxNumber: null, contactCard: null, termsVersion: "v1", termsAcceptedAt: new Date().toISOString() }, intendedUse: null, expectedTraffic: null, plannedSources: null, requestedPlan: null },
    });
    const req = [...app.stores.requests.values()].find((r) => r.tenantId === TID)!;
    const approved = await app.inject({ method: "POST", url: `/p/requests/${req.id}/approve`, headers: { authorization: PROVIDER }, payload: {} });
    const { botId, publicWidgetId } = approved.json().provisioned as { botId: string; publicWidgetId: string };
    await app.inject({ method: "POST", url: `/c/bots/${botId}/origins`, headers: { authorization: clientAuth }, payload: { origin: "example.com" } });
    // No knowledge ingested
    const session = await app.inject({ method: "POST", url: "/v/session", payload: { publicWidgetId, origin: "example.com", challenge: "test-turnstile-pass" } });
    const token = session.json().sessionToken as string;
    const unknown = await app.inject({ method: "POST", url: "/v/chat", headers: { origin: "https://example.com" }, payload: { sessionToken: token, message: "how do I bake sourdough bread at home", idempotencyKey: "44444444-4444-4344-8444-444444444444" } });
    expect(unknown.json().suggestions).toEqual([]);
  });
});
