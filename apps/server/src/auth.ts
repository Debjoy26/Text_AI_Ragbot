import type { RequestContext } from "./tenant.js";

/**
 * P1-STUB auth. Test-only token formats; real verification lands with staging:
 * - client: `Bearer test-client:<tenant-uuid>:<owner|member>`
 * - provider: `Bearer test-provider` (allowlist + Access JWT in staging/prod)
 *
 * Production guard: test tokens are ALWAYS refused when NODE_ENV=production,
 * so a staging/prod deploy can never authenticate on test credentials —
 * wiring real verification is a launch gate, not an option.
 */

function isProduction(): boolean {
  return process.env.NODE_ENV === "production";
}

export function clientContextFromHeader(
  header: string | undefined,
): RequestContext {
  const m = /^Bearer test-client:([0-9a-f-]{36}):(owner|member)$/.exec(
    header ?? "",
  );
  if (!m) {
    throw Object.assign(new Error("unauthorized client"), { statusCode: 401 });
  }
  if (isProduction()) {
    throw Object.assign(new Error("test auth disabled in production"), { statusCode: 401 });
  }
  return { tenantId: m[1], actor: `client:${m[2]}`, role: "client", clientRole: m[2] as "owner" | "member" };
}

export function providerContextFromHeader(
  header: string | undefined,
): RequestContext {
  if (header !== "Bearer test-provider") {
    throw Object.assign(new Error("unauthorized provider"), { statusCode: 401 });
  }
  if (isProduction()) {
    throw Object.assign(new Error("test auth disabled in production"), { statusCode: 401 });
  }
  return { tenantId: null, actor: "provider:staff", role: "provider" };
}
