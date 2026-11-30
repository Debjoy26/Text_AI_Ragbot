import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import type { KeyMode } from "@ragbot/shared";
import type { Stores } from "../bots/store.js";

/**
 * Per-tenant Gemini keys (platform | managed | byok).
 * - platform: shared GEMINI_API_KEY (default; no row, no crypto).
 * - managed: provider-provisioned key for this tenant (client pays provider).
 * - byok: client-supplied key (client pays Google).
 * Secrets are AES-256-GCM ciphertext under KEY_ENCRYPTION_KEY; only the
 * mode + a non-reversible fingerprint are ever stored readably, returned,
 * logged, or audited. Missing/undecryptable managed-byok keys fail closed
 * (503), never silently falling back to the platform key (that would
 * misattribute spend).
 */

export interface SealedKey {
  iv: string;
  ciphertext: string;
  tag: string;
  fingerprint: string;
}

export interface TenantKeyRecord {
  mode: Exclude<KeyMode, "platform">;
  iv: string;
  ciphertext: string;
  tag: string;
  fingerprint: string;
  updatedAt: string;
}

const KEY_RE = /^[A-Za-z0-9_-]{20,500}$/;

export function validateKeyFormat(key: unknown): asserts key is string {
  if (typeof key !== "string" || !KEY_RE.test(key)) {
    throw new Error("key must be 20-500 chars of letters/digits/_/-");
  }
}

function loadKek(): Buffer {
  const raw = (process.env.KEY_ENCRYPTION_KEY ?? "").trim().replace(/^"|"$/g, "");
  if (!raw) throw new Error("KEY_ENCRYPTION_KEY is not configured");
  let buf: Buffer;
  if (/^[0-9a-fA-F]{64}$/.test(raw)) buf = Buffer.from(raw, "hex");
  else {
    try {
      buf = Buffer.from(raw, "base64");
    } catch {
      throw new Error("KEY_ENCRYPTION_KEY must be 32 bytes as hex or base64");
    }
  }
  if (buf.length !== 32) throw new Error("KEY_ENCRYPTION_KEY must decode to 32 bytes");
  return buf;
}

/** Non-reversible display id: sha256 prefix + last4 (last4 alone can't recover the key). */
export function fingerprintKey(key: string): string {
  const h = createHash("sha256").update(key, "utf8").digest("hex");
  return `sha256:${h.slice(0, 12)}…${key.slice(-4)}`;
}

export function sealKey(plaintext: string): SealedKey {
  validateKeyFormat(plaintext);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", loadKek(), iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return {
    iv: iv.toString("base64"),
    ciphertext: ciphertext.toString("base64"),
    tag: cipher.getAuthTag().toString("base64"),
    fingerprint: fingerprintKey(plaintext),
  };
}

export function openKey(sealed: { iv: string; ciphertext: string; tag: string }): string {
  try {
    const decipher = createDecipheriv("aes-256-gcm", loadKek(), Buffer.from(sealed.iv, "base64"));
    decipher.setAuthTag(Buffer.from(sealed.tag, "base64"));
    return Buffer.concat([
      decipher.update(Buffer.from(sealed.ciphertext, "base64")),
      decipher.final(),
    ]).toString("utf8");
  } catch {
    throw new Error("cannot decrypt tenant key (wrong KEY_ENCRYPTION_KEY or corrupt row)");
  }
}

export type KeySource = "platform" | "managed" | "byok";

export interface SealedRow {
  iv: string | null;
  ciphertext: string | null;
  tag: string | null;
}

function sealedOf(rec: SealedRow): { iv: string; ciphertext: string; tag: string } {
  if (!rec.iv || !rec.ciphertext || !rec.tag) throw new Error("tenant key row incomplete");
  return { iv: rec.iv, ciphertext: rec.ciphertext, tag: rec.tag };
}

/** Fail-closed usability gate for billable paths (chat, ingest). */
export function assertTenantKeyUsable(tenantId: string, stores: Stores): KeySource {
  const rec = stores.tenantKeys.get(tenantId);
  if (!rec || rec.mode === "platform") return "platform";
  try {
    openKey(sealedOf(rec));
    return rec.mode;
  } catch {
    throw Object.assign(new Error("tenant key misconfigured — contact provider"), { statusCode: 503 });
  }
}

/**
 * Key-resolution seam for the real provider swap: selects which Gemini
 * credential a tenant's billable calls use. FakeLlmProvider stands in today;
 * the swap reads resolved.key. Returns null key only for platform (shared key
 * may legitimately be unset locally) or misconfigured rows (callers refuse).
 */
export function resolveGeminiKey(
  tenantId: string,
  stores: Stores,
): { source: KeySource; key: string | null } {
  const rec = stores.tenantKeys.get(tenantId);
  if (!rec || rec.mode === "platform") {
    return { source: "platform", key: process.env.GEMINI_API_KEY ?? null };
  }
  try {
    return { source: rec.mode, key: openKey(sealedOf(rec)) };
  } catch {
    return { source: rec.mode, key: null };
  }
}
