import { describe, expect, it } from "vitest";
import { buildApp } from "../index.js";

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

async function provisionedBot(app: ReturnType<typeof buildApp>, tenant = TENANT_A) {
  await app.inject({
    method: "POST",
    url: "/c/requests",
    headers: { authorization: clientAuth(tenant) },
    payload: {
      profile: tenant === TENANT_A ? PROFILE : { ...PROFILE, primaryEmail: "b@example.com" },
      intendedUse: null,
      expectedTraffic: null,
      plannedSources: null,
      requestedPlan: null,
    },
  });
  const list = [...app.stores.requests.values()].find((r) => r.tenantId === tenant);
  const approved = await app.inject({
    method: "POST",
    url: `/p/requests/${list?.id}/approve`,
    headers: { authorization: PROVIDER },
    payload: {},
  });
  return approved.json().provisioned.botId as string;
}

describe("P2 knowledge routes", () => {
  it("ingests text and serves it via scoped search", async () => {
    const app = buildApp();
    const botId = await provisionedBot(app);
    const res = await app.inject({
      method: "POST",
      url: "/c/ingest",
      headers: { authorization: clientAuth(TENANT_A) },
      payload: {
        botId,
        key: "welcome",
        ingest: { source: "text", content: "Our refund policy allows returns within 30 days.", contentType: null },
      },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().job.status).toBe("active");

    const jobId = res.json().job.jobId as string;
    const got = await app.inject({
      method: "GET",
      url: `/c/ingest/${jobId}`,
      headers: { authorization: clientAuth(TENANT_A) },
    });
    expect(got.json().job.status).toBe("active");

    const search = await app.inject({
      method: "GET",
      url: `/c/search?botId=${botId}&q=${encodeURIComponent("refund policy")}`,
      headers: { authorization: clientAuth(TENANT_A) },
    });
    expect(search.statusCode).toBe(200);
    expect(search.json().hits.length).toBeGreaterThan(0);
  });

  it("replacement supersedes; failed ingest keeps the old active doc", async () => {
    const app = buildApp();
    const botId = await provisionedBot(app);
    const headers = { authorization: clientAuth(TENANT_A) };
    const first = await app.inject({
      method: "POST",
      url: "/c/ingest",
      headers,
      payload: { botId, key: "faq", ingest: { source: "text", content: "version one text here", contentType: null } },
    });
    expect(first.statusCode).toBe(201);
    const second = await app.inject({
      method: "POST",
      url: "/c/ingest",
      headers,
      payload: { botId, key: "faq", ingest: { source: "text", content: "version two replaces one entirely", contentType: null } },
    });
    expect(second.statusCode).toBe(201);
    const search = await app.inject({
      method: "GET",
      url: `/c/search?botId=${botId}&q=${encodeURIComponent("version")}`,
      headers,
    });
    for (const h of search.json().hits as Array<{ jobId: string }>) {
      expect(h.jobId).toBe(second.json().job.jobId);
    }
    // Empty text fails validation and leaves the active doc untouched.
    const bad = await app.inject({
      method: "POST",
      url: "/c/ingest",
      headers,
      payload: { botId, key: "faq", ingest: { source: "text", content: "", contentType: null } },
    });
    expect([400, 422]).toContain(bad.statusCode);
    const again = await app.inject({
      method: "GET",
      url: `/c/search?botId=${botId}&q=${encodeURIComponent("version")}`,
      headers,
    });
    expect(again.json().hits.length).toBeGreaterThan(0);
  });

  it("blocks cross-tenant ingest/search and unsafe URLs, rejects non-PDFs", async () => {
    const app = buildApp();
    const botId = await provisionedBot(app);
    const cross = await app.inject({
      method: "POST",
      url: "/c/ingest",
      headers: { authorization: clientAuth(TENANT_B) },
      payload: { botId, key: "x", ingest: { source: "text", content: "intruder", contentType: null } },
    });
    expect(cross.statusCode).toBe(403);
    const crossSearch = await app.inject({
      method: "GET",
      url: `/c/search?botId=${botId}&q=hi`,
      headers: { authorization: clientAuth(TENANT_B) },
    });
    expect(crossSearch.statusCode).toBe(403);

    const ssrf = await app.inject({
      method: "POST",
      url: "/c/ingest",
      headers: { authorization: clientAuth(TENANT_A) },
      payload: { botId, key: "evil", ingest: { source: "url", content: "http://169.254.169.254/latest", contentType: null } },
    });
    expect(ssrf.statusCode).toBe(400);
    expect(ssrf.json().code).toBe("fetch_blocked");

    const notPdf = await app.inject({
      method: "POST",
      url: "/c/ingest",
      headers: { authorization: clientAuth(TENANT_A) },
      payload: { botId, key: "doc", ingest: { source: "pdf", content: Buffer.from("hello").toString("base64"), contentType: null } },
    });
    expect(notPdf.statusCode).toBe(400);
  });
});
