import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * A wrong query must never delete the whole database: app code is forbidden
 * from issuing destructive SQL. DDL lives only in packages/db/migrations
 * (reviewed, transactional, skip-if-applied) and is never built from input.
 */
const DANGEROUS = /\b(TRUNCATE|DROP\s+(TABLE|DATABASE|SCHEMA)|DELETE\s+FROM)\b/i;

function* walk(dir: string): Generator<string> {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (entry === "node_modules" || entry === "dist" || entry.startsWith(".")) continue;
    if (statSync(full).isDirectory()) yield* walk(full);
    else if (/\.tsx?$/.test(entry)) yield full;
  }
}

describe("no destructive SQL in app code", () => {
  it("finds no TRUNCATE / DROP TABLE|DATABASE|SCHEMA / DELETE FROM outside migrations", () => {
    const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
    const offenders: string[] = [];
    for (const file of walk(repoRoot)) {
      if (file.includes(`${"packages"}${"/"}db${"/"}migrations`)) continue;
      if (file.endsWith(".test.ts")) continue;
      const src = readFileSync(file, "utf8");
      // Allow the guardrail's own pattern and comments naming the rule.
      const lines = src.split("\n");
      lines.forEach((line, i) => {
        const stripped = line.replace(/^\s*(\/\/|\*|#).*/, "");
        if (DANGEROUS.test(stripped) && !stripped.includes("DANGEROUS")) {
          offenders.push(`${file}:${i + 1}: ${line.trim().slice(0, 100)}`);
        }
      });
    }
    expect(offenders).toEqual([]);
  });
});
