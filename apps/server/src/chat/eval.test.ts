import { describe, expect, it } from "vitest";
import { FakeLlmProvider } from "@ragbot/llm";
import { buildApp } from "../index.js";
import { ingestDocument } from "../knowledge/rag.js";

/**
 * P4 golden eval (local, fake provider): groundedness, no-answer, isolation.
 * The same goldens re-run against the real model in staging (approved calls only).
 */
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

const GOLDENS = [
  { q: "what is the refund policy", mustContain: "30 days" },
  { q: "when are you open", mustContain: "9 to 5" },
];

describe("P4 golden eval", () => {
  it("answers goldens from approved knowledge with valid citations", async () => {
    const app = buildApp();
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
    const { botId, publicWidgetId } = approved.json().provisioned as {
      botId: string;
      publicWidgetId: string;
    };
    await app.inject({
      method: "POST",
      url: `/c/bots/${botId}/origins`,
      headers: { authorization: clientAuth(TENANT_A) },
      payload: { origin: "example.com" },
    });

    const llm = new FakeLlmProvider();
    await ingestDocument(
      app.knowledge,
      { embed: (texts: string[]) => llm.embed({ texts }) },
      {
        jobId: "eval-job-1",
        docId: "eval-doc-1",
        tenantId: TENANT_A,
        botId,
        key: "policy",
        source: "text",
        text: "Our refund policy allows returns within 30 days. We are open 9 to 5 on weekdays.",
      },
    );
    const session = await app.inject({
      method: "POST",
      url: "/v/session",
      payload: { publicWidgetId, origin: "example.com", challenge: "test-turnstile-pass" },
    });
    for (const [i, g] of GOLDENS.entries()) {
      const res = await app.inject({
        method: "POST",
        url: "/v/chat",
        payload: {
          sessionToken: session.json().sessionToken,
          message: g.q,
          idempotencyKey: `e${i}0e8400-e29b-41d4-a716-446655440000`,
        },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().reply).toContain(g.mustContain);
      expect(res.json().citations).toContain("eval-job-1");
    }
    // Unknown topic: safe no-answer, never a hallucinated fact.
    const unknown = await app.inject({
      method: "POST",
      url: "/v/chat",
      payload: {
        sessionToken: session.json().sessionToken,
        message: "how do I bake sourdough bread at home",
        idempotencyKey: "ef0e8400-e29b-41d4-a716-446655440000",
      },
    });
    expect(unknown.json().reply).toContain("don't have that information");
    expect(unknown.json().citations).toEqual([]);
  }, 60_000);
});
