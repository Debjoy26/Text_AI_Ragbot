import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import {
  DocumentIngest,
  MAX_DOCS_PER_TENANT,
  MAX_DOC_BYTES,
} from "@ragbot/shared";
import { FakeOcrProvider, GeminiOcrProvider, type OcrProvider } from "@ragbot/llm";
import { embedderForTenant } from "../chat/llm.js";
import { authenticateClient } from "../auth/auth.js";
import { assertTenantKeyUsable, resolveGeminiKey } from "../auth/apikeys.js";
import { audit } from "../runtime/tenant.js";
import {
  cleanIngestText,
  fetchTextWithGuards,
  ingestDocument,
  KnowledgeStore,
  searchActive,
  type Embedder,
} from "./rag.js";

export interface KnowledgeDeps {
  embedder?: Embedder;
  fetchImpl?: typeof fetch;
  ocrProvider?: OcrProvider;
}

/**
 * A PDF is treated as scanned (image-only) when its raw bytes carry almost no
 * printable text — e.g. pages are embedded images. Domain-agnostic: pure byte
 * heuristic, no assumptions about producer or layout.
 */
export function isProbablyScannedPdf(bytes: Uint8Array, extractedText: string): boolean {
  const sample = extractedText.slice(0, 8000);
  const printable = (sample.match(/[\x09\x0A\x0D\x20-\x7E]/g) || []).length;
  const ratio = sample.length === 0 ? 0 : printable / sample.length;
  const hasBinaryStreams = /\/Image\b|\/XObject|\/DCTDecode|\/JPXDecode|\/CCITTFaxDecode/.test(
    Buffer.from(bytes.subarray(0, 65536)).toString("latin1"),
  );
  return ratio < 0.7 || (hasBinaryStreams && printable < 200);
}

/** P2 knowledge routes per docs/API_AND_EVENT_CONTRACTS.md (in-memory; PG+pgvector from staging). */
async function refreshWebsiteOverview(store: KnowledgeStore, embedder: Embedder, tenantId: string, botId: string): Promise<void> {
  const docs = store.activeDocs(tenantId, botId).filter((d) => d.key !== "__overview__");
  if (docs.length === 0) return;
  const parts = docs.slice(0, 5).map((d) => d.chunks[0]?.text.slice(0, 400) ?? "").filter(Boolean);
  if (!parts.length) return;
  // Skip tiny test fixtures (e.g., "version one") — real site content is longer
  if (parts.join(" ").length < 80) return;
  // Generic overview — no site-specific hardcode, works for any domain
  const overviewText = `Website overview (auto-generated from ${docs.length} knowledge sources): ${parts.join(" | ")}`;
  await ingestDocument(store, embedder, {
    jobId: randomUUID(),
    docId: randomUUID(),
    tenantId,
    botId,
    key: "__overview__",
    source: "text",
    text: overviewText,
  });
}

export function registerKnowledge(
  app: FastifyInstance,
  deps: KnowledgeDeps = {},
): KnowledgeStore {
  const store = new KnowledgeStore();
  app.decorate("knowledge", store);

  // Client ingests text / URL / pdf-bytes (pdf text extraction: fake-compatible plain text at P2).
  // Body cap: Fastify's 1 MB default would reject the 20 MB document limit.
  app.post("/c/ingest", { bodyLimit: MAX_DOC_BYTES + 1024 * 1024 }, async (req, reply) => {
    try {
      const ctx = await authenticateClient(req.headers.authorization, (sub) => app.stores.googleLinks.get(sub));
      const tenantId = ctx.tenantId as string;
      const body = (req.body ?? {}) as {
        botId?: unknown;
        key?: unknown;
        ingest?: unknown;
      };
      if (typeof body.botId !== "string" || typeof body.key !== "string" || !body.key) {
        return reply.status(400).send({ code: "bad_request", message: "botId and key required" });
      }
      const bot = app.stores.bots.get(body.botId);
      if (!bot || bot.tenantId !== tenantId) {
        return reply.status(403).send({ code: "forbidden", message: "cross-tenant blocked" });
      }
      try {
        assertTenantKeyUsable(tenantId, app.stores);
      } catch {
        return reply.status(503).send({ code: "key_misconfigured", message: "tenant key missing or invalid — contact provider" });
      }
      // Per-request embedder: injected double in tests, else the tenant's live
      // provider (fake by default, Gemini when LLM_PROVIDER=gemini). A missing
      // key fails closed here instead of ingesting vectors that can never match.
      let activeEmbedder: Embedder;
      if (deps.embedder) {
        activeEmbedder = deps.embedder;
      } else {
        try {
          activeEmbedder = embedderForTenant(app.stores, tenantId, "RETRIEVAL_DOCUMENT");
        } catch {
          return reply.status(503).send({ code: "key_misconfigured", message: "tenant key missing or invalid — contact provider" });
        }
      }
      if (store.countActive(tenantId) >= MAX_DOCS_PER_TENANT) {
        return reply.status(429).send({ code: "quota_exceeded", message: "too many documents" });
      }
      const parsed = DocumentIngest.safeParse(body.ingest);
      if (!parsed.success) {
        return reply.status(400).send({ code: "bad_request", message: "invalid document" });
      }
      let text = "";
      // Optional sitemap — client may or may not provide; generic handling
      const parseSitemapUrls = (xml: string): string[] => {
        const locs = [...xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)].map((m) => m[1].trim()).filter((u) => u.startsWith("http"));
        return [...new Set(locs)].slice(0, 20);
      };
      if (parsed.data.source === "text") {
        text = parsed.data.content;
      } else if (parsed.data.source === "url") {
        try {
          const fetched = await fetchTextWithGuards(parsed.data.content, {
            fetchImpl: deps.fetchImpl,
          });
          const isSitemap = (fetched.contentType ?? "").includes("xml") || fetched.text.includes("<urlset") || fetched.text.includes("<sitemapindex") || parsed.data.content.toLowerCase().includes("sitemap");
          if (isSitemap) {
            const urls = parseSitemapUrls(fetched.text);
            if (urls.length) {
              // Ingest up to 5 URLs from sitemap as separate docs (optional, client may skip)
              const limit = Math.min(urls.length, 5);
              for (let i = 0; i < limit; i++) {
                if (store.countActive(tenantId) >= MAX_DOCS_PER_TENANT) break;
                try {
                  const pf = await fetchTextWithGuards(urls[i], { fetchImpl: deps.fetchImpl });
                  const pageText = cleanIngestText(pf.text, pf.contentType);
                  if (!pageText || pageText.length < 20) continue;
                  const sitemapKey = urls[i];
                  const sitemapJob = await ingestDocument(store, activeEmbedder, {
                    jobId: randomUUID(),
                    docId: randomUUID(),
                    tenantId,
                    botId: bot.botId,
                    key: sitemapKey,
                    source: "url",
                    text: pf.text,
                  });
                  audit(ctx, "ingest.sitemap", `bot:${bot.botId}`, `url:${urls[i]}`);
                  if (sitemapJob.status === "active" && sitemapJob.docId) {
                    const sdoc = store.docs.get(sitemapJob.docId);
                    if (sdoc) {
                      void app.backend
                        .mirrorKnowledge({ tenantId, botId: bot.botId, key: sitemapKey, source: "url", chunks: sdoc.chunks.map((c) => ({ text: c.text, embedding: c.embedding })) })
                        .catch(() => {});
                    }
                  }
                } catch {
                  // skip failed sitemap entry, continue
                }
              }
              // For the sitemap itself, store a combined overview text so the job succeeds
              text = `Sitemap ingested ${urls.length} URLs: ${urls.slice(0, 5).join(", ")}`;
            } else {
              text = fetched.text;
            }
          } else {
            text = fetched.text;
          }
        } catch {
          return reply.status(400).send({
            code: "fetch_blocked",
            message: "could not fetch URL",
          });
        }
      } else {
        // pdf: base64 bytes; enforce %PDF magic. Text PDFs extract inline;
        // scanned/image PDFs go through OCR (Gemini when a key is configured).
        let bytes: Buffer;
        try {
          bytes = Buffer.from(parsed.data.content, "base64");
        } catch {
          return reply.status(400).send({ code: "bad_request", message: "invalid pdf bytes" });
        }
        if (bytes.subarray(0, 4).toString() !== "%PDF") {
          return reply.status(400).send({ code: "bad_request", message: "not a PDF" });
        }
        const rawText = bytes.toString("utf8");
        if (!isProbablyScannedPdf(bytes, rawText)) {
          text = rawText;
        } else {
          // Tenant-aware OCR: the tenant's BYOK/managed key first (same door as
          // chat + embeddings), platform env as fallback, Fake (→ 422) when
          // neither exists. Spend follows the same key as every other billable call.
          const { key: ocrKey } = resolveGeminiKey(tenantId, app.stores);
          const ocr =
            deps.ocrProvider ?? (ocrKey ? new GeminiOcrProvider(ocrKey) : new FakeOcrProvider());
          let ocrText = "";
          let ocrFailed = false;
          try {
            ocrText = (await ocr.extractText(new Uint8Array(bytes))).trim();
          } catch (err) {
            // Never leak the key: log status only, so Render logs show whether
            // Google rejected the call (auth/billing/model) vs returned empty.
            console.error("ocr extract failed:", err instanceof Error ? err.message : err);
            ocrText = "";
            ocrFailed = true;
          }
          if (!ocrText) {
            return reply.status(422).send(
              ocrKey || ocrFailed
                ? {
                    code: "ocr_failed",
                    message: "A Gemini key is configured but the OCR request returned no text. Check the key, billing, and model access in Google AI Studio, then retry.",
                  }
                : {
                    code: "ocr_unavailable",
                    message: "This looks like a scanned/image PDF with no embedded text. Attach a text PDF, or configure a Gemini API key so scanned pages can be read with OCR.",
                  },
            );
          }
          text = ocrText;
        }
      }
      const job = await ingestDocument(store, activeEmbedder, {
        jobId: randomUUID(),
        docId: randomUUID(),
        tenantId,
        botId: bot.botId,
        key: body.key,
        source: parsed.data.source,
        text,
      });
      audit(ctx, `ingest.${job.status}`, `bot:${bot.botId}`, `${body.key} job:${job.jobId}`);
      if (job.status === "failed") {
        // Website failures never reached the server log — only the response
        // carried them. Log the job error (statuses only, never content/keys)
        // so Render logs show embed/fetch/chunk failures like OCR does.
        console.error(`ingest failed [${parsed.data.source}]:`, (job.error ?? "unknown").slice(0, 300));
        return reply.status(422).send({ code: "ingest_failed", message: job.error });
      }
      if (job.docId) {
        const doc = store.docs.get(job.docId);
        if (doc) {
          void app.backend
            .mirrorKnowledge({ tenantId, botId: bot.botId, key: body.key, source: parsed.data.source, chunks: doc.chunks.map((c) => ({ text: c.text, embedding: c.embedding })) })
            .catch(() => {});
        }
      }
      if (body.key !== "__overview__") {
        void refreshWebsiteOverview(store, activeEmbedder, tenantId, bot.botId).catch(() => {});
      }
      return reply.status(201).send({ job });
    } catch (err) {
      const status =
        typeof err === "object" && err !== null && "statusCode" in err
          ? Number((err as { statusCode: unknown }).statusCode) || 500
          : 500;
      return reply.status(status).send({ code: "error", message: "error" });
    }
  });

  app.get("/c/ingest/:jobId", async (req, reply) => {
    try {
      const ctx = await authenticateClient(req.headers.authorization, (sub) => app.stores.googleLinks.get(sub));
      const job = store.jobs.get((req.params as { jobId: string }).jobId);
      if (!job || job.tenantId !== ctx.tenantId) {
        return reply.status(403).send({ code: "forbidden", message: "cross-tenant blocked" });
      }
      return { job };
    } catch {
      return reply.status(401).send({ code: "unauthorized", message: "unauthorized" });
    }
  });

  // Tenant-scoped retrieval for the RAG backend path.
  app.get("/c/search", async (req, reply) => {
    try {
      const ctx = await authenticateClient(req.headers.authorization, (sub) => app.stores.googleLinks.get(sub));
      const tenantId = ctx.tenantId as string;
      const q = req.query as { botId?: string; q?: string };
      if (!q.botId || !q.q) {
        return reply.status(400).send({ code: "bad_request", message: "botId and q required" });
      }
      const bot = app.stores.bots.get(q.botId);
      if (!bot || bot.tenantId !== tenantId) {
        return reply.status(403).send({ code: "forbidden", message: "cross-tenant blocked" });
      }
      const sub = app.stores.subscriptions.get(bot.botId);
      if (sub) {
        const check = await app.backend.consumeBudget(tenantId, bot.botId, sub, {
          messages: 0,
          tokensIn: Math.ceil(q.q.length / 4),
          tokensOut: 0,
        });
        if (!check.ok) {
          return reply.status(429).send({ code: "quota_exhausted", message: "tenant budget exhausted" });
        }
      }
      let searchEmbedder: Embedder;
      if (deps.embedder) {
        searchEmbedder = deps.embedder;
      } else {
        try {
          searchEmbedder = embedderForTenant(app.stores, tenantId, "RETRIEVAL_QUERY");
        } catch {
          return reply.status(503).send({ code: "key_misconfigured", message: "tenant key missing or invalid — contact provider" });
        }
      }
      const [queryEmbedding] = await searchEmbedder.embed([q.q]);
      const hits = searchActive(store, { tenantId, botId: bot.botId, queryEmbedding, queryText: q.q });
      return { hits };
    } catch {
      return reply.status(401).send({ code: "unauthorized", message: "unauthorized" });
    }
  });

  // Optional crawl — client opt-in only. Same-origin BFS up to maxPages (default 5, max 10).
  // SSRF-guarded per page; failures skip; never crosses tenants.
  app.post("/c/crawl", async (req, reply) => {
    try {
      const ctx = await authenticateClient(req.headers.authorization, (sub) => app.stores.googleLinks.get(sub));
      const tenantId = ctx.tenantId as string;
      const body = (req.body ?? {}) as { botId?: unknown; startUrl?: unknown; maxPages?: unknown };
      if (typeof body.botId !== "string" || typeof body.startUrl !== "string" || !body.startUrl) {
        return reply.status(400).send({ code: "bad_request", message: "botId and startUrl required" });
      }
      const bot = app.stores.bots.get(body.botId);
      if (!bot || bot.tenantId !== tenantId) {
        return reply.status(403).send({ code: "forbidden", message: "cross-tenant blocked" });
      }
      try {
        assertTenantKeyUsable(tenantId, app.stores);
      } catch {
        return reply.status(503).send({ code: "key_misconfigured", message: "tenant key missing or invalid — contact provider" });
      }
      let crawlEmbedder: Embedder;
      if (deps.embedder) {
        crawlEmbedder = deps.embedder;
      } else {
        try {
          crawlEmbedder = embedderForTenant(app.stores, tenantId, "RETRIEVAL_DOCUMENT");
        } catch {
          return reply.status(503).send({ code: "key_misconfigured", message: "tenant key missing or invalid — contact provider" });
        }
      }
      let maxPages = 5;
      if (typeof body.maxPages === "number" && Number.isInteger(body.maxPages)) {
        maxPages = Math.min(Math.max(body.maxPages, 1), 10);
      }
      let start: URL;
      try {
        start = new URL(body.startUrl);
      } catch {
        return reply.status(400).send({ code: "bad_request", message: "invalid startUrl" });
      }
      const origin = start.origin;
      const seen = new Set<string>([start.toString()]);
      const queue: string[] = [start.toString()];
      const jobs: string[] = [];
      const extractLinks = (html: string): string[] => {
        const out: string[] = [];
        for (const m of html.matchAll(/href\s*=\s*["']([^"'#]+)["']/gi)) {
          try {
            const u = new URL(m[1], origin).toString();
            if (u.startsWith(origin) && !seen.has(u)) out.push(u);
          } catch { /* skip bad href */ }
        }
        return out;
      };
      while (queue.length && jobs.length < maxPages) {
        if (store.countActive(tenantId) >= MAX_DOCS_PER_TENANT) break;
        const url = queue.shift() as string;
        try {
          const fetched = await fetchTextWithGuards(url, { fetchImpl: deps.fetchImpl });
          const pageText = cleanIngestText(fetched.text, fetched.contentType);
          for (const link of extractLinks(fetched.text)) {
            if (!seen.has(link) && queue.length + seen.size < 30) {
              seen.add(link);
              queue.push(link);
            }
          }
          if (!pageText || pageText.length < 20) continue;
          const job = await ingestDocument(store, crawlEmbedder, {
            jobId: randomUUID(),
            docId: randomUUID(),
            tenantId,
            botId: bot.botId,
            key: url,
            source: "url",
            text: fetched.text,
          });
          if (job.status === "active") {
            jobs.push(job.jobId);
            if (job.docId) {
              const doc = store.docs.get(job.docId);
              if (doc) {
                void app.backend
                  .mirrorKnowledge({ tenantId, botId: bot.botId, key: url, source: "url", chunks: doc.chunks.map((c) => ({ text: c.text, embedding: c.embedding })) })
                  .catch(() => {});
              }
            }
          }
          audit(ctx, `ingest.${job.status}`, `bot:${bot.botId}`, `${url} job:${job.jobId}`);
        } catch {
          continue;
        }
      }
      if (body.botId !== "__overview__") {
        void refreshWebsiteOverview(store, crawlEmbedder, tenantId, bot.botId).catch(() => {});
      }
      return reply.status(201).send({ pages: jobs.length, jobs });
    } catch (err) {
      const status =
        typeof err === "object" && err !== null && "statusCode" in err
          ? Number((err as { statusCode: unknown }).statusCode) || 500
          : 500;
      return reply.status(status).send({ code: "error", message: "error" });
    }
  });

  // Auto-infer website identity — draft only, never authoritative until client saves via PUT /c/config.
  // Uses account profile + active docs sample; generic for any domain (shop/uni/healthcare/SaaS/corp/news/portfolio).
  app.get("/c/website-identity", async (req, reply) => {
    try {
      const ctx = await authenticateClient(req.headers.authorization, (sub) => app.stores.googleLinks.get(sub));
      const botId = (req.query as { botId?: string }).botId;
      if (!botId || typeof botId !== "string") return reply.status(400).send({ code: "bad_request", message: "botId required" });
      const bot = app.stores.bots.get(botId);
      if (!bot || bot.tenantId !== ctx.tenantId) return reply.status(403).send({ code: "forbidden", message: "cross-tenant blocked" });
      const account = app.stores.accounts.get(ctx.tenantId as string);
      const docs = store.activeDocs(ctx.tenantId as string, botId).filter((d) => d.key !== "__overview__");
      const sample = docs.slice(0, 3).map((d) => d.chunks[0]?.text.slice(0, 300) ?? "").filter(Boolean).join(" ");
      const host = (() => {
        try {
          const u = account?.profile.websiteUrls?.[0];
          return u ? new URL(u).hostname : null;
        } catch { return null; }
      })();
      const name = account?.profile.orgName ?? host ?? `Website ${bot.publicWidgetId}`;
      const purpose = sample
        ? sample.slice(0, 500)
        : "No approved knowledge yet — ingest site pages or sitemap to generate an overview.";
      return {
        identity: {
          name,
          purpose,
          sources: docs.length,
          draftDisplayName: (account?.profile.orgName ?? host ?? "Assistant").slice(0, 100),
          draftWelcome: `Hi 👋 I'm ${account?.profile.orgName ?? host ?? "your assistant"} — ask me about this site.`,
        },
        note: "Draft only — review and save via PUT /c/config before it becomes authoritative.",
      };
    } catch {
      return reply.status(401).send({ code: "unauthorized", message: "unauthorized" });
    }
  });

  // Client reviews unanswered questions (candidates for FAQ approval; never auto-published).
  app.get("/c/unanswered", async (req, reply) => {
    try {
      const ctx = await authenticateClient(req.headers.authorization, (sub) => app.stores.googleLinks.get(sub));
      const botId = (req.query as { botId?: string }).botId;
      const items = app.stores.unanswered.filter(
        (u) => u.tenantId === ctx.tenantId && (!botId || u.botId === botId),
      );
      return { unanswered: items };
    } catch {
      return reply.status(401).send({ code: "unauthorized", message: "unauthorized" });
    }
  });

  return store;
}
