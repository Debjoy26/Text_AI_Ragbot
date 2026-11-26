import type { Pool, PoolClient } from "pg";
import type { RowsDb } from "./repos.js";

/**
 * Tenant-scoped Postgres access.
 * - Pool points at DATABASE_URL locally, SESSION_POOLER_URL (session :5432, never
 *   transaction mode) in staging/prod.
 * - Every unit of work runs in a transaction with `SET LOCAL app.tenant_id`,
 *   so RLS policies hold even if an app predicate is missed.
 */

export interface TenantDb {
  query(text: string, params?: unknown[]): Promise<unknown>;
}

export async function withTenant<T>(
  pool: { connect(): Promise<PoolClient> },
  tenantId: string,
  fn: (db: RowsDb) => Promise<T>,
): Promise<T> {
  if (!tenantId) throw new Error("tenant_id is required (fail closed)");
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    // SET LOCAL is a utility statement: Postgres rejects $n bind parameters.
    // Interpolate only after strict UUID validation — anything else fails closed.
    if (!/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(tenantId)) {
      throw new Error("tenant_id must be a UUID (fail closed)");
    }
    await client.query(`SET LOCAL app.tenant_id = '${tenantId}'`);
    const result = await fn(client as unknown as RowsDb);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

export type { Pool };
