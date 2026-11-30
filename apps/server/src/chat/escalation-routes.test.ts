import { describe, expect, it } from "vitest";
import { buildApp } from "../index.js";

const TID = "77777777-7777-7777-7777-777777777777";
const AUTH = { authorization: `Bearer test-client:${TID}:owner` };
const MEMBER = { authorization: `Bearer test-client:${TID}:member` };
const PROV = { authorization: "Bearer test-provider" };
const CONTACT = "help@example.com, +91-90000-00000";

async function provisioned(app: ReturnType<typeof buildApp>): Promise<{ botId: string; publicWidgetId: string; sessionToken: string }> {
  const created = await app.inject({
    method: "POST",
    url: "/c/requests",
    headers: AUTH,
    payload: {
      profile: {
        primaryEmail: "owner@example.com", orgName: null, industry: null, websiteUrls: ["https://example.com"], country: null,
        timezone: null, logoUrl: null, brandColor: null, billingName: null, billingEmail: null, billingPhone: null,
        billingAddress: null, taxNumber: null, contactCard: null, termsVersion: "v1", termsAcceptedAt: new Date().toISOString(),
      },
      intendedUse: "esc", expectedTraffic: null, plannedSources: null, requestedPlan: null,
    },
  });
  expect(created.statusCode).toBe(201);
  const approved = await app.inject({
    method: "POST", url: `/p/requests/${created.json().requestId}/approve`, headers: PROV, payload: {},
  });
  const { botId, publicWidgetId } = approved.json().provisioned as { botId: string; publicWidgetId: string };
  await app.inject({ method: "POST", url: `/c/bots/${botId}/origins`, headers: AUTH, payload: { origin: "example.com" } });
  const session = await app.inject({
    method: "POST", url: "/v/session",
    payload: { publicWidgetId, origin: "example.com", challenge: "test-turnstile-pass" },
  });
  return { botId, publicWidgetId, sessionToken: session.json().sessionToken as string };
}

async function chat(app: ReturnType<typeof buildApp>, sessionToken: string, message: string, key: string) {
  return app.inject({
    method: "POST", url: "/v/chat",
    payload: { sessionToken, message, idempotencyKey: key },
  });
}

describe("escalation handoff in chat", () => {
  it("explicit requests hand off immediately, naming the client contact, spending no budget", async () => {
    const app = buildApp();
    const { botId, sessionToken } = await provisioned(app);
    const set = await app.inject({ method: "POST", url: `/c/bots/${botId}/contact`, headers: AUTH, payload: { contact: CONTACT } });
    expect(set.statusCode).toBe(200);
    const res = await chat(app, sessionToken, "please connect me to a human", "a10e8400-e29b-41d4-a716-446655440000");
    expect(res.statusCode).toBe(200);
    expect(res.json().reply).toContain(CONTACT);
    expect(res.json().citations).toEqual([]);
    expect((app.usage.used as Map<unknown, unknown>).size).toBe(0);
    const unanswered = await app.inject({ method: "GET", url: `/c/unanswered?botId=${botId}`, headers: AUTH });
    expect(unanswered.json().unanswered.at(-1).reason).toBe("escalation");
  });

  it("hands off with a generic message when no contact is set", async () => {
    const app = buildApp();
    const { sessionToken } = await provisioned(app);
    const res = await chat(app, sessionToken, "this is urgent, call me back", "a20e8400-e29b-41d4-a716-446655440000");
    expect(res.statusCode).toBe(200);
    expect(res.json().reply).toContain("site owner");
  });

  it("escalates after repeated no-answers, and resets on a grounded answer", async () => {
    const app = buildApp();
    const { botId, sessionToken } = await provisioned(app);
    await app.inject({
      method: "POST", url: `/c/bots/${botId}/contact`, headers: AUTH, payload: { contact: CONTACT },
    });
    await app.inject({
      method: "POST", url: "/c/ingest", headers: AUTH,
      payload: { botId, key: "policy", ingest: { source: "text", content: "Our refund policy allows returns within 30 days.", contentType: null } },
    });
    // First miss: plain no-answer.
    const miss1 = await chat(app, sessionToken, "how do I bake sourdough bread at home", "a30e8400-e29b-41d4-a716-446655440000");
    expect(miss1.json().reply).toContain("don't have that information");
    // Second miss: handoff with the client contact.
    const miss2 = await chat(app, sessionToken, "and what about growing tomatoes indoors", "a40e8400-e29b-41d4-a716-446655440000");
    expect(miss2.json().reply).toContain(CONTACT);
    // Grounded answer resets severity: next single miss is a plain no-answer again.
    const hit = await chat(app, sessionToken, "what is the refund policy", "a50e8400-e29b-41d4-a716-446655440000");
    expect(hit.json().reply).toContain("30 days");
    const miss3 = await chat(app, sessionToken, "do you sell bicycles", "a60e8400-e29b-41d4-a716-446655440000");
    expect(miss3.json().reply).toContain("don't have that information");
    expect(miss3.json().reply).not.toContain(CONTACT);
  });

  it("frustration plus a miss escalates in one turn", async () => {
    const app = buildApp();
    const { botId, sessionToken } = await provisioned(app);
    await app.inject({
      method: "POST", url: `/c/bots/${botId}/contact`, headers: AUTH, payload: { contact: CONTACT },
    });
    const res = await chat(app, sessionToken, "this is useless, nothing works here", "a70e8400-e29b-41d4-a716-446655440000");
    expect(res.json().reply).toContain(CONTACT);
  });
});

describe("handoff contact management", () => {
  it("owner sets/clears; member and strangers are blocked; input validated", async () => {
    const app = buildApp();
    const { botId } = await provisioned(app);
    const other = "88888888-8888-8888-8888-888888888888";
    const bad = await app.inject({
      method: "POST", url: `/c/bots/${botId}/contact`, headers: MEMBER, payload: { contact: CONTACT },
    });
    expect(bad.statusCode).toBe(403);
    const cross = await app.inject({
      method: "POST", url: `/c/bots/${botId}/contact`,
      headers: { authorization: `Bearer test-client:${other}:owner` }, payload: { contact: CONTACT },
    });
    expect(cross.statusCode).toBe(403);
    const invalid = await app.inject({
      method: "POST", url: `/c/bots/${botId}/contact`, headers: AUTH, payload: { contact: 42 },
    });
    expect(invalid.statusCode).toBe(400);
    const set = await app.inject({
      method: "POST", url: `/c/bots/${botId}/contact`, headers: AUTH, payload: { contact: CONTACT },
    });
    expect(set.json()).toMatchObject({ botId, contact: CONTACT });
    const list = await app.inject({ method: "GET", url: "/c/bots", headers: AUTH });
    expect(list.json().bots.find((b: { botId: string }) => b.botId === botId)?.contact).toBe(CONTACT);
    const cleared = await app.inject({
      method: "POST", url: `/c/bots/${botId}/contact`, headers: AUTH, payload: { contact: null },
    });
    expect(cleared.json().contact).toBeNull();
  });
});
