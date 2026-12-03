import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Backup / verify / restore for operator-driven safety.
 * Pure Node + pg (no pg_dump binary): works on Windows, WSL2, and Render.
 *
 * - backupDb: dumps every known table to one JSON file each + manifest
 *   (timestamp, migrations applied, per-table row counts). Must run on the
 *   postgres *owner* connection (migrations run as owner, so RLS is bypassed
 *   and every tenant is captured) — never on a tenant-scoped client.
 * - verifyBackup: checks the manifest, file presence/parseability, and that
 *   recorded row counts match the files. Run before any restore.
 * - restoreDb: replays a verified backup into an EMPTY scratch database
 *   (staging rehearsal), one transaction per table, INSERT ... ON CONFLICT
 *   DO NOTHING. Refuses to run without RESTORE_CONFIRM=YES and never targets
 *   a database whose name suggests production unless RESTORE_ALLOW_PROD=YES.
 */

export const BACKUP_TABLES = [
  "tenants",
  "accounts",
  "users",
  "bots",
  "service_requests",
  "subscriptions",
  "bot_origins",
  "grants",
  "documents",
  "chunks",
  "ingest_jobs",
  "faqs",
  "manifests",
  "conversations",
  "messages",
  "usage_monthly",
  "outbox",
  "audit_log",
  "tenant_api_keys",
  "global_flags",
  "voice_settings",
  "voice_usage_monthly",
];

export interface BackupManifest {
  takenAt: string;
  migrations: string[];
  tables: Record<string, number>;
}

export interface BackupDb {
  query(text: string, params?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
}

export async function backupDb(db: BackupDb, dir: string): Promise<BackupManifest> {
  mkdirSync(dir, { recursive: true });
  const tables: Record<string, number> = {};
  for (const table of BACKUP_TABLES) {
    let rows: Record<string, unknown>[];
    try {
      const res = await db.query(`SELECT * FROM ${table}`);
      rows = res.rows;
    } catch (err) {
      // Table from a not-yet-applied migration (e.g. backing up before
      // migrating): record 0 rows instead of failing the whole backup.
      // Anything else (connection, permissions) still fails fast.
      if ((err as { code?: string }).code !== "42P01") throw err;
      console.warn(`backup: table ${table} does not exist yet (migration pending?) — recorded as 0 rows`);
      rows = [];
    }
    tables[table] = rows.length;
    // JSON-safe: pgvector `vector` arrives as a string like "[0.1, ...]" and
    // re-inserts verbatim; timestamptz/uuid arrive as strings already.
    writeFileSync(join(dir, `${table}.json`), JSON.stringify(rows));
  }
  const mig = await db.query("SELECT filename FROM _migrations ORDER BY filename");
  const manifest: BackupManifest = {
    takenAt: new Date().toISOString(),
    migrations: mig.rows.map((r) => String(r.filename)).filter(Boolean),
    tables,
  };
  writeFileSync(join(dir, "manifest.json"), JSON.stringify(manifest, null, 2));
  return manifest;
}

export function verifyBackup(dir: string): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  let manifest: BackupManifest;
  try {
    manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")) as BackupManifest;
  } catch {
    return { ok: false, errors: ["manifest.json missing or unparseable"] };
  }
  if (!manifest.migrations.length) errors.push("manifest lists no migrations");
  for (const table of BACKUP_TABLES) {
    let rows: unknown[];
    try {
      rows = JSON.parse(readFileSync(join(dir, `${table}.json`), "utf8")) as unknown[];
    } catch {
      errors.push(`${table}.json missing or unparseable`);
      continue;
    }
    if (!Array.isArray(rows)) {
      errors.push(`${table}.json is not an array`);
      continue;
    }
    if (rows.length !== (manifest.tables[table] ?? -1)) {
      errors.push(`${table}.json row count ${rows.length} != manifest ${manifest.tables[table]}`);
    }
  }
  return { ok: errors.length === 0, errors };
}

const IDENT = /^[a-z_][a-z0-9_]*$/;

/** Table/column names can never be $n parameters — allowlist them instead. */
function assertIdentifier(value: string, what: string): void {
  if (!IDENT.test(value)) throw new Error(`refusing unsafe SQL identifier in backup: ${what}`);
}

export async function restoreDb(
  db: BackupDb,
  dir: string,
  opts: { confirm: string; targetLabel: string; allowProd?: boolean },
): Promise<string[]> {
  if (opts.confirm !== "YES") {
    throw new Error("restore refused: set RESTORE_CONFIRM=YES explicitly");
  }
  if (/prod/i.test(opts.targetLabel) && !opts.allowProd) {
    throw new Error("restore refused: target looks like production (set allowProd to override)");
  }
  const check = verifyBackup(dir);
  if (check.ok === false || check.errors.length > 0) throw new Error(`restore refused: backup invalid: ${check.errors.join("; ")}`);
  const restored: string[] = [];
  for (const table of BACKUP_TABLES) {
    assertIdentifier(table, "table");
    const rows = JSON.parse(readFileSync(join(dir, `${table}.json`), "utf8")) as Record<string, unknown>[];
    if (!rows.length) continue;
    const cols = Object.keys(rows[0]);
    for (const c of cols) assertIdentifier(c, `column ${c} in ${table}`);
    const placeholders = cols.map((_, i) => `$${i + 1}`).join(", ");
    await db.query("BEGIN");
    try {
      for (const row of rows) {
        await db.query(
          `INSERT INTO ${table} (${cols.join(", ")}) VALUES (${placeholders}) ON CONFLICT DO NOTHING`,
          cols.map((c) => (typeof row[c] === "object" && row[c] !== null ? JSON.stringify(row[c]) : row[c])),
        );
      }
      await db.query("COMMIT");
    } catch (err) {
      await db.query("ROLLBACK");
      throw new Error(`restore of ${table} failed, rolled back: ${err instanceof Error ? err.message : err}`);
    }
    restored.push(table);
  }
  return restored;
}
