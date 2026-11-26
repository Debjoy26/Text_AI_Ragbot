import { readFileSync } from "node:fs";
import { join } from "node:path";
import { listMigrations } from "./index.js";

export interface MigrationClient {
  query(text: string, params?: unknown[]): Promise<unknown>;
}

/**
 * Applies pending SQL migrations in filename order, one transaction per file,
 * recording in _migrations. Connection target: DATABASE_URL locally,
 * SESSION_POOLER_URL (session :5432, never transaction mode) in staging/prod.
 * Live-DB verification is staging-gated (no local Postgres in this environment).
 */
export async function migrate(
  db: MigrationClient,
  migrationsDir: string,
  files: string[] = listMigrations(migrationsDir),
): Promise<string[]> {
  await db.query(
    "CREATE TABLE IF NOT EXISTS _migrations (filename TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())",
  );
  const applied: string[] = [];
  for (const file of files) {
    await db.query("BEGIN");
    try {
      const sql = readFileSync(join(migrationsDir, file), "utf8");
      await db.query(sql);
      await db.query("INSERT INTO _migrations (filename) VALUES ($1) ON CONFLICT DO NOTHING", [file]);
      await db.query("COMMIT");
      applied.push(file);
    } catch (err) {
      await db.query("ROLLBACK");
      throw new Error(`migration ${file} failed: ${err instanceof Error ? err.message : err}`);
    }
  }
  return applied;
}
