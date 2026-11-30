import { createSign, generateKeyPairSync } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildApp } from "../index.js";
import {
  __setAccessCerts,
  normalizeAccessTeam,
  parseAccessAllowlist,
  validateAccessClaims,
  verifyAccessToken,
} from "./auth.js";

const TEAM = "team.cloudflareaccess.com";
const AUD = "test-policy-aud";
const ISS = `https://${TEAM}`;
const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const KID = "test-kid-1";

function b64url(obj: unknown): string {
  return Buffer.from(JSON.stringify(obj)).toString("base64url");
}

function signJwt(header: Record<string, unknown>, payload: Record<string, unknown>): string {
  const h = b64url({ alg: "RS256", kid: KID, ...header });
  const p = b64url(payload);
  const sig = createSign("RSA-SHA256").update(`${h}.${p}`).sign(privateKey);
  return `${h}.${p}.${sig.toString("base64url")}`;
}

function validPayload(over: Record<string, unknown> = {}): Record<string, unknown> {
  const s = Math.floor(Date.now() / 1000);
  return { aud: AUD, iss: ISS, exp: s + 600, nbf: s - 1000, email: "Staff@Example.com", sub: "s-1", ...over };
}

function useAccessEnv(over: Record<string, string | undefined> = {}): void {
  vi.stubEnv("ACCESS_TEAM_DOMAIN", TEAM);
  vi.stubEnv("ACCESS_AUD", AUD);
  if (over.ACCESS_ALLOWLIST !== undefined) vi.stubEnv("ACCESS_ALLOWLIST", over.ACCESS_ALLOWLIST);
  __setAccessCerts(async () => new Map([[KID, publicKey]]));
}

afterEach(() => {
  __setAccessCerts(null);
  vi.unstubAllEnvs();
});

describe("access claim validation (pure)", () => {
  const opts = { aud: AUD, iss: ISS, nowMs: Date.now() };
  it("accepts a valid identity, lowercases email", () => {
    expect(validateAccessClaims(validPayload(), opts)).toEqual({ email: "staff@example.com", sub: "s-1" });
  });
  it("rejects wrong audience, issuer, expiry, nbf, email, allowlist", () => {
    expect(() => validateAccessClaims(validPayload({ aud: "other" }), opts)).toThrow(/aud/);
    expect(() => validateAccessClaims(validPayload({ iss: "https://evil.example" }), opts)).toThrow(/iss/);
    expect(() => validateAccessClaims(validPayload({ exp: 1_000 }), opts)).toThrow(/expired/);
    expect(() => validateAccessClaims(validPayload({ nbf: 1_900_000_000 }), opts)).toThrow(/not yet valid/);
    expect(() => validateAccessClaims(validPayload({ email: "not-an-email" }), opts)).toThrow(/email/);
    expect(() => validateAccessClaims(validPayload(), { ...opts, allowlist: ["boss@example.com"] })).toThrow(
      /allowlisted/,
    );
    expect(validateAccessClaims(validPayload(), { ...opts, allowlist: ["staff@example.com"] }).email).toBe(
      "staff@example.com",
    );
  });
  it("parses team domain and allowlist", () => {
    expect(normalizeAccessTeam("https://team.cloudflareaccess.com/")).toBe(TEAM);
    expect(() => normalizeAccessTeam("")).toThrow(/ACCESS_TEAM_DOMAIN/);
    expect(parseAccessAllowlist("A@X.com, b@y.com ")).toEqual(["a@x.com", "b@y.com"]);
  });
});

describe("access token verification (offline RS256)", () => {
  it("verifies a properly signed token end to end", async () => {
    useAccessEnv();
    const token = signJwt({}, validPayload());
    await expect(verifyAccessToken(token)).resolves.toEqual({ email: "staff@example.com", sub: "s-1" });
  });
  it("rejects tampered payloads, unknown kids, missing config", async () => {
    useAccessEnv();
    const good = signJwt({}, validPayload()).split(".");
    const tampered = `${good[0]}.${b64url(validPayload({ email: "attacker@evil.com" }))}.${good[2]}`;
    await expect(verifyAccessToken(tampered)).rejects.toThrow(/signature/);
    await expect(verifyAccessToken(signJwt({ kid: "nope" }, validPayload()))).rejects.toThrow(/unknown access key/);
    vi.unstubAllEnvs();
    __setAccessCerts(async () => new Map([[KID, publicKey]]));
    await expect(verifyAccessToken(signJwt({}, validPayload()))).rejects.toThrow(/ACCESS_TEAM_DOMAIN/);
  });
});

describe("provider routes with access JWT", () => {
  it("accepts assertion-header JWTs, rejects bad ones, keeps test tokens locally", async () => {
    useAccessEnv();
    const app = buildApp();
    const good = signJwt({}, validPayload());
    const viaAssertion = await app.inject({
      method: "GET",
      url: "/p/requests",
      headers: { "cf-access-jwt-assertion": good },
    });
    expect(viaAssertion.statusCode).toBe(200);
    const viaBearer = await app.inject({
      method: "GET",
      url: "/p/requests",
      headers: { authorization: `Bearer ${good}` },
    });
    expect(viaBearer.statusCode).toBe(200);
    const bad = await app.inject({
      method: "GET",
      url: "/p/requests",
      headers: { authorization: "Bearer aaa.bbb.ccc" },
    });
    expect(bad.statusCode).toBe(401);
    const legacy = await app.inject({
      method: "GET",
      url: "/p/requests",
      headers: { authorization: "Bearer test-provider" },
    });
    expect(legacy.statusCode).toBe(200);
  });
});
