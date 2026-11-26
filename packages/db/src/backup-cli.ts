import { Pool } from "pg";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { backupDb, verifyBackup } from "./backup.js";

/**
 * `pnpm --filter @ragbot/db backup [outdir]` — read-only dump of every table
 * + manifest into ./backups/<timestamp>/. Safe on any environment (never writes
 * to the database). Must run on the postgres *owner* connection
 * (SESSION_POOLER_URL/DIRECT) so RLS doesn't hide tenant rows.
 */
const url = process.env.SESSION_POOLER_URL || process.env.DATABASE_URL;
if (!url) {
  console.error("Set SESSION_POOLER_URL or DATABASE_URL; refusing to guess a target.");
  process.exit(1);
}
const outdir =
  process.argv[2] ?? join(dirname(fileURLToPath(import.meta.url)), "..", "backups", new Date().toISOString().replace(/[:.]/g, "-"));
mkdirSync(outdir, { recursive: true });

const pool = new Pool({ connectionString: url });
try {
  const manifest = await backupDb(
    { query: (text: string, params?: unknown[]) => pool.query(text, params as never[]) as never },
    outdir,
  );
  const check = verifyBackup(outdir);
  const tables = Object.keys(manifest.tables).length;
  const rows = Object.values(manifest.tables).reduce((a: number, b: unknown) => a + Number(b), 0);
  console.log(`backup ok: ${tables} tables, ${rows} rows -> ${outdir} (verify: ${check.ok ? "clean" : check.errors.join("; ")})`);
  if (!check.ok) process.exit(1);
} finally {
  await pool.end();
}
