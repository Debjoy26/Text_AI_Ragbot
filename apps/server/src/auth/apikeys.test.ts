import { afterEach, describe, expect, it, vi } from "vitest";
import { createStores } from "../bots/store.js";
import {
  assertTenantKeyUsable,
  fingerprintKey,
  openKey,
  resolveGeminiKey,
  sealKey,
  validateKeyFormat,
} from "./apikeys.js";

const KEK = "ab".repeat(32);
const KEY = "AIzaSyTestKey1234567890abcdef";

function useKek(kek: string | undefined = KEK): void {
  if (kek === undefined) vi.stubEnv("KEY_ENCRYPTION_KEY", "");
  else vi.stubEnv("KEY_ENCRYPTION_KEY", kek);
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("tenant key crypto", () => {
  it("seals and opens round-trip; fingerprint hides the secret", () => {
    useKek();
    const sealed = sealKey(KEY);
    expect(openKey(sealed)).toBe(KEY);
    const fp = fingerprintKey(KEY);
    expect(sealed.fingerprint).toBe(fp);
    expect(fp).toContain(KEY.slice(-4));
    expect(fp).not.toContain(KEY.slice(0, 12));
  });
  it("rejects bad formats and missing/short KEK", () => {
    useKek();
    expect(() => validateKeyFormat("short")).toThrow();
    expect(() => validateKeyFormat("has space in key 12345")).toThrow();
    expect(() => sealKey(KEY)).not.toThrow();
    useKek("tooshort");
    expect(() => sealKey(KEY)).toThrow(/32 bytes/);
    vi.stubEnv("KEY_ENCRYPTION_KEY", "");
    expect(() => sealKey(KEY)).toThrow(/not configured/);
  });
  it("wrong KEK or tampered row fails closed", () => {
    useKek();
    const sealed = sealKey(KEY);
    useKek("cd".repeat(32));
    expect(() => openKey(sealed)).toThrow(/cannot decrypt/);
    useKek();
    expect(() => openKey({ ...sealed, ciphertext: sealed.ciphertext.slice(0, -2) + "AA" })).toThrow();
  });
});

describe("tenant key resolution", () => {
  it("platform by default; managed/byok decrypt; corrupt rows fail closed", () => {
    useKek();
    vi.stubEnv("GEMINI_API_KEY", "platform-key");
    const stores = createStores();
    const tid = "11111111-1111-1111-1111-111111111111";
    expect(resolveGeminiKey(tid, stores)).toEqual({ source: "platform", key: "platform-key" });
    expect(assertTenantKeyUsable(tid, stores)).toBe("platform");
    stores.tenantKeys.set(tid, { ...sealKey(KEY), mode: "byok", updatedAt: new Date().toISOString() });
    expect(resolveGeminiKey(tid, stores)).toEqual({ source: "byok", key: KEY });
    expect(assertTenantKeyUsable(tid, stores)).toBe("byok");
    const corrupt = { ...sealKey(KEY), mode: "managed" as const, tag: "AAAAAAAAAAAA" };
    stores.tenantKeys.set(tid, { ...corrupt, updatedAt: new Date().toISOString() });
    expect(resolveGeminiKey(tid, stores)).toEqual({ source: "managed", key: null });
    expect(() => assertTenantKeyUsable(tid, stores)).toThrowError(
      expect.objectContaining({ statusCode: 503 }),
    );
    vi.unstubAllEnvs();
  });
});
