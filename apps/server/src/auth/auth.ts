import { createVerify, X509Certificate, type KeyObject } from "node:crypto";
import { OAuth2Client } from "google-auth-library";
import type { RequestContext } from "../runtime/tenant.js";

/**
 * Client + provider authentication.
 * - Test tokens (`test-client:*`, `test-provider`) work everywhere EXCEPT
 *   production, where they are hard-refused. Real verification is a staging
 *   gate; until then the stub keeps local/CI hermetic.
 * - Google ID tokens (JWT shape): verified with google-auth-library against
 *   GOOGLE_CLIENT_ID, then mapped to a tenant+role via the account link created
 *   at first sign-in (`POST /c/auth/google`). Unknown Google users get no
 *   access until that onboarding step runs.
 * - Provider console: test token (non-prod) or Cloudflare Access JWT —
 *   either the `cf-access-jwt-assertion` header Access adds at the origin,
 *   or the JWT as a Bearer token. Verified RS256 against the team certs,
 *   audience = ACCESS_AUD, issuer = the team domain, optional
 *   ACCESS_ALLOWLIST email gate. Missing config fails closed.
 */

function isProduction(): boolean {
  return process.env.NODE_ENV === "production";
}

export interface GoogleIdentity {
  sub: string;
  email: string;
}

let googleClient: OAuth2Client | null = null;

export let verifyGoogleToken: (idToken: string) => Promise<GoogleIdentity> = async (idToken) => {
  const clientId = process.env.GOOGLE_CLIENT_ID;
  if (!clientId) throw new Error("GOOGLE_CLIENT_ID is not configured");
  googleClient ??= new OAuth2Client(clientId);
  const ticket = await googleClient.verifyIdToken({ idToken, audience: clientId });
  const payload = ticket.getPayload();
  if (!payload?.sub || !payload.email || payload.email_verified === false) {
    throw new Error("unverified google identity");
  }
  return { sub: payload.sub, email: payload.email };
};

/** Test seam: deterministic Google identities without network. Restored after each use. */
export function __setGoogleVerifier(fn: typeof verifyGoogleToken): void {
  verifyGoogleToken = fn;
}

const TEST_CLIENT_RE = /^test-client:([0-9a-f-]{36}):(owner|member)$/;

function deny(message: string, statusCode = 401): never {
  throw Object.assign(new Error(message), { statusCode });
}

function forbidTestTokensInProd(): void {
  if (isProduction()) deny("test auth disabled in production");
}

/** Test-token path only (kept for local/CI). Google tokens go through authenticateClient. */
export function clientContextFromHeader(header: string | undefined): RequestContext {
  const m = TEST_CLIENT_RE.exec(header?.replace(/^Bearer /, "") ?? "");
  if (!m) deny("unauthorized client");
  forbidTestTokensInProd();
  return { tenantId: m[1], actor: `client:${m[2]}`, role: "client", clientRole: m[2] as "owner" | "member" };
}

export function providerContextFromHeader(header: string | undefined): RequestContext {
  if (header !== "Bearer test-provider") deny("unauthorized provider");
  forbidTestTokensInProd();
  return { tenantId: null, actor: "provider:staff", role: "provider" };
}

/**
 * Full client authentication: test tokens (non-prod) or Google ID tokens
 * (verified, then resolved to a tenant via the sign-in link).
 */
export async function authenticateClient(
  header: string | undefined,
  findLink: (googleSub: string) => { tenantId: string; role: "owner" | "member" } | undefined,
): Promise<RequestContext> {
  const raw = (header ?? "").replace(/^Bearer /, "");
  const test = TEST_CLIENT_RE.exec(raw);
  if (test) return clientContextFromHeader(header);
  if (raw.split(".").length !== 3 || !raw) deny("unauthorized client");
  let identity: GoogleIdentity;
  try {
    identity = await verifyGoogleToken(raw);
  } catch {
    deny("unauthorized client");
    throw new Error("unreachable");
  }
  const link = findLink(`google:${identity.sub}`);
  if (!link) deny("unknown account — sign in first", 403);
  return {
    tenantId: link.tenantId,
    actor: `client:${link.role}`,
    role: "client",
    clientRole: link.role,
  };
}

// ---- Cloudflare Access (provider console) ----

export interface AccessIdentity {
  email: string;
  sub?: string;
}

/** `https://team.cloudflareaccess.com/` → `team.cloudflareaccess.com`. Throws when unset. */
export function normalizeAccessTeam(raw: string | undefined): string {
  const team = (raw ?? "").replace(/^https?:\/\//, "").replace(/\/+$/, "");
  if (!team || !team.includes(".")) throw new Error("ACCESS_TEAM_DOMAIN is not configured");
  return team;
}

export function parseAccessAllowlist(raw: string | undefined): string[] {
  return (raw ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter((s) => s.includes("@"));
}

function b64urlDecode(segment: string): Buffer {
  return Buffer.from(segment.replace(/-/g, "+").replace(/_/g, "/"), "base64");
}

let accessCertCache: { at: number; keys: Map<string, KeyObject> } | null = null;
const ACCESS_CERT_TTL_MS = 10 * 60 * 1000;

let fetchAccessCertsImpl: ((team: string) => Promise<Map<string, KeyObject>>) | null = null;

/** Test seam: inject certs without network. Restored after each use. */
export function __setAccessCerts(fn: ((team: string) => Promise<Map<string, KeyObject>>) | null): void {
  fetchAccessCertsImpl = fn;
  accessCertCache = null;
}

async function getAccessCerts(team: string): Promise<Map<string, KeyObject>> {
  if (fetchAccessCertsImpl) return fetchAccessCertsImpl(team);
  if (accessCertCache && Date.now() - accessCertCache.at < ACCESS_CERT_TTL_MS) return accessCertCache.keys;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 10_000);
  try {
    const res = await fetch(`https://${team}/cdn-cgi/access/certs`, { signal: ctrl.signal });
    if (!res.ok) throw new Error(`access certs HTTP ${res.status}`);
    const body = (await res.json()) as { keys?: { kid?: string; x5c?: string[] }[] };
    const keys = new Map<string, KeyObject>();
    for (const k of body.keys ?? []) {
      if (k.kid && k.x5c?.[0]) keys.set(k.kid, new X509Certificate(Buffer.from(k.x5c[0], "base64")).publicKey);
    }
    accessCertCache = { at: Date.now(), keys };
    return keys;
  } finally {
    clearTimeout(timer);
  }
}

/** Pure claim check — no network, fully unit-testable. Throws on any mismatch. */
export function validateAccessClaims(
  payload: unknown,
  opts: { aud: string; iss: string; allowlist?: string[]; nowMs?: number },
): AccessIdentity {
  const p = payload as Record<string, unknown>;
  const aud = p.aud;
  const audOk = Array.isArray(aud) ? aud.includes(opts.aud) : aud === opts.aud;
  if (!audOk) throw new Error("access aud mismatch");
  if (p.iss !== opts.iss) throw new Error("access iss mismatch");
  const now = Math.floor((opts.nowMs ?? Date.now()) / 1000);
  if (typeof p.exp !== "number" || p.exp + 30 < now) throw new Error("access token expired");
  if (typeof p.nbf === "number" && p.nbf - 30 > now) throw new Error("access token not yet valid");
  const email = typeof p.email === "string" ? p.email.toLowerCase() : "";
  if (!email || !email.includes("@")) throw new Error("access identity has no email");
  if (opts.allowlist?.length && !opts.allowlist.includes(email)) {
    throw new Error("access email not allowlisted");
  }
  return { email, sub: typeof p.sub === "string" ? p.sub : undefined };
}

export let verifyAccessToken: (token: string) => Promise<AccessIdentity> = async (token) => {
  const team = normalizeAccessTeam(process.env.ACCESS_TEAM_DOMAIN);
  const aud = process.env.ACCESS_AUD;
  if (!aud) throw new Error("ACCESS_AUD is not configured");
  const parts = token.split(".");
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) throw new Error("malformed access token");
  const header = JSON.parse(b64urlDecode(parts[0]).toString("utf8")) as { kid?: string; alg?: string };
  if (header.alg !== "RS256" || !header.kid) throw new Error("unexpected access key");
  const certs = await getAccessCerts(team);
  const key = certs.get(header.kid);
  if (!key) throw new Error("unknown access key");
  const ok = createVerify("RSA-SHA256")
    .update(`${parts[0]}.${parts[1]}`)
    .verify(key, b64urlDecode(parts[2]));
  if (!ok) throw new Error("bad access signature");
  const payload: unknown = JSON.parse(b64urlDecode(parts[1]).toString("utf8"));
  return validateAccessClaims(payload, {
    aud,
    iss: `https://${team}`,
    allowlist: parseAccessAllowlist(process.env.ACCESS_ALLOWLIST),
  });
};

/** Test seam: deterministic Access identities without network. Restored after each use. */
export function __setAccessVerifier(fn: typeof verifyAccessToken): void {
  verifyAccessToken = fn;
}

/**
 * Full provider authentication: test token (non-prod only), Cloudflare
 * Access JWT (when ACCESS_* is configured), or Google staff JWT (when
 * PROVIDER_GOOGLE_ALLOWLIST is configured). Missing config fails closed.
 * Portal client identities can never pass: they are Google JWTs for emails
 * outside the staff allowlist and carry no Access signature.
 */
export async function authenticateProvider(
  authorization: string | undefined,
  accessAssertion?: string | string[],
): Promise<RequestContext> {
  const test = /^Bearer test-provider$/.exec(authorization ?? "");
  if (test) return providerContextFromHeader(authorization);
  const raw = accessAssertion ?? (authorization ?? "").replace(/^Bearer /, "");
  const token = (Array.isArray(raw) ? raw[0] : raw)?.trim() ?? "";
  if (token.split(".").length !== 3 || !token) deny("unauthorized provider");
  if (process.env.ACCESS_TEAM_DOMAIN && process.env.ACCESS_AUD) {
    try {
      const identity = await verifyAccessToken(token);
      return { tenantId: null, actor: `provider:${identity.email}`, role: "provider" };
    } catch {
      // Fall through to the Google staff path (wrong-issuer tokens land here).
    }
  }
  const staff = parseAccessAllowlist(process.env.PROVIDER_GOOGLE_ALLOWLIST);
  if (!staff.length) deny("unauthorized provider");
  let gid: GoogleIdentity;
  try {
    gid = await verifyGoogleToken(token);
  } catch {
    deny("unauthorized provider");
    throw new Error("unreachable");
  }
  const email = gid.email.toLowerCase();
  if (!staff.includes(email)) deny("not a provider account", 403);
  return { tenantId: null, actor: `provider:${email}`, role: "provider" };
}
