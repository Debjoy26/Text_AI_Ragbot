# RAGbot — README (Draft)

**Status:** Proposed | **Source:** Master prompt v3 §§2–4, Gate 2 decision 26 Nov 2026

## What this is

RAGbot is a multi-tenant AI chatbot delivered as an **embeddable website widget**: a client pastes a script snippet and the bot appears. Not a browser extension, not tied to any CMS.

- Answers from the client's approved knowledge (PDFs — text-only at MVP, website URLs, direct text/feeds).
- Serves that client's website **visitors** (anonymous).
- Three user groups with distinct authorization boundaries: **visitors, clients, provider staff**.

## Terminology (normative)

Provider (you, superadmin, 1–3 staff) · Operator (infra hat — currently also you) · Client (paying business) · Client Owner (account holder — only meaning of "owner") · Client Member · Visitor. Widget = embeddable script; "plugin" is client-facing language only.

## Repo layout (Accepted)

```
apps/widget    # vanilla TS (or Preact), single IIFE via esbuild/Vite lib mode
apps/server    # Fastify REST + SSE, sessions/chat/ingestion/expiry jobs/manifest publish; jobs = 2nd process of same image where host allows
apps/portal    # client SPA (Vite+React+TS, static)
apps/console   # provider SPA, separate deployable + subdomain + identity
packages/shared# types, Zod schemas, manifest format
packages/db    # plain SQL migrations + typed queries (Kysely or Drizzle — pick one at P0)
packages/llm   # provider-neutral generate/embed/moderate; only place importing Google Gen AI SDK
docs/          # product specs, runbooks, roadmap, and future scope
```

TypeScript `strict` everywhere, pnpm workspaces + frozen lockfile, `.nvmrc` + `engines` pinned, UTC everywhere, `.gitattributes` for line endings.

## Stack (Accepted, Gate 2 — stack B)

**Supabase (Mumbai `ap-south-1`)** PG + pgvector + storage (+ optionally Auth) · **Render (Singapore)** API + worker + portal + console + cron · **Cloudflare** DNS/CDN/WAF/manifest delivery + Turnstile + Access · **Brevo** transactional email · **Gemini** chat `gemini-3.5-flash-lite` + embeddings `gemini-embedding-2 @768`.

- Embedding pin: `gemini-embedding-2`, `output_dimensionality=768` → `vector(768)`. Spaces incompatible with `001` — switching = full re-index. Source: `ai.google.dev/gemini-api/docs/embeddings`, `/deprecations` (checked 26 Nov 2026). Status: Accepted.
- Chat model: `gemini-3.5-flash-lite`, GA 21 Jul 2026, no shutdown published; capabilities (structured output, function calling, context caching, thinking minimal default) verified on model page; **retirement date + generation price Unverified 26 Nov 2026** — roadmap migration item. Source: `ai.google.dev/gemini-api/docs/models/gemini-3.5-flash-lite`, `/changelog`, `/deprecations`.
- Costs: launch-safe ~$45/mo ≈ ₹4,050; 10 tenants ~$50–75/mo; 100 tenants ~$200–280/mo pre-generation-tokens (1 USD = ₹90 estimate, GST extra). Full breakdown: [TECHNOLOGY_AND_DEPLOYMENT_DECISION.md](TECHNOLOGY_AND_DEPLOYMENT_DECISION.md).

## Local / staging / production parity

One stack everywhere. Local mocks behind interfaces only (deterministic fake Gemini default — no paid calls locally/CI, even with keys present unless `LLM_PROVIDER=gemini`; local email sink; local FS adapter; no-op CDN purge; Turnstile test keys, per-bot gate off by default). Real providers in staging/production only, paid calls only with approval (live Gemini additionally requires `LLM_PROVIDER=gemini` + a re-ingest, since fake and real embeddings live in different vector spaces). Same commands: `install / build / test / migrate / start`. Windows-native operator (PowerShell; WSL2 not required, hosted runs Linux). No Docker in deployment; local Docker only if a chosen tool requires it (none at MVP — text-PDF-only, no OCR).

Known parity gaps tested in staging: CDN cache/purge, WAF + Access, cross-domain Origin/CORS, SSE through proxies, platform connection limits, **DB pooling incl. pg-boss**, cold-start, **Google redirect URLs per env**, **email SPF/DKIM/DMARC**, **100-tenant SSE/PG/queue load check**.

## Scale assumptions (Accepted — label as assumptions everywhere)

10 tenants launch, 100 in 12 mo · 2,000 visitors + 5,000 msgs/tenant/mo · ≤50 docs/tenant ≤20 MB · 1–5 users/client · staff 1–3 · primary India (+ possible EU visitors) · 1 operator, Windows, limited server experience · currency INR, ceiling set after Gate 2.

## Docs map

- [PRODUCT_REQUIREMENTS.md](PRODUCT_REQUIREMENTS.md) — flows, lifecycle
- [SYSTEM_ARCHITECTURE.md](SYSTEM_ARCHITECTURE.md) — components, boundaries, §8 edge cases
- [SECURITY_AND_PRIVACY.md](SECURITY_AND_PRIVACY.md) — threat model, PII, subprocessors, §6 hardening
- [DATA_MODEL.md](DATA_MODEL.md) — entities, nullability, ownership (SQL in `packages/db`)
- [API_AND_EVENT_CONTRACTS.md](API_AND_EVENT_CONTRACTS.md) — REST/SSE/job contracts (SSE frames, idempotency, CORS, body caps)
- [WIDGET_SPEC.md](WIDGET_SPEC.md) — snippet, isolation, manifest, expiry/tombstone, §7 implementation
- [TECHNOLOGY_AND_DEPLOYMENT_DECISION.md](TECHNOLOGY_AND_DEPLOYMENT_DECISION.md) — A–D comparison + INR breakdown
- [DEPLOYMENT_AND_OPERATIONS.md](DEPLOYMENT_AND_OPERATIONS.md) — envs, CI/CD, runbook, §4b runtime guards
- [TESTING_STRATEGY.md](TESTING_STRATEGY.md) — pyramids, cross-tenant, eval, P7 suites
- [ROADMAP_AND_STATUS.md](ROADMAP_AND_STATUS.md) — delivery status, model lifecycle, and upcoming phases
- [FUTURE_RAGBOT_SCOPE.md](FUTURE_RAGBOT_SCOPE.md) — voice RAGbot first, then agentic retrieval and visitor actions, with a comparison of RAG patterns
- [DECISIONS_AND_OPEN_QUESTIONS.md](DECISIONS_AND_OPEN_QUESTIONS.md) — log (P4 review, P5 pins, P7 hardening)
- [SECURITY_CHECKLIST.md](SECURITY_CHECKLIST.md) — per-item audit (status + evidence + residuals)
- [COVERAGE_MATRIX.md](COVERAGE_MATRIX.md) — all ~70 practices: Done/Partial/Open/N-A with evidence
- [STAGING_CHECKLIST.md](STAGING_CHECKLIST.md) — owner-run staging launch steps
- [FILEMAP.md](FILEMAP.md) — every file's purpose (living doc)

## Contributing

- Never paste API keys/secrets/customer data into chat, issues, or docs.
- Env via `.env.example` + secret stores; `Zod` validates at startup, fail fast.
- Conventional commits; PRs need lint + `tsc --noEmit` + Vitest + Playwright (where touched) + secret scan.
- No prod deploys, paid Gemini calls beyond approved minimum, destructive or hosted-migration actions without explicit owner approval.

## Gates

Gate 1 ✓ (embedding pin) · Gate 2 ✓ (stack B) · **Gate 3 = this doc set (draft, awaiting approval)** · Gate 4+ implementation in small phases per [ROADMAP_AND_STATUS.md](ROADMAP_AND_STATUS.md).

## 30 Nov 2026 docs update

For the last recorded Render build and current working-tree release status, see the dated progress entry. The feature notes document local hybrid retrieval, contextual chunks, and Gemini claim verification. [Roadmap and Status](ROADMAP_AND_STATUS.md#current-progress) · [Implemented Features](IMPLEMENTED_FEATURES.md)

The proposed plans are also available as standalone PDFs for handover. [Voice RAGbot](../output/pdf/voice-ragbot-plan.pdf) · [Agentic RAG and visitor actions](../output/pdf/agentic-rag-and-visitor-actions-plan.pdf)
