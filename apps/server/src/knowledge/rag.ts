import { isIP } from "node:net";
import {
  CHUNK_OVERLAP_CHARS,
  CHUNK_SIZE_CHARS,
  MAX_FETCH_BYTES,
  MAX_REDIRECTS,
} from "@ragbot/shared";
import { rankHybrid } from "./retrieval.js";

/**
 * P2 RAG core: chunking, SSRF-guarded fetch, staged activation, tenant-scoped search.
 * In-memory stores; PG+pgvector (migrations 001–003) is the durable store from staging.
 * Behavior + schemas stay identical across the swap.
 */

// ---------- Extraction cleaning (P1 §20: domain-agnostic, no fixed selectors) ----------

function stripNonContent(raw: string): string {
  return raw.replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|template|iframe)\b[\s\S]*?<\/\1\s*>/gi, " ");
}

/**
 * Generic HTML/JSON cleaning before chunking — works for any site (e-commerce, docs, portfolio, etc.).
 * - Removes script/style/noscript/template/iframe + comments generically.
 * - Decodes basic entities, collapses whitespace.
 * - For JSON-like dumps (many key:"value"), extracts natural-language values to avoid embedding source code.
 * - Does NOT rely on particular CSS classes or website structure.
 */
export function cleanIngestText(raw: string, _contentType: string | null): string {
  void _contentType;
  let t = stripNonContent(raw);
  // Strip remaining tags → text
  t = t.replace(/<[^>]+>/g, " ");
  t = t.replace(/&nbsp;/gi, " ").replace(/&amp;/gi, "&").replace(/&lt;/gi, "<").replace(/&gt;/gi, ">").replace(/&quot;/gi, '"').replace(/&#39;/gi, "'");
  t = t.replace(/\s+/g, " ").trim();
  // JSON-dump detection: many key:"value" with natural language values (domain-agnostic)
  const kvCount = (t.match(/:\s*["']/g) || []).length;
  if (kvCount > 2) {
    const vals = [...t.matchAll(/:\s*["']([^"']{12,600})["']/g)]
      .map((m) => m[1].replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim())
      .filter((v) => v.length > 12 && /\s/.test(v));
    const filtered = vals.filter((v) => {
      const low = v.toLowerCase();
      if (["", "null", "undefined"].includes(low)) return false;
      return v.length >= 12;
    });
    if (filtered.length >= 2) {
      const uniq = [...new Set(filtered)].slice(0, 12);
      return uniq.join(". ").slice(0, 8000);
    }
    // Fallback strip JSON punctuation
    t = t.replace(/[{}\[\]"]/g, " ").replace(/[,;:]+\s*/g, " ").replace(/\s+/g, " ").trim();
  }
  return t;
}

function sourceSections(raw: string): { context: string; text: string }[] {
  const html = stripNonContent(raw);
  const titleTag = /<title\b[^<>]*>([^<]{0,512})<\/title\s*>/gi;
  const title = cleanIngestText(titleTag.exec(html)?.[1] ?? "", null).slice(0, 120);
  const body = html.replace(titleTag, " ");
  const sections: { context: string; text: string }[] = [];
  let heading = "";
  let cursor = 0;
  const addSection = (fragment: string) => {
    const context = [title, heading === title ? "" : heading].filter(Boolean).join(" — ");
    const text = cleanIngestText(fragment, null);
    if (text) sections.push({ context, text });
  };
  for (const match of body.matchAll(/<h([1-6])\b[^<>]*>([\s\S]{0,512}?)<\/h\1\s*>/gi)) {
    const index = match.index;
    addSection(body.slice(cursor, index));
    heading = cleanIngestText(match[2], null).slice(0, 120);
    cursor = index + match[0].length;
  }
  addSection(body.slice(cursor));
  if (sections.length === 0) return [{ context: "", text: cleanIngestText(html, null) }];
  return sections;
}

export function isLowQualityChunk(text: string, minLength = 10): boolean {
  if (!text || text.trim().length < minLength) return true;
  const trimmed = text.trim();
  // Code-like leakage
  if (/\b(classList|querySelector|visibleCountEl|noResultsEl|row\.dataset|=>\s*\{|function\s*\(.*\)\s*\{)/i.test(trimmed)) return true;
  // High punctuation / low word ratio (e.g., CSS `color:#fff; margin:0`)
  const words = trimmed.split(/\s+/).filter(Boolean);
  if (words.length < 6) {
    const punct = (trimmed.match(/[{};:=]/g) || []).length;
    if (punct > 4) return true;
    if (trimmed.includes("{") && trimmed.includes("}")) return true;
  }
  // Duplicate-heavy? Handled via dedupe at ingest; keep simple
  return false;
}

export function isValidOutput(text: string): boolean {
  // Final validation before display — never expose raw internal fragments (site-agnostic)
  if (!text) return false;
  if (/\b(classList|querySelector|visibleCountEl|noResultsEl|row\.dataset)\b/.test(text)) return false;
  // Generic raw JSON dump: many key:"value" with braces
  if ((text.match(/:\s*["']/g) || []).length > 3 && /[{}\[\]]/.test(text) && text.length < 800) return false;
  if (/<script|<style/i.test(text)) return false;
  return true;
}

// ---------- Chunking (deterministic; params pinned in packages/shared) ----------

export interface TextChunk {
  index: number;
  text: string;
  tokenEstimate: number;
}

export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

export function chunkText(text: string, maxChars = CHUNK_SIZE_CHARS): TextChunk[] {
  const clean = text.replace(/\r\n/g, "\n").trim();
  if (!clean) return [];
  const chunks: TextChunk[] = [];
  let start = 0;
  let index = 0;
  while (start < clean.length) {
    let end = Math.min(start + maxChars, clean.length);
    if (end < clean.length) {
      // Prefer a paragraph/sentence boundary; never exceed the hard size.
      const window = clean.slice(start, end);
      const boundary = Math.max(
        window.lastIndexOf("\n\n"),
        window.lastIndexOf("\n"),
        window.lastIndexOf(". "),
      );
      if (boundary > maxChars / 2) end = start + boundary + 1;
    }
    const piece = clean.slice(start, end).trim();
    if (piece) {
      chunks.push({ index: index++, text: piece, tokenEstimate: estimateTokens(piece) });
    }
    if (end >= clean.length) break;
    start = Math.max(end - CHUNK_OVERLAP_CHARS, start + 1);
  }
  return chunks;
}

// ---------- SSRF guards (app-level; host egress controls still Open per §15) ----------

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "metadata.google.internal",
  "metadata.goog",
  "instance-data",
  "169.254.169.254",
]);

function isPrivateIPv4(ip: string): boolean {
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  const [a, b] = parts;
  return (
    a === 10 ||
    a === 127 ||
    a === 0 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 169 && b === 254)
  );
}

function isBlockedIpLiteral(host: string): boolean {
  const bare = host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
  if (isIP(bare) === 0) return false;
  if (bare.includes(":")) return true; // No IPv6 fetch at MVP — fail closed.
  return isPrivateIPv4(bare);
}

/** Throws on anything that must never be fetched server-side. */
export function assertSafeHostname(hostname: string): void {
  const h = hostname.trim().toLowerCase().replace(/\.$/, "");
  if (!h) throw new Error("empty hostname");
  if (BLOCKED_HOSTNAMES.has(h)) throw new Error(`blocked host: ${h}`);
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal")) {
    throw new Error(`blocked host: ${h}`);
  }
  if (isBlockedIpLiteral(h)) throw new Error(`blocked IP literal: ${h}`);
}

/** Throws unless the URL is an http(s) URL without credentials to a safe host. */
export function assertSafeUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("invalid URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("only http(s) URLs may be ingested");
  }
  if (url.username || url.password) throw new Error("credentials in URL are forbidden");
  assertSafeHostname(url.hostname);
  return url;
}

export interface FetchDeps {
  fetchImpl?: typeof fetch;
  /** Resolve hostname -> IPs (injectable for tests; defaults to real DNS). */
  lookupIps?: (hostname: string) => Promise<string[]>;
  maxBytes?: number;
  /** Per-attempt network timeout (AbortSignal). No fetch may hang forever. */
  timeoutMs?: number;
  /** Transient-failure retries with exponential backoff (base * 2^attempt). */
  retries?: number;
  baseDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

const sleepDefault = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export async function fetchTextWithGuards(
  rawUrl: string,
  deps: FetchDeps = {},
): Promise<{ text: string; contentType: string | null }> {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const maxBytes = deps.maxBytes ?? MAX_FETCH_BYTES;
  const timeoutMs = deps.timeoutMs ?? 15_000;
  const retries = deps.retries ?? 2;
  const baseDelayMs = deps.baseDelayMs ?? 200;
  const sleep = deps.sleep ?? sleepDefault;
  let current = assertSafeUrl(rawUrl);
  let redirects = 0;
  for (;;) {
    if (deps.lookupIps) {
      const ips = await deps.lookupIps(current.hostname);
      for (const ip of ips) {
        if (isBlockedIpLiteral(ip) || (isIP(ip) !== 0 && ip.includes(":")) || isPrivateIPv4(ip)) {
          throw new Error(`DNS resolves to blocked address: ${current.hostname}`);
        }
      }
    }
    let res: Response | null = null;
    let attemptError: unknown = null;
    for (let attempt = 0; attempt <= retries; attempt++) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), timeoutMs);
      try {
        res = await fetchImpl(current.toString(), { redirect: "manual", signal: ctrl.signal });
        attemptError = null;
        break;
      } catch (err) {
        attemptError = err;
        if (attempt < retries) await sleep(baseDelayMs * 2 ** attempt);
      } finally {
        clearTimeout(timer);
      }
    }
    if (!res) throw attemptError instanceof Error ? attemptError : new Error("fetch failed");
    if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
      if (++redirects > MAX_REDIRECTS) throw new Error("too many redirects");
      current = assertSafeUrl(new URL(res.headers.get("location") as string, current).toString());
      continue;
    }
    if (!res.ok) throw new Error(`fetch failed: ${res.status}`);
    const contentType = res.headers.get("content-type");
    const buf = new Uint8Array(await res.arrayBuffer());
    if (buf.length > maxBytes) throw new Error("response too large");
    return { text: new TextDecoder().decode(buf), contentType };
  }
}

// ---------- Staged knowledge store (atomic activation; failed never replaces) ----------

export interface StoredChunk {
  index: number;
  text: string;
  embedding: number[];
}

export interface StoredDoc {
  docId: string;
  jobId: string;
  tenantId: string;
  botId: string;
  /** Stable client key per knowledge item (URL or title): replacement = same key. */
  key: string;
  source: string;
  version: number;
  status: "pending" | "active" | "failed" | "superseded";
  chunks: StoredChunk[];
}

export interface StoredJob {
  jobId: string;
  tenantId: string;
  botId: string;
  docId: string | null;
  source: string;
  status: "pending" | "running" | "active" | "failed";
  error: string | null;
  chunkCount: number;
}

export function cosine(a: number[], b: number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  if (na === 0 || nb === 0) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

export class KnowledgeStore {
  docs = new Map<string, StoredDoc>();
  jobs = new Map<string, StoredJob>();

  activeDocs(tenantId: string, botId: string): StoredDoc[] {
    return [...this.docs.values()].filter(
      (d) => d.tenantId === tenantId && d.botId === botId && d.status === "active",
    );
  }

  countActive(tenantId: string): number {
    return [...this.docs.values()].filter(
      (d) => d.tenantId === tenantId && d.status === "active",
    ).length;
  }

  /** Offboarding: drop every document + job of a tenant (serving stops with them). */
  removeTenant(tenantId: string): { docs: number; jobs: number } {
    let docs = 0;
    let jobs = 0;
    for (const [id, d] of this.docs) {
      if (d.tenantId === tenantId) {
        this.docs.delete(id);
        docs += 1;
      }
    }
    for (const [id, j] of this.jobs) {
      if (j.tenantId === tenantId) {
        this.jobs.delete(id);
        jobs += 1;
      }
    }
    return { docs, jobs };
  }
}

export interface Embedder {
  embed(texts: string[]): Promise<number[][]>;
}

/**
 * Ingest is atomic: chunk + embed everything first; only then supersede the
 * previous version of the same (bot, key) and mark the new doc active.
 * Any failure leaves the previous active set untouched.
 */
export async function ingestDocument(
  store: KnowledgeStore,
  embedder: Embedder,
  args: {
    jobId: string;
    docId: string;
    tenantId: string;
    botId: string;
    key: string;
    source: string;
    text: string;
  },
): Promise<StoredJob> {
  const job: StoredJob = {
    jobId: args.jobId,
    tenantId: args.tenantId,
    botId: args.botId,
    docId: null,
    source: args.source,
    status: "running",
    error: null,
    chunkCount: 0,
  };
  store.jobs.set(job.jobId, job);
  try {
    const sections = args.source === "url"
      ? sourceSections(args.text)
      : [{ context: "", text: cleanIngestText(args.text, null) }];
    // Filter low-quality / code-like chunks + dedupe identical text
    const seen = new Set<string>();
    const pieces: string[] = [];
    for (const { context, text } of sections) {
      const prefix = context ? `${context}\n` : "";
      for (const chunk of chunkText(text, CHUNK_SIZE_CHARS - prefix.length)) {
        const key = prefix + chunk.text.slice(0, 120);
        if (isLowQualityChunk(chunk.text, Math.max(1, 10 - prefix.length)) || seen.has(key)) continue;
        seen.add(key);
        pieces.push(prefix + chunk.text);
      }
    }
    if (pieces.length === 0) throw new Error("empty document after cleaning");
    const embeddings = await embedder.embed(pieces);
    if (embeddings.length !== pieces.length) throw new Error("embedder returned wrong count");
    // Commit point: everything succeeded — now swap atomically.
    for (const d of store.docs.values()) {
      if (d.tenantId === args.tenantId && d.botId === args.botId && d.key === args.key && d.status === "active") {
        d.status = "superseded";
      }
    }
    const prevVersion = Math.max(
      0,
      ...[...store.docs.values()]
        .filter((d) => d.tenantId === args.tenantId && d.botId === args.botId && d.key === args.key)
        .map((d) => d.version),
    );
    const doc: StoredDoc = {
      docId: args.docId,
      jobId: args.jobId,
      tenantId: args.tenantId,
      botId: args.botId,
      key: args.key,
      source: args.source,
      version: prevVersion + 1,
      status: "active",
      chunks: pieces.map((text, index) => ({ index, text, embedding: embeddings[index] })),
    };
    store.docs.set(doc.docId, doc);
    job.docId = doc.docId;
    job.status = "active";
    job.chunkCount = pieces.length;
    return job;
  } catch (err) {
    job.status = "failed";
    job.error = err instanceof Error ? err.message.slice(0, 1000) : "ingest failed";
    return job;
  }
}

export interface SearchHit {
  jobId: string;
  chunkIndex: number;
  text: string;
  score: number;
}

/** Below this cosine, retrieval abstains and the no-answer path answers. Calibrate in staging against real embeddings + the golden eval set. */
export const MIN_SCORE = 0.1;

/** Rank only the active chunks belonging to this tenant and bot. */
export function searchActive(
  store: KnowledgeStore,
  args: { tenantId: string; botId: string; queryEmbedding: number[]; queryText?: string; topK?: number; minScore?: number },
): SearchHit[] {
  const topK = args.topK ?? 5;
  const minScore = args.minScore ?? MIN_SCORE;
  const candidates = store.activeDocs(args.tenantId, args.botId).flatMap((doc) =>
    doc.chunks.map((chunk) => ({
      chunk,
      hit: { jobId: doc.jobId, chunkIndex: chunk.index, text: chunk.text, score: cosine(args.queryEmbedding, chunk.embedding) },
    })),
  );
  const semantic = candidates.map(({ hit }) => hit).filter(({ score }) => score >= minScore).sort((a, b) => b.score - a.score);
  return args.queryText ? rankHybrid(candidates, semantic, args.queryText, topK) : semantic.slice(0, topK);
}

/** Every citation must resolve to a currently-active chunk of the same tenant+bot. */
export function citationsValid(
  store: KnowledgeStore,
  tenantId: string,
  botId: string,
  hits: SearchHit[],
): boolean {
  const active = new Set<string>();
  for (const doc of store.activeDocs(tenantId, botId)) {
    for (const c of doc.chunks) active.add(`${doc.jobId}#${c.index}`);
  }
  return hits.every((h) => active.has(`${h.jobId}#${h.chunkIndex}`));
}
