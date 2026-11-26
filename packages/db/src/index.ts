import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

/** One migration runner, applied identically everywhere. No dashboard DDL. */

export { withTenant as withTenantTx } from "./pg.js";
export type { TenantDb } from "./pg.js";
export * from "./repos.js";

export function listMigrations(dir: string): string[] {
  return readdirSync(dir)
    .filter((f) => f.endsWith(".sql"))
    .sort();
}

export function loadMigration(dir: string, file: string): string {
  return readFileSync(join(dir, file), "utf8");
}

export function withTenant<T>(tenantId: string, fn: () => T): T {
  if (!tenantId) throw new Error("tenant_id is required (fail closed)");
  // Real queries wrap this with `SET LOCAL app.tenant_id = '<uuid>'` on a
  // session-pooler connection. Transaction pooler must never be used here.
  return fn();
}

/** Test helper: every tenant row leaving the data layer must carry its tenant. */
export function assertTenantRow<T extends { tenant_id?: unknown }>(
  row: T,
  tenantId: string,
): void {
  if (row.tenant_id !== tenantId) {
    throw new Error("cross-tenant leak blocked: tenant_id mismatch");
  }
}
