import { describe, expect, it } from "vitest";
import { buildApp } from "../index.js";

const TA = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const TB = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
const client = (t: string, r = "owner") => ({ authorization: `Bearer test-client:${t}:${r}` });
const PROV = { authorization: "Bearer test-provider" };

async function provision(app: ReturnType<typeof buildApp>, tenant: string): Promise<{ botId: string }> {
  const created = await app.inject({
    method: "POST",
    url: "/c/requests",
    headers: client(tenant),
    payload: {
      profile: { primaryEmail: `${tenant.slice(0, 8)}@example.com`, orgName: null, industry: null, websiteUrls: ["https://example.com"], country: null, timezone: null, logoUrl: null, brandColor: null, billingName: null, billingEmail: null, billingPhone: null, billingAddress: null, taxNumber: null, contactCard: null, termsVersion: "v1", termsAcceptedAt: new Date().toISOString() },
      intendedUse: "grants", expectedTraffic: null, plannedSources: null, requestedPlan: null,
    },
  });
  expect(created.statusCode).toBe(201);
  const approved = await app.inject({
    method: "POST", url: `/p/requests/${created.json().requestId}/approve`, headers: PROV, payload: {},
  });
  expect(approved.statusCode).toBe(200);
  return approved.json().provisioned;
}

function grant(app: ReturnType<typeof buildApp>, tenant: string, body: unknown) {
  return app.inject({ method: "POST", url: "/c/grants", headers: client(tenant), body: body as Record<string, unknown> });
}

describe("provider access grants", () => {
  it("client grants view; provider reads content but cannot change", async () => {
    const app = buildApp();
    const { botId } = await provision(app, TA);
    await app.inject({ method: "POST", url: `/c/bots/${botId}/contact`, headers: client(TA), payload: { contact: "help@example.com" } });
    // No grant: content blocked, metadata open.
    const denied = await app.inject({ method: "GET", url: `/p/clients/${TA}/content`, headers: PROV });
    expect(denied.statusCode).toBe(403);
    const meta = await app.inject({ method: "GET", url: "/p/clients", headers: PROV });
    expect(meta.statusCode).toBe(200);
    // Grant view.
    const g = await grant(app, TA, { scope: "view", daysValid: 7, reason: "support" });
    expect(g.statusCode).toBe(200);
    const content = await app.inject({ method: "GET", url: `/p/clients/${TA}/content`, headers: PROV });
    expect(content.statusCode).toBe(200);
    expect(content.json().bots[0].contact).toBe("help@example.com");
    // View-only cannot change.
    const noChange = await app.inject({
      method: "POST", url: `/p/clients/${TA}/contact`, headers: PROV,
      payload: { botId, contact: "evil@example.com" },
    });
    expect(noChange.statusCode).toBe(403);
  });

  it("manage grants delegated edits; revoke/expiry close them", async () => {
    const app = buildApp();
    const { botId } = await provision(app, TA);
    await grant(app, TA, { scope: "manage", daysValid: 7, reason: "onboarding help" });
    const set = await app.inject({
      method: "POST", url: `/p/clients/${TA}/contact`, headers: PROV,
      payload: { botId, contact: "care@example.com" },
    });
    expect(set.statusCode).toBe(200);
    expect(set.json().contact).toBe("care@example.com");
    const origin = await app.inject({
      method: "POST", url: `/p/clients/${TA}/origins`, headers: PROV,
      payload: { botId, origin: "client.example" },
    });
    expect(origin.statusCode).toBe(200);
    expect(origin.json().origins).toContain("client.example");
    // Revoke via client; provider locked out again.
    const list = await app.inject({ method: "GET", url: "/c/grants", headers: client(TA) });
    const id = list.json().grants[0].id as string;
    const revoked = await app.inject({ method: "DELETE", url: `/c/grants/${id}`, headers: client(TA) });
    expect(revoked.statusCode).toBe(200);
    expect(revoked.json().grant.active).toBe(false);
    const after = await app.inject({ method: "GET", url: `/p/clients/${TA}/content`, headers: PROV });
    expect(after.statusCode).toBe(403);
  });

  it("grants never cross tenants; members cannot grant; safety routes stay ungated", async () => {
    const app = buildApp();
    await provision(app, TA);
    await provision(app, TB);
    await grant(app, TA, { scope: "manage", daysValid: 7, reason: "support" });
    const other = await app.inject({ method: "GET", url: `/p/clients/${TB}/content`, headers: PROV });
    expect(other.statusCode).toBe(403);
    const member = await app.inject({
      method: "POST", url: "/c/grants", headers: client(TA, "member"),
      payload: { scope: "view", daysValid: 7, reason: "x" },
    });
    expect(member.statusCode).toBe(403);
    const bad = await app.inject({
      method: "POST", url: "/c/grants", headers: client(TA),
      payload: { scope: "admin", daysValid: 7, reason: "x" },
    });
    expect(bad.statusCode).toBe(400);
    // Safety powers never require grants.
    const all = await app.inject({ method: "GET", url: "/p/bots", headers: PROV });
    expect(all.statusCode).toBe(200);
  });
});
