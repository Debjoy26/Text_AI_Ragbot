import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * P3 visitor sessions + abuse controls (docs §§11–12).
 * - Short-lived tokens bound to bot ID + origin (the public ID is not auth).
 * - Per-IP rate limits on the visitor API.
 * - Turnstile verification is an interface; test keys only at P3 (real check in staging).
 */

export interface SessionClaims {
  botId: string;
  origin: string;
  expiresAt: number;
}

function b64urlEncode(s: string): string {
  return Buffer.from(s, "utf8").toString("base64url");
}

export function issueSessionToken(
  secret: string,
  args: { botId: string; origin: string; ttlSec?: number; now?: number },
): string {
  const now = args.now ?? Date.now();
  const payload = JSON.stringify({
    botId: args.botId,
    origin: args.origin,
    expiresAt: now + (args.ttlSec ?? 900) * 1000,
  });
  const sig = createHmac("sha256", secret).update(payload).digest("hex");
  return `${b64urlEncode(payload)}.${sig}`;
}

export function verifySessionToken(
  secret: string,
  token: string,
  now = Date.now(),
  clockSkewMs = 30_000,
): SessionClaims {
  const [encoded, sig] = token.split(".");
  if (!encoded || !sig) throw new Error("malformed session");
  const payload = Buffer.from(encoded, "base64url").toString("utf8");
  let claims: SessionClaims;
  try {
    claims = JSON.parse(payload) as SessionClaims;
  } catch {
    throw new Error("malformed session");
  }
  const expected = Buffer.from(createHmac("sha256", secret).update(payload).digest("hex"), "hex");
  const actual = Buffer.from(sig, "hex");
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
    throw new Error("bad session signature");
  }
  if (!claims.botId || !claims.origin || typeof claims.expiresAt !== "number") {
    throw new Error("malformed session");
  }
  if (claims.expiresAt + clockSkewMs <= now) throw new Error("session expired");
  return claims;
}

/** Turnstile stub: test keys only. In production test tokens are refused outright —
 * real Turnstile verification is a staging gate, and the server must never
 * accept a test challenge in prod. */
export function verifyChallengeStub(token: string | undefined): boolean {
  if (process.env.NODE_ENV === "production") return false;
  if (!token) return false;
  return token === "test-turnstile-pass";
}

/** Normalize an origin/hostname for exact comparison (substring matching is spoofable). */
export function originHost(value: string): string | null {
  try {
    const url = value.includes("://") ? new URL(value) : new URL(`https://${value}`);
    return url.hostname.toLowerCase();
  } catch {
    return null;
  }
}

/** Exact hostname match — `evilexample.com` must never match `example.com`. */
export function originMatches(requestOrigin: string | undefined, boundOrigin: string): boolean {
  if (!requestOrigin) return true; // Non-browser clients send no Origin; token still required.
  const a = originHost(requestOrigin);
  const b = originHost(boundOrigin);
  return a !== null && b !== null && a === b;
}

export class RateLimiter {
  private readonly hits = new Map<string, number[]>();
  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
    private readonly maxKeys = 10_000,
  ) {}

  allow(key: string, now = Date.now()): { ok: boolean; retryAfterMs: number } {
    if (!this.hits.has(key) && this.hits.size >= this.maxKeys) {
      const oldest = this.hits.keys().next().value;
      if (oldest !== undefined) this.hits.delete(oldest);
    }
    const windowStart = now - this.windowMs;
    const recent = (this.hits.get(key) ?? []).filter((t) => t > windowStart);
    if (recent.length >= this.limit) {
      const retryAfterMs = recent[0] + this.windowMs - now;
      this.hits.set(key, recent);
      return { ok: false, retryAfterMs: Math.max(retryAfterMs, 0) };
    }
    recent.push(now);
    this.hits.set(key, recent);
    return { ok: true, retryAfterMs: 0 };
  }
}
