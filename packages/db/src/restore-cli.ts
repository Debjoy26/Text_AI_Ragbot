import { Pool } from "pg";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { restoreDb, verifyBackup } from "./backup.js";

/**
 * `RESTORE_TARGET_URL=<scratch-pooler-url> RESTORE_CONFIRM=YES pnpm --filter @ragbot/db restore [backup-dir]`
 * Replays a verified backup into an EMPTY scratch database (rehearsals only).
 * Refuses to run when the target equals the source pooler URL, or when the
 * target looks like production without RESTORE_ALLOW_PROD=YES.
 */
const target = process.env.RESTORE_TARGET_URL;
const source = process.env.SESSION_POOLER_URL || process.env.DATABASE_URL;
if (!target) {
  console.error("Set RESTORE_TARGET_URL to an empty scratch database (never the live one).");
  process.exit(1);
}
if (source && target === source) {
  console.error("refusing: target equals SESSION_POOLER_URL/DATABASE_URL.");
  console.error("If you pointed SESSION_POOLER_URL at scratch for migrate, point it back at live first, then re-run.");
  process.exit(1);
}
const dir = resolve(process.argv[2] ?? join(dirname(fileURLToPath(import.meta.url)), "..", "backups", "latest"));

const pool = new Pool({ connectionString: target });
try {
  const restored = await restoreDb(
    { query: (text: string, params?: unknown[]) => pool.query(text, params as never[]) as never },
    dir,
    {
      confirm: process.env.RESTORE_CONFIRM ?? "no",
      targetLabel: target,
      allowProd: process.env.RESTORE_ALLOW_PROD === "YES",
    },
  );
  console.log(`restore ok: ${restored.length} tables -> scratch (verify: ${verifyBackup(dir).ok ? "clean" : "MISMATCH"})`);
} finally {
  await pool.end();
}
