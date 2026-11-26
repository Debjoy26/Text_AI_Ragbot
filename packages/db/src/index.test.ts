import { describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { assertTenantRow, listMigrations, withTenant } from "./index.js";

describe("db foundations", () => {
  it("fails closed without tenant", () => {
    expect(() => withTenant("", () => 1)).toThrow(/fail closed/);
  });

  it("blocks cross-tenant rows", () => {
    expect(() =>
      assertTenantRow({ tenant_id: "a" }, "b"),
    ).toThrow(/cross-tenant/);
    expect(() =>
      assertTenantRow({ tenant_id: "a" }, "a"),
    ).not.toThrow();
  });

  it("lists migrations in order", () => {
    const dir = join(dirname(fileURLToPath(import.meta.url)), "..", "migrations");
    // Only .sql files count; 001 must be first.
    const files = listMigrations(dir).filter((f) => f.endsWith(".sql"));
    expect(files[0]).toBe("001_init.sql");
  });
});
