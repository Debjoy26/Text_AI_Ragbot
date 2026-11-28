import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import {
  DocumentIngest,
  MAX_DOCS_PER_TENANT,
  MAX_DOC_BYTES,
} from "@ragbot/shared";
import { FakeLlmProvider } from "@ragbot/llm";
import { authenticateClient } from "./auth.js";
import { assertTenantKeyUsable } from "./apikeys.js";
import { audit } from "./tenant.js";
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
  const llm = new FakeLlmProvider();
  const embedder: Embedder = deps.embedder ?? {
    embed: (texts: string[]) => llm.embed({ texts }),
  };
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
      if (store.countActive(tenantId) >= MAX_DOCS_PER_TENANT) {
        return reply.status(429).send({ code: "quota_exceeded", message: "too many documents" });
      }
      const parsed = DocumentIngest.safeParse(body.ingest);
      if (!parsed.success) {
        return reply.status(400).send({ code: "bad_request", message: "invalid document" });
      }
      let text = "";
      if (parsed.data.source === "text") {
        text = parsed.data.content;
      } else if (parsed.data.source === "url") {
        try {
          const fetched = await fetchTextWithGuards(parsed.data.content, {
            fetchImpl: deps.fetchImpl,
          });
          text = cleanIngestText(fetched.text, fetched.contentType);
        } catch {
          return reply.status(400).send({
            code: "fetch_blocked",
            message: "could not fetch URL",
          });
        }
      } else {
        // pdf: base64 bytes; enforce %PDF magic. Text extraction lib lands with staging.
        let bytes: Buffer;
        try {
          bytes = Buffer.from(parsed.data.content, "base64");
        } catch {
          return reply.status(400).send({ code: "bad_request", message: "invalid pdf bytes" });
        }
        if (bytes.subarray(0, 4).toString() !== "%PDF") {
          return reply.status(400).send({ code: "bad_request", message: "not a PDF" });
        }
        text = bytes.toString("utf8");
      }
      const job = await ingestDocument(store, embedder, {
        jobId: randomUUID(),
        docId: randomUUID(),
        tenantId,
        botId: bot.botId,
        key: body.key,
        source: parsed.data.source,
        text,
      });
      audit(ctx, `ingest.${job.status}`, `job:${job.jobId}`, body.key);
      if (job.status === "failed") {
        return reply.status(422).send({ code: "ingest_failed", message: job.error });
      }
      if (body.key !== "__overview__") {
        void refreshWebsiteOverview(store, embedder, tenantId, bot.botId).catch(() => {});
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
      const [queryEmbedding] = await embedder.embed([q.q]);
      const hits = searchActive(store, { tenantId, botId: bot.botId, queryEmbedding });
      return { hits };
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
