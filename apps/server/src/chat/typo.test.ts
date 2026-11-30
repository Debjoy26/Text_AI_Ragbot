import { describe, expect, it } from "vitest";
import { buildApp } from "../index.js";
import { FakeLlmProvider } from "@ragbot/llm";
import { ingestDocument } from "../knowledge/rag.js";

const TID = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
const clientAuth = `Bearer test-client:${TID}:owner`;
const PROVIDER = "Bearer test-provider";

async function provisioned(app: ReturnType<typeof buildApp>) {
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
    jobId: "typo-job-1", docId: "typo-doc-1", tenantId: TID, botId, key: "stack", source: "text",
    text: "Our tech stack covers React, Django and OpenCV for AI work. Visit our website for details.",
  });
  const session = await app.inject({ method: "POST", url: "/v/session", payload: { publicWidgetId, origin: "example.com", challenge: "test-turnstile-pass" } });
  return session.json().sessionToken as string;
}

const chat = (app: ReturnType<typeof buildApp>, token: string, message: string, key: string) =>
  app.inject({ method: "POST", url: "/v/chat", headers: { origin: "https://example.com" }, payload: { sessionToken: token, message, idempotencyKey: key } });

describe("shallow knowledge gets an honest middle, not a dump or a flat no-answer", () => {
  it("names what the site covers when the topic word is known but nothing retrievable matched", async () => {
    const app = buildApp();
    const token = await provisioned(app);
    const ing = await app.inject({
      method: "POST", url: "/c/ingest", headers: { authorization: `Bearer test-client:${TID}:owner` },
      payload: {
        botId: [...app.stores.bots.values()].find((b) => b.tenantId === TID)!.botId,
        key: "platform",
        ingest: {
          source: "text",
          content: "Our company builds dashboards, reports, alerts, integrations, pipelines, migrations, backups, analytics and Software tools for operations teams. The platform also handles onboarding, offboarding, training, documentation, reviews, approvals, calendars, tasks, tickets, inventory, shipping, billing, accounting, payroll, hiring, monitoring, logging, caching, queues, workers, cron, restores, webhooks, widgets, portals, consoles, sessions, budgets, audits and notices every day.",
          contentType: null,
        },
      },
    });
    expect(ing.statusCode).toBe(201);
    const res = await chat(app, token, "What is Software?", "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee");
    expect(res.statusCode).toBe(200);
    expect(res.json().reply).toContain("don't have detailed information about Software");
    expect(res.json().reply).toContain("On this site you can explore:");
    expect(res.json().citations).toEqual([]);
  });
});

describe("visitor typos are forgiven via site-grounded correction", () => {
  it("grounds 'satck' to the site's own 'stack' instead of no-answering", async () => {
    const app = buildApp();
    const token = await provisioned(app);
    const res = await chat(app, token, "tell me about the satck", "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
    expect(res.statusCode).toBe(200);
    expect(res.json().reply).toContain("React");
    expect(res.json().citations.length).toBeGreaterThan(0);
  });

  it("treats 'what is this websit about' as an overview ask", async () => {
    const app = buildApp();
    const token = await provisioned(app);
    const res = await chat(app, token, "what is this websit about", "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb");
    expect(res.statusCode).toBe(200);
    expect(res.json().reply).toContain("On this site you can explore:");
  });

  it("hears stretched greetings as greetings, not knowledge dumps", async () => {
    const app = buildApp();
    const token = await provisioned(app);
    const res = await chat(app, token, "heiii", "cccccccc-cccc-4ccc-8ccc-cccccccccccc");
    expect(res.statusCode).toBe(200);
    expect(res.json().reply).toMatch(/How can I help|What can I|Ask me anything|Great to see|what's on your mind/);
    expect(res.json().citations).toEqual([]);
  });

  it("handles a typo'd brief-overview ask without leaking provenance", async () => {
    const app = buildApp();
    const token = await provisioned(app);
    const res = await chat(app, token, "telll me in brief about this website", "dddddddd-dddd-4ddd-8ddd-dddddddddddd");
    expect(res.statusCode).toBe(200);
    expect(res.json().reply).toContain("On this site you can explore:");
    expect(res.json().reply).not.toContain("auto-generated");
  });
});
