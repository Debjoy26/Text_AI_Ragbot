import { afterEach, describe, expect, it, vi } from "vitest";
import { buildApp } from "../index.js";
import { __setGoogleVerifier } from "./auth.js";

const STAFF_JWT = "staff.aaa.bbb";
const CLIENT_JWT = "client.ccc.ddd";

function useStaffGoogle() {
  __setGoogleVerifier(async (token: string) => {
    if (token === STAFF_JWT) return { sub: "staff-1", email: "Boss@Example.com" };
    if (token === CLIENT_JWT) return { sub: "client-9", email: "shopper@example.com" };
    throw new Error("bad token");
  });
}

afterEach(() => {
  __setGoogleVerifier(async () => {
    throw new Error("no google verifier (test must install one)");
  });
  vi.unstubAllEnvs();
});

describe("provider google staff login", () => {
  it("lets allowlisted staff in, keeps everyone else out", async () => {
    vi.stubEnv("PROVIDER_GOOGLE_ALLOWLIST", "boss@example.com");
    useStaffGoogle();
    const app = buildApp();
    const staff = await app.inject({ method: "GET", url: "/p/requests", headers: { authorization: `Bearer ${STAFF_JWT}` } });
    expect(staff.statusCode).toBe(200);
    const client = await app.inject({ method: "GET", url: "/p/requests", headers: { authorization: `Bearer ${CLIENT_JWT}` } });
    expect(client.statusCode).toBe(403);
    const junk = await app.inject({ method: "GET", url: "/p/requests", headers: { authorization: "Bearer xx.yy.zz" } });
    expect(junk.statusCode).toBe(401);
  });

  it("portal client identities can never reach provider routes", async () => {
    vi.stubEnv("PROVIDER_GOOGLE_ALLOWLIST", "boss@example.com");
    useStaffGoogle();
    const app = buildApp();
    // The same Google JWT a portal client uses as their Bearer token:
    for (const url of ["/p/requests", "/p/bots", "/p/usage/alerts"]) {
      const res = await app.inject({ method: "GET", url, headers: { authorization: `Bearer ${CLIENT_JWT}` } });
      expect(res.statusCode).toBe(403);
    }
  });

  it("is disabled when the allowlist is empty, test tokens still work locally", async () => {
    useStaffGoogle();
    const app = buildApp();
    const off = await app.inject({ method: "GET", url: "/p/requests", headers: { authorization: `Bearer ${STAFF_JWT}` } });
    expect(off.statusCode).toBe(401);
    const legacy = await app.inject({ method: "GET", url: "/p/requests", headers: { authorization: "Bearer test-provider" } });
    expect(legacy.statusCode).toBe(200);
  });
});
