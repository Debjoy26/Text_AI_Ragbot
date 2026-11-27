import { OAuth2Client } from "google-auth-library";
import type { RequestContext } from "./tenant.js";

/**
 * Client + provider authentication.
 * - Test tokens (`test-client:*`, `test-provider`) work everywhere EXCEPT
 *   production, where they are hard-refused. Real verification is a staging
 *   gate; until then the stub keeps local/CI hermetic.
 * - Google ID tokens (JWT shape): verified with google-auth-library against
 *   GOOGLE_CLIENT_ID, then mapped to a tenant+role via the account link created
 *   at first sign-in (`POST /c/auth/google`). Unknown Google users get no
 *   access until that onboarding step runs.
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
