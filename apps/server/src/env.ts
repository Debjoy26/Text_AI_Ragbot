import { z } from "zod";

const Env = z.object({
  PORT: z.coerce.number().int().positive().default(3000),
  DATABASE_URL: z
    .string()
    .min(1)
    .default("postgres://postgres:postgres@localhost:5432/ragbot"),
  SESSION_POOLER_URL: z.string().optional(),
  GEMINI_API_KEY: z.string().optional(),
  GEMINI_MODEL: z.string().default("gemini-3.5-flash-lite"),
  EMBEDDING_MODEL: z.string().default("gemini-embedding-2"),
  EMBEDDING_DIMENSIONS: z.coerce.number().int().default(768),
  API_PUBLIC_BASE_URL: z.string().url().default("http://localhost:3000"),
  SESSION_SECRET: z.string().min(8).default("p3-dev-min-8-chars-change-me"),
  MANIFEST_SECRET: z.string().min(8).default("p3-dev-min-8-chars-change-me"),
  KEY_ENCRYPTION_KEY: z.string().min(1).optional(),
  GOOGLE_CLIENT_ID: z.string().min(1).optional(),
  TURNSTILE_SECRET: z.string().min(1).optional(),
  ACCESS_TEAM_DOMAIN: z.string().min(1).optional(),
  ACCESS_AUD: z.string().min(1).optional(),
  ACCESS_ALLOWLIST: z.string().optional(),
  PROVIDER_GOOGLE_ALLOWLIST: z.string().optional(),
  STORE_BACKEND: z.enum(["memory", "pg"]).default("memory"),
  /** "fake" (default): deterministic local provider, zero paid calls. "gemini": live per-tenant Gemini (paid). */
  LLM_PROVIDER: z.enum(["fake", "gemini"]).default("fake"),
});

export type AppEnv = z.infer<typeof Env>;

/** Fail fast at startup — never boot with invalid env. */
export function loadEnv(raw: Record<string, string | undefined> = process.env): AppEnv {
  const parsed = Env.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`invalid env: ${parsed.error.message}`);
  }
  if (parsed.data.EMBEDDING_DIMENSIONS !== 768) {
    throw new Error("EMBEDDING_DIMENSIONS must be 768 (Gate 1 pin)");
  }
  // Debug-mode guard: dev-default secrets must never reach production.
  if (raw.NODE_ENV === "production") {
    for (const [name, value] of [
      ["SESSION_SECRET", parsed.data.SESSION_SECRET],
      ["MANIFEST_SECRET", parsed.data.MANIFEST_SECRET],
    ] as const) {
      if (value.length < 32 || value.startsWith("p3-dev-")) {
        throw new Error(`${name} must be a strong secret in production (refusing dev default)`);
      }
    }
  }
  return parsed.data;
}
