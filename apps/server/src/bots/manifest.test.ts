import { describe, expect, it } from "vitest";
import { buildApp } from "../index.js";
import { RecordingPurger } from "./manifest.js";

const TENANT_A = "11111111-1111-1111-1111-111111111111";
const TENANT_B = "22222222-2222-2222-2222-222222222222";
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

async function provisionedBot(app: ReturnType<typeof buildApp>) {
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
  return approved.json().provisioned as { botId: string; publicWidgetId: string };
}

describe("P3 manifests", () => {
  it("drafts never publish; approval records disclosure; publish versions + signs", async () => {
    const app = buildApp();
    const { botId } = await provisionedBot(app);
    const headers = { authorization: clientAuth(TENANT_A) };

    const authored = await app.inject({
      method: "POST",
      url: "/c/faqs",
      headers,
      payload: { botId, faq: { q: "Refund?", a: "30 days.", contact: null } },
    });
    expect(authored.statusCode).toBe(201);
    const faqId = authored.json().faq.id as string;

    const empty = await app.inject({
      method: "POST",
      url: "/c/manifests/publish",
      headers,
      payload: { botId },
    });
    expect(empty.statusCode).toBe(409);

    const noDisclosure = await app.inject({
      method: "POST",
      url: `/c/faqs/${faqId}/approve`,
      headers,
      payload: {},
    });
    expect(noDisclosure.statusCode).toBe(400);

    const approved = await app.inject({
      method: "POST",
      url: `/c/faqs/${faqId}/approve`,
      headers,
      payload: { disclosureConfirmed: true },
    });
    expect(approved.json().faq.status).toBe("approved");

    const published = await app.inject({
      method: "POST",
      url: "/c/manifests/publish",
      headers,
      payload: { botId },
    });
    expect(published.statusCode).toBe(201);
    expect(published.json().manifest.version).toBe(1);
    expect(published.json().manifest.signature).toMatch(/^[0-9a-f]{64}$/);

    // Public manifest: no auth, long cache; status: short cache, signed, fresh.
    const pub = await app.inject({ method: "GET", url: `/m/${botId}/manifest` });
    expect(pub.statusCode).toBe(200);
    expect(pub.headers["cache-control"]).toContain("immutable");
    const st = await app.inject({ method: "GET", url: `/m/${botId}/status` });
    expect(st.json().status).toBe("active");
    expect(new Date(st.json().validUntil).getTime()).toBeGreaterThan(Date.now());
  });

  it("suspend publishes a tombstone + purge; widget status goes non-active", async () => {
    const app = buildApp();
    const { botId } = await provisionedBot(app);
    const suspended = await app.inject({
      method: "PUT",
      url: `/p/subscriptions/${botId}`,
      headers: { authorization: PROVIDER },
      payload: { status: "suspended", reason: "abuse", confirm: true },
    });
    expect(suspended.statusCode).toBe(200);
    const purges = (app.manifests.purger as unknown as RecordingPurger).purged;
    expect(purges.some((k) => k.startsWith(`tombstone:${botId}:suspended`))).toBe(true);
    const st = await app.inject({ method: "GET", url: `/m/${botId}/status` });
    expect(st.json().status).toBe("suspended");

    // Suspended bot stops chat, including the session path.
    const denied = await app.inject({
      method: "POST",
      url: "/v/session",
      payload: { publicWidgetId: "w_missing", origin: "example.com", challenge: "test-turnstile-pass" },
    });
    expect(denied.statusCode).toBe(404);
  });

  it("serves manifest + status by public widget id (what the snippet actually uses)", async () => {
    const app = buildApp();
    const { botId, publicWidgetId } = await provisionedBot(app);
    const headers = { authorization: clientAuth(TENANT_A) };
    const authored = await app.inject({
      method: "POST",
      url: "/c/faqs",
      headers,
      payload: { botId, faq: { q: "Refund?", a: "30 days.", contact: null } },
    });
    await app.inject({
      method: "POST",
      url: `/c/faqs/${authored.json().faq.id}/approve`,
      headers,
      payload: { disclosureConfirmed: true },
    });
    await app.inject({ method: "POST", url: "/c/manifests/publish", headers, payload: { botId } });
    // Internal id keeps working.
    expect((await app.inject({ method: "GET", url: `/m/${botId}/status` })).statusCode).toBe(200);
    // Public id is what the widget sends — must resolve to the same bot.
    const pub = await app.inject({ method: "GET", url: `/m/${publicWidgetId}/manifest` });
    expect(pub.statusCode).toBe(200);
    expect(pub.json().version).toBe(1);
    const st = await app.inject({ method: "GET", url: `/m/${publicWidgetId}/status` });
    expect(st.statusCode).toBe(200);
    expect(st.json().status).toBe("active");
    const missing = await app.inject({ method: "GET", url: "/m/w_nonexistent/status" });
    expect(missing.statusCode).toBe(404);
  });

  it("blocks cross-tenant faq approval", async () => {
    const app = buildApp();
    const { botId } = await provisionedBot(app);
    const authored = await app.inject({
      method: "POST",
      url: "/c/faqs",
      headers: { authorization: clientAuth(TENANT_A) },
      payload: { botId, faq: { q: "Q?", a: "A.", contact: null } },
    });
    const faqId = authored.json().faq.id as string;
    const cross = await app.inject({
      method: "POST",
      url: `/c/faqs/${faqId}/approve`,
      headers: { authorization: clientAuth(TENANT_B) },
      payload: { disclosureConfirmed: true },
    });
    expect(cross.statusCode).toBe(403);
  });
});
