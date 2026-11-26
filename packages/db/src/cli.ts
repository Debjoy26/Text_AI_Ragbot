import { Client } from "pg";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { migrate } from "./migrate.js";

/**
 * Real migration run: `pnpm --filter @ragbot/db migrate`.
 * Target: DATABASE_URL locally, SESSION_POOLER_URL (session :5432) in staging/prod.
 * Destructive/hosted runs need explicit owner approval per §21 — this script never
 * runs on its own (no auto-migrate on boot, CI, or deploy).
 */
const url = process.env.SESSION_POOLER_URL || process.env.DATABASE_URL;
if (!url) {
  console.error("Set SESSION_POOLER_URL or DATABASE_URL; refusing to guess a target.");
  process.exit(1);
}

const dir = join(dirname(fileURLToPath(import.meta.url)), "..", "migrations");
const client = new Client({ connectionString: url });
await client.connect();
try {
  const applied = await migrate(
    { query: (text: string, params?: unknown[]) => client.query(text, params as never[]) },
    dir,
  );
  console.log(`applied: ${applied.join(", ") || "(none pending)"}`);
} finally {
  await client.end();
}
