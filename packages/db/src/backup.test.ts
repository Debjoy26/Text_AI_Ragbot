import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { backupDb, BACKUP_TABLES, restoreDb, verifyBackup } from "./backup.js";

function fakeDb(seed: Record<string, Record<string, unknown>[]>) {
  const log: string[] = [];
  return {
    log,
    query: vi.fn(async (text: string) => {
      log.push(text);
      const m = /^SELECT \* FROM (\w+)/.exec(text);
      if (m) return { rows: seed[m[1]] ?? [] };
      if (text.startsWith("SELECT filename")) return { rows: [{ filename: "001_init.sql" }] };
      return { rows: [{}] };
    }),
  };
}

describe("backup / verify / restore", () => {
  it("round-trips every table with a manifest, then verifies clean", async () => {
    const seed: Record<string, Record<string, unknown>[]> = {
      tenants: [{ id: "t1", name: "acme" }],
      chunks: [{ id: "c1", embedding: "[0.1,0.2]", text: "hi" }],
      messages: [{ id: "m1", content: "hello", citations: ["j1"] }],
    };
    const db = fakeDb(seed);
    const dir = mkdtempSync(join(tmpdir(), "ragbot-backup-"));
    try {
      const manifest = await backupDb(db, dir);
      expect(Object.keys(manifest.tables)).toEqual(BACKUP_TABLES);
      expect(manifest.tables.tenants).toBe(1);
      expect(manifest.migrations).toContain("001_init.sql");
      // vector arrives as a string and must survive verbatim.
      const chunks = JSON.parse(readFileSync(join(dir, "chunks.json"), "utf8")) as { embedding: unknown }[];
      expect(chunks[0].embedding).toBe("[0.1,0.2]");
      expect(verifyBackup(dir)).toEqual({ ok: true, errors: [] });
      const restored = await restoreDb(db, dir, { confirm: "YES", targetLabel: "scratch" });
      expect(restored).toContain("tenants");
      expect(restored).toContain("chunks");
      expect(db.log.some((q) => q.includes("ON CONFLICT DO NOTHING"))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("records not-yet-migrated tables as 0 rows instead of failing the backup", async () => {
    const db = {
      query: vi.fn(async (text: string) => {
        if (/^SELECT \* FROM global_flags/.test(text)) {
          throw Object.assign(new Error('relation "global_flags" does not exist'), { code: "42P01" });
        }
        if (text.startsWith("SELECT filename")) return { rows: [{ filename: "001_init.sql" }] };
        return { rows: [] };
      }),
    };
    const dir = mkdtempSync(join(tmpdir(), "ragbot-backup-"));
    try {
      const manifest = await backupDb(db, dir);
      expect(manifest.tables.global_flags).toBe(0);
      expect(JSON.parse(readFileSync(join(dir, "global_flags.json"), "utf8"))).toEqual([]);
      expect(verifyBackup(dir)).toEqual({ ok: true, errors: [] });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("still fails fast on real database errors (not just missing tables)", async () => {
    const db = {
      query: vi.fn(async (text: string) => {
        if (/^SELECT \* FROM tenants/.test(text)) {
          throw Object.assign(new Error("connection terminated"), { code: "57P01" });
        }
        if (text.startsWith("SELECT filename")) return { rows: [{ filename: "001_init.sql" }] };
        return { rows: [] };
      }),
    };
    const dir = mkdtempSync(join(tmpdir(), "ragbot-backup-"));
    try {
      await expect(backupDb(db, dir)).rejects.toThrow(/connection terminated/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("refuses restore without explicit confirm, on prod-like targets, and on corrupt backups", async () => {
    const db = fakeDb({ tenants: [{ id: "t1" }] });
    const dir = mkdtempSync(join(tmpdir(), "ragbot-backup-"));
    try {
      await backupDb(db, dir);
      await expect(restoreDb(db, dir, { confirm: "no", targetLabel: "scratch" })).rejects.toThrow(/YES/);
      await expect(restoreDb(db, dir, { confirm: "YES", targetLabel: "prod-primary" })).rejects.toThrow(/production/);
      writeFileSync(join(dir, "tenants.json"), "not json{");
      await expect(
        restoreDb(db, dir, { confirm: "YES", targetLabel: "scratch" }),
      ).rejects.toThrow(/invalid/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects tampered backups with non-identifier columns", async () => {
    const db = fakeDb({ tenants: [{ id: "t1" }] });
    const dir = mkdtempSync(join(tmpdir(), "ragbot-backup-"));
    try {
      await backupDb(db, dir);
      writeFileSync(
        join(dir, "tenants.json"),
        JSON.stringify([{ id: "t1", 'x"); DROP TABLE tenants; --': 1 }]),
      );
      await expect(
        restoreDb(db, dir, { confirm: "YES", targetLabel: "scratch" }),
      ).rejects.toThrow(/unsafe SQL identifier/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
