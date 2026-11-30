import { afterEach, describe, expect, it, vi } from "vitest";
import { buildApp } from "../index.js";
import { __setGoogleVerifier } from "../auth/auth.js";

function tok(name: string): string {
  return `${name}.jwt.sig`;
}

function useGoogle(links: Record<string, { sub: string; email: string }>): void {
  const mapped: Record<string, { sub: string; email: string }> = {};
  for (const [name, id] of Object.entries(links)) mapped[tok(name)] = id;
  __setGoogleVerifier(async (token: string) => {
    const hit = mapped[token];
    if (!hit) throw new Error("bad token");
    return hit;
  });
}

afterEach(() => {
  __setGoogleVerifier(async () => {
    throw new Error("no google verifier (test must install one)");
  });
  vi.unstubAllEnvs();
});

async function signup(app: ReturnType<typeof buildApp>, token: string) {
  const res = await app.inject({ method: "POST", url: "/c/auth/google", payload: { idToken: token } });
  expect([200, 201]).toContain(res.statusCode);
  return res.json() as { tenantId: string; role: string; requestId?: string };
}

async function approveTenantRequest(app: ReturnType<typeof buildApp>, tenantId: string): Promise<{ botId: string; publicWidgetId: string }> {
  const all = await app.inject({ method: "GET", url: "/p/requests", headers: { authorization: "Bearer test-provider" } });
  let match = (all.json().requests as { id: string; status: string; tenantId: string }[]).find(
    (r) => r.status === "pending" && String(r.tenantId) === tenantId,
  );
  if (!match) {
    const created = await app.inject({
      method: "POST",
      url: "/c/requests",
      headers: { authorization: `Bearer test-client:${tenantId}:owner` },
      payload: {
        profile: {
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
          termsAcceptedAt: new Date().toISOString(),
        },
        intendedUse: null,
        expectedTraffic: null,
        plannedSources: null,
        requestedPlan: null,
      },
    });
    expect(created.statusCode).toBe(201);
    match = { id: created.json().requestId as string, status: "pending", tenantId } as never;
  }
  expect(match).toBeDefined();
  const approved = await app.inject({
    method: "POST",
    url: `/p/requests/${match!.id}/approve`,
    headers: { authorization: "Bearer test-provider" },
    payload: {},
  });
  expect(approved.statusCode).toBe(200);
  return approved.json().provisioned;
}

const hdr = (name: string) => ({ authorization: `Bearer ${tok(name)}` });

describe("account deletion", () => {
  it("revokes bots, purges serving data, severs login; same gmail restarts fresh", async () => {
    useGoogle({ tokA: { sub: "a-1", email: "owner-a@example.com" } });
    const app = buildApp();
    const { tenantId } = await signup(app, tok("tokA"));
    const { botId } = await approveTenantRequest(app, tenantId);
    // Knowledge + origin so the bot genuinely serves.
    await app.inject({
      method: "POST", url: "/c/ingest", headers: hdr("tokA"),
      payload: { botId, key: "k", ingest: { source: "text", content: "Deletable policy text here.", contentType: null } },
    });
    await app.inject({
      method: "POST", url: `/c/bots/${botId}/origins`, headers: hdr("tokA"),
      payload: { origin: "example.com" },
    });
    const before = await app.inject({ method: "GET", url: "/c/bots", headers: hdr("tokA") });
    expect(before.statusCode).toBe(200);
    // Delete without confirm:true is rejected.
    const noConfirm = await app.inject({
      method: "DELETE", url: "/c/account", headers: hdr("tokA"),
      payload: { reason: "leaving" },
    });
    expect(noConfirm.statusCode).toBe(400);
    // Confirmed deletion executes.
    const del = await app.inject({
      method: "DELETE", url: "/c/account", headers: hdr("tokA"),
      payload: { confirm: true, reason: "leaving" },
    });
    expect(del.statusCode).toBe(200);
    expect(del.json().deleted).toBe(true);
    expect(del.json().botsRevoked).toEqual([botId]);
    // Same credential no longer authenticates (link severed).
    const after = await app.inject({ method: "GET", url: "/c/bots", headers: hdr("tokA") });
    expect(after.statusCode).toBe(403);
    // Provider sees the bot revoked (ledger retained).
    const bots = await app.inject({ method: "GET", url: "/p/bots", headers: { authorization: "Bearer test-provider" } });
    expect((bots.json().bots as { botId: string; status: string }[]).find((b) => b.botId === botId)?.status).toBe("revoked");
    // Same Gmail signing in again starts a FRESH tenant with nothing in it.
    const again = await signup(app, tok("tokA"));
    expect(again.tenantId).not.toBe(tenantId);
    const fresh = await app.inject({ method: "GET", url: "/c/bots", headers: hdr("tokA") });
    expect(fresh.json().bots).toEqual([]);
  });

  it("members cannot delete; one tenant deleting never touches another", async () => {
    useGoogle({
      tokOwner: { sub: "o-1", email: "boss@example.com" },
      tokMember: { sub: "m-1", email: "teammate@example.com" },
      tokOther: { sub: "x-1", email: "other@example.com" },
    });
    const app = buildApp();
    const owner = await signup(app, tok("tokOwner"));
    const other = await signup(app, tok("tokOther"));
    // Owner invites member; member joins the owner's tenant.
    await app.inject({
      method: "POST", url: "/c/members", headers: hdr("tokOwner"),
      payload: { email: "teammate@example.com" },
    });
    await signup(app, tok("tokMember"));
    const memberDel = await app.inject({
      method: "DELETE", url: "/c/account", headers: hdr("tokMember"),
      payload: { confirm: true, reason: "rogue" },
    });
    expect(memberDel.statusCode).toBe(403);
    // Other tenant provisions a bot; owner deletes their own account.
    const otherBot = await approveTenantRequest(app, other.tenantId);
    const del = await app.inject({
      method: "DELETE", url: "/c/account", headers: hdr("tokOwner"),
      payload: { confirm: true, reason: "done" },
    });
    expect(del.statusCode).toBe(200);
    void owner;
    // Other tenant still serves.
    const bots = await app.inject({ method: "GET", url: "/p/bots", headers: { authorization: "Bearer test-provider" } });
    const kept = (bots.json().bots as { botId: string; status: string }[]).find((b) => b.botId === otherBot.botId);
    expect(kept?.status).toBe("active");
  });

  it("provider console lists every client tenant", async () => {
    useGoogle({ tokC: { sub: "c-1", email: "client@example.com" } });
    const app = buildApp();
    await signup(app, tok("tokC"));
    const clients = await app.inject({ method: "GET", url: "/p/clients", headers: { authorization: "Bearer test-provider" } });
    expect(clients.statusCode).toBe(200);
    expect(clients.json().clients).toHaveLength(1);
    expect(clients.json().clients[0].email).toBe("client@example.com");
    expect(clients.json().clients[0].status).toBe("no-bots");
    const denied = await app.inject({ method: "GET", url: "/p/clients", headers: hdr("tokC") });
    expect(denied.statusCode).toBe(401);
  });
});
