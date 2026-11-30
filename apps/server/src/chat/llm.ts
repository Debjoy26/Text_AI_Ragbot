import { FakeLlmProvider, GeminiLlmProvider, type LlmProvider } from "@ragbot/llm";
import { resolveGeminiKey } from "../auth/apikeys.js";
import { loadEnv } from "../env.js";
import type { Stores } from "../bots/store.js";

/**
 * Provider selection — the answer to "why fake when a Gemini key exists".
 * - LLM_PROVIDER unset (or anything but "gemini"): FakeLlmProvider always.
 *   Zero paid calls, deterministic locally/CI. This is the default.
 * - LLM_PROVIDER=gemini: per-tenant GeminiLlmProvider via the resolved
 *   BYOK/managed/platform key. Throws a 503-shaped error when no key
 *   resolves, so callers fail closed instead of silently answering with
 *   the fake while the operator thinks the site is live.
 */
export function isLiveLlm(raw: Record<string, string | undefined> = process.env): boolean {
  return raw.LLM_PROVIDER === "gemini";
}

export function llmForTenant(stores: Stores, tenantId: string): LlmProvider {
  if (!isLiveLlm()) return new FakeLlmProvider();
  const { key } = resolveGeminiKey(tenantId, stores);
  if (!key) {
    throw Object.assign(new Error("tenant key missing or invalid — contact provider"), { statusCode: 503 });
  }
  const env = loadEnv();
  return new GeminiLlmProvider(key, { chatModel: env.GEMINI_MODEL, embeddingModel: env.EMBEDDING_MODEL });
}

/** Per-request embedder with the right retrieval task type (documents at ingest, queries at chat/search). */
export function embedderForTenant(
  stores: Stores,
  tenantId: string,
  taskType: "RETRIEVAL_QUERY" | "RETRIEVAL_DOCUMENT",
): { embed: (texts: string[]) => Promise<number[][]> } {
  const provider = llmForTenant(stores, tenantId);
  return { embed: (texts: string[]) => provider.embed({ texts, taskType }) };
}
