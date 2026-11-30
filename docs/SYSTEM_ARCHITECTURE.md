# System Architecture (Draft)

**Status:** Proposed | **Source:** v3 §§3/3A/18, Gate 2 stack B (26 Nov 2026).

## 1. Topology

```
Visitor site ──► Cloudflare (DNS/CDN/WAF/Turnstile)
   ├─ GET /v1/widget.js (immutable versioned bundle, long cache) + channel /v1/widget.js → version
   ├─ GET /m/:botId/manifest.<ver>.json (public FAQs only, long cache) + /m/:botId/status (short cache ~60s, authoritative tombstone)
   └─ POST/SSE api.<domain> (visitor sessions, chat) — short-lived token, Origin-checked, rate-limited
Client portal (static, portal.<domain>) ─► api.<domain> ─► Supabase PG+pgvector (Mumbai, session pooler) ─► Gemini (server-side only)
Provider console (static, console.<domain>) ─► Cloudflare Access ─► api.<domain> ─► provider-only tables
Worker (Render, same image 2nd process): pg-boss on session :5432 + cron — expiry/suspend/tombstone/purge/notices/ingest/re-index
Email: Brevo. Secrets: Render + Supabase. Logs: host + uptime ping.
```

Envs: local (Windows-native PowerShell + native PG or hosted dev project) · staging (free/minimal tiers, separate DB/bucket/auth/keys) · production (Linux hosted). Separate subdomains for CDN assets, visitor API, portal, console. No real customer data outside production.

## 2. Components

| Comp | Tech (Accepted) | Runs on | Notes |
|---|---|---|---|
| `apps/widget` | Vanilla TS (or Preact), IIFE, esbuild/Vite lib | Cloudflare-fronted static | No secrets; Shadow DOM; deterministic FAQ matcher; status gate |
| `apps/server` | Fastify REST + SSE, Zod, Kysely/Drizzle (pick one P0) | Render web (always-on $7→$25) + worker process | Only caller of Gemini SDK (via `packages/llm`); RLS `SET LOCAL` per request |
| `apps/portal` / `apps/console` | Vite+React+TS SPAs, static | Render static ×2 (or Pages, $0) | No service-role keys in browser; console behind Access |
| `packages/shared` | Types + Zod + manifest format | — | Single contract source |
| `packages/db` | Plain SQL migrations, one runner | Supabase PG + pgvector `vector(768)` HNSW | Applied same way all envs; no dashboard DDL |
| `packages/llm` | `generate` / `embed` / `moderate` interface: `FakeLlmProvider` default (zero paid calls) + `GeminiLlmProvider` (plain REST, system instruction, 512-token cap, batched 768-dimensional embeddings with query and document instructions in the input text), selected per request by `llmForTenant()` (fake unless `LLM_PROVIDER=gemini` + resolvable key; 503 otherwise). Boot logs the active path. | server only |
| Jobs | pg-boss (Postgres, no Redis) on **session `:5432`** | Render worker | Transaction `:6543`/dedicated pooler forbidden for boss (LISTEN/NOTIFY loss) |
| Email | Brevo SMTP/API | — | 300/day free; SPF/DKIM/DMARC per runbook |
| Challenge | Turnstile (invisible), per-bot opt-in (default off) | Cloudflare | Test keys locally; enforced only when the bot's `challengeRequired` is on; subprocessor disclosed |

## 3. Data flow (chat)

1. Widget loads manifest + status → matcher.
2. Hit → local approved answer (no token/LLM). Miss/low-confidence/conversational → per-bot Turnstile check if enabled → short-lived session token (bot+origin-bound) → SSE POST with Origin/Referer checks → budget/rate checks → tenant- and bot-scoped hybrid retrieval over active chunks (vector similarity and BM25 merged by reciprocal rank fusion) → Gemini `generate` with grounded prompt (history ends with user turn — server enforces; live only when `LLM_PROVIDER=gemini`, else deterministic fake) → citation check → stream → log (PII-minimized) → unanswered queue.

## 4. Security boundaries (see SECURITY_AND_PRIVACY)

Browser ⋮ API (three authorization realms: visitor session / client Google JWT / provider Access + allowlist) ⋮ PG RLS + app predicates ⋮ Gemini/Brevo (server-side keys). Provider read-metadata ≠ content access (grant-gated). Full matrix in SECURITY_AND_PRIVACY.

## 5. Tenant isolation decision (Accepted, Gate 2)

**Both, app-primary:** every query carries server-derived `tenant_id` via typed helper (fails closed) **plus** RLS on tenant tables (`documents, chunks, conversations, faqs, manifests, subscriptions`) with `SET LOCAL app.tenant_id` on the session pooler. Vector search filters tenant first. Proven by cross-tenant tests (API + vector + storage + suspended replay). Rationale: survives one-layer bug; zero extra vendor cost; compatible with pooling once session mode is mandated.

## 6. Key decisions / trade-offs

- Two vendors (Supabase + Render) over one-dashboard: justified by Mumbai PG + managed backups/Auth vs single-vendor blast radius (§1 security wins).
- No Docker/AWS/K8s at MVP (Accepted). Revisit AWS at >1k tenants / VPC needs; Docker only if OCR/tooling forces it.
- Blueprints (`render.yaml`) free (verified 26 Nov 2026) — keep scripted setup in repo for portability regardless.
- IPv4 add-on $4/mo kept (small, de-risks direct tooling); primary path = shared session pooler IPv4 (free).
- PITR $100/mo deferred to ~100 tenants; daily 7d backups + restore rehearsal pre-launch accepted residual (flagged).

## 7. Failure modes

Stale tab ≤15 min (status re-check + tombstone + purge) · SSE proxy breaks → reconnect + safe error · Gemini outage → no-answer/handoff, never stale unapproved content · DB failover → Render retries + degraded service-unavailable, never cross-tenant leak.

## 8. Edge cases handled (P7 hardening, 26 Nov 2026)

- **Proxies:** `trustProxy: true` for the single managed-proxy hop (Render/Cloudflare set `X-Forwarded-For`); per-IP rate limits key on the real client IP. Direct-exposed deploys must sit behind the CDN.
- **CORS:** allowlist (`ALLOWED_WEB_ORIGINS`, local Vite ports default); non-browser callers unaffected. Security headers on API responses (`nosniff`, `DENY`, `no-referrer`).
- **Chat transport:** JSON by default, SSE (`text/event-stream`: `event: token` frames + `event: done` with citations) when the client asks. Same grounded citations either way.
- **Retries:** `idempotencyKey` replays the stored response without double-consuming budgets.
- **Uploads:** ingest body limit = 20 MB + 1 MB headroom (Fastify's 1 MB default would reject legal documents).
- **Pools:** refuse `:6543` transaction pooler at boot; session pooler with bounded pool + timeouts; graceful shutdown drains pool + server.
- **Memory bounds:** rate-limiter keys (10k), usage months (36), audit events (10k), unanswered queue (500), idempotency cache (1k/10 min) — PG is authoritative in staging.
- **Unanswered queue:** no-answer chats are stored (PII-redacted) for client review; never auto-published; tenant-scoped reads.

## 30 Nov 2026 local architecture update

The local RAG path preserves headings and page titles for new HTML ingests. The answer path uses the original question for BM25 and exact identifier ranking, and the context-resolved question for semantic ranking. Both searches use active chunks for the authorized tenant and bot. The server merges the results before building the grounding prompt.

For a successful live Gemini draft, a second budgeted request identifies supported statements and quotes. The server validates the response shape, statement and passage IDs, quoted passage text, and active sources before JSON or SSE. Failures to verify yield the standard no-answer response. The draft-generation fallback can still return source-text bullets. Replays check the session scope and current citations. [API contract](API_AND_EVENT_CONTRACTS.md)

API startup stays in `apps/server/src/index.ts`; the worker still has its own entrypoint. Backend code is grouped under auth, bots, chat, knowledge, and runtime. The voice proposal adds speech input and output around the same chat path. Agentic retrieval proposes a bounded follow-up query, and visitor actions use a separate server-authorized connector. [File map](FILEMAP.md) · [Future scope](FUTURE_RAGBOT_SCOPE.md)
