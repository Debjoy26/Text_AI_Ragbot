import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { migrate } from "./migrate.js";

const dir = join(dirname(fileURLToPath(import.meta.url)), "..", "migrations");

describe("migrate runner", () => {
  it("applies migrations in order, one transaction each, recording progress", async () => {
    const seen: string[] = [];
    const db = {
      query: vi.fn(async (text: string) => {
        seen.push(String(text).slice(0, 6));
        return [];
      }),
    };
    const applied = await migrate(db, dir);
    expect(applied).toEqual([
      "001_init.sql",
      "002_onboarding.sql",
      "003_knowledge.sql",
      "004_persistence.sql",
      "005_indexes.sql",
      "006_bots_pk.sql",
      "007_tenant_keys.sql",
      "008_bot_contact.sql",
      "009_bot_config.sql",
      "010_global_appearance.sql",
      "011_global_flags.sql",
      "012_bot_challenge.sql",
      "013_voice.sql",
    ]);
    expect(seen.filter((s) => s === "BEGIN").length).toBe(13);
    expect(seen.filter((s) => s === "COMMIT").length).toBe(13);
  });

  it("skips already-applied files so re-runs are no-ops", async () => {
    const seen: string[] = [];
    const db = {
      query: vi.fn(async (text: string) => {
        if (String(text).startsWith("SELECT filename")) {
          return { rows: [{ filename: "001_init.sql" }, { filename: "002_onboarding.sql" }] };
        }
        seen.push(String(text).slice(0, 6));
        return [];
      }),
    };
    const applied = await migrate(db, dir);
    expect(applied).toEqual(["003_knowledge.sql", "004_persistence.sql", "005_indexes.sql", "006_bots_pk.sql", "007_tenant_keys.sql", "008_bot_contact.sql", "009_bot_config.sql", "010_global_appearance.sql", "011_global_flags.sql", "012_bot_challenge.sql", "013_voice.sql"]);
    expect(seen.filter((s) => s === "BEGIN").length).toBe(11);
  });

  it("refuses path-traversal filenames", async () => {
    const db = { query: vi.fn(async () => []) };
    await expect(migrate(db, dir, ["../evil.sql"] as string[])).rejects.toThrow(/unsafe/);
    await expect(migrate(db, dir, ["sub/dir.sql"] as string[])).rejects.toThrow(/unsafe/);
  });

  it("rolls back the file that fails and reports its name", async () => {
    const db = {
      query: vi.fn(async (text: string) => {
        if (String(text).includes("CREATE EXTENSION IF NOT EXISTS vector")) {
          throw new Error("no pgvector here");
        }
        return [];
      }),
    };
    await expect(migrate(db, dir)).rejects.toThrow(/003_knowledge\.sql/);
  });
});
