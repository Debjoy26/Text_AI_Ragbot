import { afterEach, describe, expect, it, vi } from "vitest";
import { buildApp } from "../index.js";
import { __setGoogleVerifier } from "./auth.js";

const PROV = "Bearer test-provider";
const GOOGLE_JWT = "aaa.bbb.ccc";

function useFakeGoogle(sub = "g-1", email = "owner@example.com") {
  __setGoogleVerifier(async (token: string) => {
    if (token !== GOOGLE_JWT) throw new Error("bad token");
    return { sub, email };
  });
}

afterEach(() => {
  __setGoogleVerifier(async () => {
    throw new Error("no google verifier (test must install one)");
  });
  vi.unstubAllEnvs();
});

async function googleSignup(app: ReturnType<typeof buildApp>, sub = "g-1", email = "owner@example.com") {
  useFakeGoogle(sub, email);
  return app.inject({
    method: "POST",
    url: "/c/auth/google",
    payload: { idToken: GOOGLE_JWT },
  });
}

describe("google auth", () => {
  it("rejects missing and invalid tokens", async () => {
    const app = buildApp();
    expect((await app.inject({ method: "POST", url: "/c/auth/google", payload: {} })).statusCode).toBe(400);
    useFakeGoogle();
    expect(
      (await app.inject({ method: "POST", url: "/c/auth/google", payload: { idToken: "not-a-jwt" } })).statusCode,
    ).toBe(401);
    useFakeGoogle("g-x", "x@example.com");
    expect(
      (await app.inject({ method: "POST", url: "/c/auth/google", payload: { idToken: "wrong.token.here" } })).statusCode,
    ).toBe(401);
  });

  it("provisions a tenant on first sign-in, stable on repeat (no auto request)", async () => {
    const app = buildApp();
    const first = await googleSignup(app);
    expect(first.statusCode).toBe(201);
    expect(first.json().role).toBe("owner");
    expect(first.json().tenantId).toBeDefined();
    expect(first.json().requestId).toBeUndefined();
    // No auto service request — client must POST /c/requests manually
    const reqs = await app.inject({ method: "GET", url: "/p/requests", headers: { authorization: "Bearer test-provider" } });
    expect(reqs.json().requests).toHaveLength(0);
    const second = await googleSignup(app);
    expect(second.statusCode).toBe(200);
    expect(second.json().tenantId).toBe(first.json().tenantId);
  });

  it("unknown google users get 403 on app routes until they sign in", async () => {
    const app = buildApp();
    useFakeGoogle("g-unknown", "new@example.com");
    const hdr = { authorization: `Bearer ${GOOGLE_JWT}` };
    // Manually verify the token path resolves tenant only after sign-in.
    const before = await app.inject({ method: "GET", url: "/c/bots", headers: hdr });
    expect(before.statusCode).toBe(403);
    await googleSignup(app, "g-unknown", "new@example.com");
    const after = await app.inject({ method: "GET", url: "/c/bots", headers: hdr });
    expect(after.statusCode).toBe(200);
  });

  it("owner invites bind member role on first sign-in; members cannot invite", async () => {
    const app = buildApp();
    const owner = await googleSignup(app, "g-owner", "boss@example.com");
    const tenantId = owner.json().tenantId as string;
    useFakeGoogle("g-owner", "boss@example.com");
    const ownerHdr = { authorization: `Bearer ${GOOGLE_JWT}` };

    const invite = await app.inject({
      method: "POST",
      url: "/c/members",
      headers: ownerHdr,
      payload: { email: "teammate@example.com" },
    });
    expect(invite.statusCode).toBe(201);

    useFakeGoogle("g-member", "teammate@example.com");
    const joined = await app.inject({ method: "POST", url: "/c/auth/google", payload: { idToken: GOOGLE_JWT } });
    expect(joined.json().role).toBe("member");
    expect(joined.json().tenantId).toBe(tenantId);

    const memberTry = await app.inject({
      method: "POST",
      url: "/c/members",
      headers: { authorization: `Bearer ${GOOGLE_JWT}` },
      payload: { email: "third@example.com" },
    });
    expect(memberTry.statusCode).toBe(403);
  });

  it("provider endpoints still work alongside google clients", async () => {
    const app = buildApp();
    await googleSignup(app);
    const all = await app.inject({ method: "GET", url: "/p/requests", headers: { authorization: PROV } });
    expect(all.statusCode).toBe(200);
    expect(all.json().requests).toHaveLength(0);
  });
});
