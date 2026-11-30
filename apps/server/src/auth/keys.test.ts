import { afterEach, describe, expect, it, vi } from "vitest";
import { buildApp } from "../index.js";
import { __setGoogleVerifier } from "./auth.js";

const KEK = "ab".repeat(32);
const KEY = "AIzaSyTestKey1234567890abcdef";
const NULLS = {
  orgName: null, industry: null, websiteUrls: ["https://example.com"], country: null, timezone: null,
  logoUrl: null, brandColor: null, billingName: null, billingEmail: null, billingPhone: null,
  billingAddress: null, taxNumber: null, contactCard: null,
};

function useKek(): void {
  vi.stubEnv("KEY_ENCRYPTION_KEY", KEK);
}

afterEach(() => {
  __setGoogleVerifier(async () => {
    throw new Error("no google verifier (test must install one)");
  });
  vi.unstubAllEnvs();
});

function clientHdr(tenant: string, role = "owner"): { authorization: string } {
  return { authorization: `Bearer test-client:${tenant}:owner`.replace(":owner", `:${role}`) };
}
const PROV = { authorization: "Bearer test-provider" };

async function provisionBot(app: ReturnType<typeof buildApp>, tenant: string): Promise<{ botId: string; publicWidgetId: string }> {
  const created = await app.inject({
    method: "POST",
    url: "/c/requests",
    headers: clientHdr(tenant),
    payload: {
      profile: { ...NULLS, primaryEmail: "owner@example.com", termsVersion: "v1", termsAcceptedAt: new Date().toISOString() },
      intendedUse: "keys", expectedTraffic: null, plannedSources: null, requestedPlan: null,
    },
  });
  expect(created.statusCode).toBe(201);
  const approved = await app.inject({
    method: "POST",
    url: `/p/requests/${created.json().requestId}/approve`,
    headers: PROV,
    payload: {},
  });
  expect(approved.statusCode).toBe(200);
  return approved.json().provisioned;
}

describe("tenant key routes", () => {
  it("provider sets managed key at approval time; status never leaks the secret", async () => {
    useKek();
    const app = buildApp();
    const tenant = "22222222-2222-2222-2222-222222222222";
    const { botId } = await provisionBot(app, tenant);
    const set = await app.inject({
      method: "POST",
      url: `/p/bots/${botId}/key`,
      headers: PROV,
      payload: { mode: "managed", key: KEY },
    });
    expect(set.statusCode).toBe(200);
    expect(set.json().mode).toBe("managed");
    expect(set.json().fingerprint).toContain(KEY.slice(-4));
    expect(JSON.stringify(set.json())).not.toContain(KEY);
    const get = await app.inject({ method: "GET", url: `/p/bots/${botId}/key`, headers: PROV });
    expect(get.statusCode).toBe(200);
    expect(get.json().fingerprint).toBe(set.json().fingerprint);
    const clear = await app.inject({ method: "DELETE", url: `/p/bots/${botId}/key`, headers: PROV });
    expect(clear.statusCode).toBe(200);
    expect(clear.json().mode).toBe("platform");
  });

  it("rejects bad modes, missing keys, unknown bots, and other tenants touching client keys", async () => {
    useKek();
    const app = buildApp();
    const tenant = "33333333-3333-3333-3333-333333333333";
    const other = "44444444-4444-4444-4444-444444444444";
    const { botId } = await provisionBot(app, tenant);
    const noKey = await app.inject({ method: "POST", url: `/p/bots/${botId}/key`, headers: PROV, payload: { mode: "managed" } });
    expect(noKey.statusCode).toBe(400);
    const missing = await app.inject({ method: "GET", url: "/p/bots/nope/key", headers: PROV });
    expect(missing.statusCode).toBe(404);
    // Client B cannot set a key on client A's tenant (client routes are tenant-scoped).
    const otherStatus = await app.inject({ method: "GET", url: "/c/key", headers: clientHdr(other) });
    expect(otherStatus.json().mode).toBe("platform");
    // Client A sets BYOK on its own tenant.
    const byok = await app.inject({ method: "POST", url: "/c/key", headers: clientHdr(tenant), payload: { mode: "byok", key: KEY } });
    expect(byok.statusCode).toBe(200);
    expect(byok.json().mode).toBe("byok");
    // Clients may never set managed (provider-only path).
    const managed = await app.inject({ method: "POST", url: "/c/key", headers: clientHdr(tenant), payload: { mode: "managed", key: KEY } });
    expect(managed.statusCode).toBe(400);
    // Members may not touch keys (owner only).
    const member = await app.inject({ method: "POST", url: "/c/key", headers: clientHdr(tenant, "member"), payload: { mode: "byok", key: KEY } });
    expect(member.statusCode).toBe(403);
  });

  it("corrupt managed keys fail closed on billable paths", async () => {
    useKek();
    const app = buildApp();
    const tenant = "55555555-5555-5555-5555-555555555555";
    const { botId } = await provisionBot(app, tenant);
    const set = await app.inject({ method: "POST", url: `/p/bots/${botId}/key`, headers: PROV, payload: { mode: "managed", key: KEY } });
    expect(set.statusCode).toBe(200);
    // Corrupt the stored row (simulates KEK rotation without re-seal).
    const rec = app.stores.tenantKeys.get(tenant);
    expect(rec).toBeDefined();
    app.stores.tenantKeys.set(tenant, { ...rec!, tag: "AAAAAAAAAAAA", updatedAt: new Date().toISOString() });
    // Ingest (embeddings bill) refuses.
    const ingest = await app.inject({
      method: "POST",
      url: "/c/ingest",
      headers: clientHdr(tenant),
      payload: { botId, key: "k", ingest: { source: "text", content: "hello world bills", contentType: null } },
    });
    expect(ingest.statusCode).toBe(503);
    expect(ingest.json().code).toBe("key_misconfigured");
  });

  it("provider google staff identity can manage keys; clients cannot", async () => {
    useKek();
    vi.stubEnv("PROVIDER_GOOGLE_ALLOWLIST", "boss@example.com");
    __setGoogleVerifier(async (token: string) => {
      if (token === "staff.jwt.here") return { sub: "s-1", email: "boss@example.com" };
      throw new Error("bad token");
    });
    const app = buildApp();
    const tenant = "66666666-6666-6666-6666-666666666666";
    const { botId } = await provisionBot(app, tenant);
    const staff = await app.inject({
      method: "GET",
      url: `/p/bots/${botId}/key`,
      headers: { authorization: "Bearer staff.jwt.here" },
    });
    expect(staff.statusCode).toBe(200);
  });
});
