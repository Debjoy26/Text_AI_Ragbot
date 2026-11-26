import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { withTenant } from "./pg.js";

describe("tenant-scoped pg helper", () => {
  function fakePool(log: string[]) {
    return {
      connect: async () => ({
        query: vi.fn(async (text: string, params?: unknown[]) => {
          log.push(params ? `${text} :: ${JSON.stringify(params)}` : text);
          return [];
        }),
        release: vi.fn(),
      }),
    };
  }

  it("sets tenant context as a literal (SET rejects bind params) and commits", async () => {
    const log: string[] = [];
    const tid = "11111111-1111-1111-1111-111111111111";
    const out = await withTenant(fakePool(log) as never, tid, async (db) => {
      await db.query("SELECT 1");
      return "ok";
    });
    expect(out).toBe("ok");
    expect(log[0]).toBe("BEGIN");
    expect(log[1]).toBe(`SET LOCAL app.tenant_id = '${tid}'`);
    expect(log[log.length - 1]).toBe("COMMIT");
  });

  it("fails closed without a tenant, on non-UUID tenants, and rolls back on error", async () => {
    const log: string[] = [];
    await expect(withTenant(fakePool(log) as never, "", async () => {})).rejects.toThrow(/fail closed/);
    await expect(withTenant(fakePool(log) as never, "tenant-1", async () => {})).rejects.toThrow(/UUID/);
    await expect(
      withTenant(fakePool(log) as never, "11111111-1111-1111-1111-111111111111", async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(log).toContain("ROLLBACK");
  });

  it("migrations dir keeps 004 present", () => {
    const dir = join(dirname(fileURLToPath(import.meta.url)), "..", "migrations");
    expect(readFileSync(join(dir, "004_persistence.sql"), "utf8")).toContain("usage_monthly");
  });
});
