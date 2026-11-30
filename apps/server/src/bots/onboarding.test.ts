import { describe, expect, it } from "vitest";
import { buildApp } from "../index.js";

const TENANT_A = "11111111-1111-1111-1111-111111111111";
const TENANT_B = "22222222-2222-2222-2222-222222222222";
const clientAuth = (t: string, r = "owner") => `Bearer test-client:${t}:${r}`;
const PROVIDER = "Bearer test-provider";

const NULL_PROFILE = {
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

const NULL_REQUEST = {
  profile: NULL_PROFILE,
  intendedUse: null,
  expectedTraffic: null,
  plannedSources: null,
  requestedPlan: null,
};

async function createRequest(app: ReturnType<typeof buildApp>, tenant = TENANT_A) {
  return app.inject({
    method: "POST",
    url: "/c/requests",
    headers: { authorization: clientAuth(tenant) },
    payload: NULL_REQUEST,
  });
}

describe("mass assignment", () => {
  it("ignores unexpected fields instead of applying them", async () => {
    const app = buildApp();
    const created = await app.inject({
      method: "POST",
      url: "/c/requests",
      headers: { authorization: clientAuth(TENANT_A) },
      payload: {
        ...NULL_REQUEST,
        profile: { ...NULL_PROFILE },
        status: "approved",
        tenantId: "99999999-9999-9999-9999-999999999999",
        role: "provider",
      },
    });
    expect(created.statusCode).toBe(201);
    const id = created.json().requestId as string;
    const stored = app.stores.requests.get(id)!;
    expect(stored.status).toBe("pending");
    expect(stored.tenantId).toBe(TENANT_A);
  });
});

describe("P1 onboarding", () => {
  it("accepts a fully-null profile request (pending until review)", async () => {
    const app = buildApp();
    const res = await createRequest(app);
    expect(res.statusCode).toBe(201);
    expect(res.json().tenantId).toBe(TENANT_A);
  });

  it("rejects unauthenticated and cross-tenant reads", async () => {
    const app = buildApp();
    const created = await createRequest(app);
    const id = created.json().requestId as string;
    const anon = await app.inject({ method: "GET", url: `/c/requests/${id}` });
    expect(anon.statusCode).toBe(401);
    const cross = await app.inject({
      method: "GET",
      url: `/c/requests/${id}`,
      headers: { authorization: clientAuth(TENANT_B) },
    });
    expect(cross.statusCode).toBe(403);
  });

  it("approve provisions bot + subscription and emails the client", async () => {
    const app = buildApp();
    const created = await createRequest(app);
    const id = created.json().requestId as string;
    const res = await app.inject({
      method: "POST",
      url: `/p/requests/${id}/approve`,
      headers: { authorization: PROVIDER },
      payload: {},
    });
    expect(res.statusCode).toBe(200);
    const { provisioned } = res.json();
    expect(provisioned.publicWidgetId).toMatch(/^w_/);
    expect(provisioned.subscription.status).toBe("active");
    expect(app.mailer.to("owner@example.com")).toHaveLength(1);
  });

  it("reject requires a reason and emails the client", async () => {
    const app = buildApp();
    const created = await createRequest(app);
    const id = created.json().requestId as string;
    const noReason = await app.inject({
      method: "POST",
      url: `/p/requests/${id}/reject`,
      headers: { authorization: PROVIDER },
      payload: {},
    });
    expect(noReason.statusCode).toBe(400);
    const res = await app.inject({
      method: "POST",
      url: `/p/requests/${id}/reject`,
      headers: { authorization: PROVIDER },
      payload: { reason: "out of scope" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().request.status).toBe("rejected");
    expect(app.mailer.to("owner@example.com")).toHaveLength(1);
  });

  it("subscription changes need a reason; suspend needs confirm", async () => {
    const app = buildApp();
    const created = await createRequest(app);
    const id = created.json().requestId as string;
    const approved = await app.inject({
      method: "POST",
      url: `/p/requests/${id}/approve`,
      headers: { authorization: PROVIDER },
      payload: {},
    });
    const botId = approved.json().provisioned.botId as string;

    const noReason = await app.inject({
      method: "PUT",
      url: `/p/subscriptions/${botId}`,
      headers: { authorization: PROVIDER },
      payload: { status: "suspended", confirm: true },
    });
    expect(noReason.statusCode).toBe(400);

    const noConfirm = await app.inject({
      method: "PUT",
      url: `/p/subscriptions/${botId}`,
      headers: { authorization: PROVIDER },
      payload: { status: "suspended", reason: "abuse", confirm: false },
    });
    expect(noConfirm.statusCode).toBe(400);

    const ok = await app.inject({
      method: "PUT",
      url: `/p/subscriptions/${botId}`,
      headers: { authorization: PROVIDER },
      payload: { status: "suspended", reason: "abuse", confirm: true },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().subscription.status).toBe("suspended");
  });

  it("origins are owner-only and validated", async () => {
    const app = buildApp();
    const created = await createRequest(app);
    const id = created.json().requestId as string;
    const approved = await app.inject({
      method: "POST",
      url: `/p/requests/${id}/approve`,
      headers: { authorization: PROVIDER },
      payload: {},
    });
    const botId = approved.json().provisioned.botId as string;

    const memberAdd = await app.inject({
      method: "POST",
      url: `/c/bots/${botId}/origins`,
      headers: { authorization: clientAuth(TENANT_A, "member") },
      payload: { origin: "example.com" },
    });
    expect(memberAdd.statusCode).toBe(403);

    const bad = await app.inject({
      method: "POST",
      url: `/c/bots/${botId}/origins`,
      headers: { authorization: clientAuth(TENANT_A) },
      payload: { origin: "not a host!!" },
    });
    expect(bad.statusCode).toBe(400);

    const good = await app.inject({
      method: "POST",
      url: `/c/bots/${botId}/origins`,
      headers: { authorization: clientAuth(TENANT_A) },
      payload: { origin: "example.com" },
    });
    expect(good.statusCode).toBe(200);
    expect(good.json().origins).toContain("example.com");
  });
});

describe("dashboard lists", () => {
  it("clients see only their bots; provider sees all requests and bots", async () => {
    const app = buildApp();
    const r1 = await createRequest(app, TENANT_A);
    const r2 = await createRequest(app, TENANT_B);
    await app.inject({
      method: "POST",
      url: `/p/requests/${r1.json().requestId}/approve`,
      headers: { authorization: PROVIDER },
      payload: {},
    });

    const mine = await app.inject({
      method: "GET",
      url: "/c/bots",
      headers: { authorization: clientAuth(TENANT_A) },
    });
    expect(mine.statusCode).toBe(200);
    expect(mine.json().bots).toHaveLength(1);
    expect(mine.json().bots[0].publicWidgetId).toMatch(/^w_/);
    // Approval timestamp travels with every bot list so UIs can show "when".
    expect(typeof mine.json().bots[0].createdAt).toBe("string");

    const other = await app.inject({
      method: "GET",
      url: "/c/bots",
      headers: { authorization: clientAuth(TENANT_B) },
    });
    expect(other.json().bots).toHaveLength(0);

    const all = await app.inject({ method: "GET", url: "/p/requests", headers: { authorization: PROVIDER } });
    expect(all.json().requests).toHaveLength(2);
    expect(all.json().requests[0].requesterEmail).toContain("@");

    const pending = await app.inject({
      method: "GET",
      url: "/p/requests?status=pending",
      headers: { authorization: PROVIDER },
    });
    expect(pending.json().requests).toHaveLength(1);

    const bots = await app.inject({ method: "GET", url: "/p/bots", headers: { authorization: PROVIDER } });
    expect(bots.json().bots).toHaveLength(1);
    expect(typeof bots.json().bots[0].createdAt).toBe("string");

    const clients = await app.inject({ method: "GET", url: "/p/clients", headers: { authorization: PROVIDER } });
    const withBot = clients.json().clients.find((c: { bots: unknown[] }) => c.bots.length === 1);
    expect(withBot.bots).toHaveLength(1);
    expect(typeof withBot.bots[0].createdAt).toBe("string");

    // Unauthenticated callers get nothing.
    expect((await app.inject({ method: "GET", url: "/c/bots" })).statusCode).toBe(401);
    expect((await app.inject({ method: "GET", url: "/p/bots" })).statusCode).toBe(401);
    void r2;
  });
});
