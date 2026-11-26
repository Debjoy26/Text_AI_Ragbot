# Roadmap and Status (Draft)

**Status:** Proposed | **Source:** v3 §§20–21. Labels: Proposed / Accepted / Implemented / Verified / Released / Open. (A roadmap entry ≠ proof of implementation.)

## Phases (small, testable, acceptance-criteria each)

- **P0 Foundations (first):** identity (Google + Access), tenant isolation (app + RLS), audit, data model, contracts. Gate: cross-tenant tests green. Status: Implemented + Verified 26 Nov 2026 (monorepo scaffold; `packages/shared` Zod contracts; migration `001_init.sql` + RLS; fake LLM provider; Fastify skeleton with tenant context + audit; lint + `tsc --noEmit` + 13 Vitest tests green; no paid calls).
- **P1 Onboarding:** sign-in → request → approve/reject + Brevo notices → provision → origins → manual subscription + null-profile tests. Status: Implemented + Verified 26 Nov 2026 (Zod onboarding contracts; migration `002_onboarding.sql` + RLS; `@ragbot/email` memory sink; auth-stub + request/approve/reject/subscription/origin routes; 24 tests green; stores in-memory pending PG-backed staging).
- **P2 Knowledge:** ingest (text/URL/bytes + chunk/embed/index) + atomic activation + regression + vector tests. Status: Implemented + Verified 26 Nov 2026 (pinned chunking 1000/200 + limits; migration `003_knowledge.sql` documents/chunks `vector(768)` HNSW + RLS; SSRF guards — scheme/host/IP/DNS/redirect/size; staged ingest with atomic supersede, failures never replace; tenant+bot-scoped search + citation check; 49 tests green).
- **P3 Widget:** snippet + Shadow DOM + origin/abuse + FAQ cache + tombstone/status + fallback tests. Status: Implemented + Verified 26 Nov 2026 (deterministic matcher 0.55/0.08 + fail-closed gate; signed versioned manifests, disclosure-gated FAQ approval, 15-min status TTL; tombstone + purge on suspend/revoke; HMAC session tokens, origin binding, 60/min rate limits, Turnstile stub; chat gated on session + active subscription; 62 tests green).
- **P4 Enforcement & release:** budgets/kill switches, moderation, eval, security review, restore rehearsal, 100-tenant load check, runbook. Status: Implemented + Verified 26 Nov 2026 (per-tenant monthly budgets request-time authoritative + 50/80/100 alerts; per-bot kill/restore; global LLM stop; grounded chat with citations + no-answer; moderation + PII redaction; migration runner with per-file transactions; golden eval; 100-tenant scale smoke — 100 isolated tenants, per-tenant budgets, <60 s; 71 tests green).
- **P5 Product UI:** widget IIFE bundle + portal SPA + console SPA (follow-up scope after P0–P4 backend). Status: Implemented + Verified 26 Nov 2026 (Shadow-DOM chat UI with all 7 states + aria-live + Esc + reduced-motion; esbuild IIFE `dist/widget.js` 69.9 KB minified; matcher 0.55/0.08 + 15-min status recheck in bundle; portal: request/knowledge/FAQ/origins/subscription; console: approve/reject/suspend/revoke/restore/kill/LLM stop + public status; happy-dom UI tests; 75 tests green).
- **P6 Persistence hardening:** migration `004_persistence.sql` + real `migrate` CLI + tenant-scoped pool helper + full PG repository layer (`Bot/Subscription/Origin/Request/Knowledge/Faq/Usage/Message/Outbox` + atomic usage upsert) + write-through `Backend` (STORE_BACKEND=memory|pg): budgets, chat logs, emails, and status changes dual-write to PG; memory stays the read model until staging live-verifies it. Status: Implemented + Verified 26 Nov 2026 (89 tests green; live-DB run + restore rehearsal remain staging-gated).
- **P7 Architecture edge cases + security (Verified 26 Nov 2026):** trustProxy + exact-origin matching (substring spoof removed) + CORS allowlist + security headers + ingest body cap + idempotent chat + SSE frames + session skew leeway + `:6543` refusal + bounded pools/caches + graceful shutdown + unanswered queue + widget offline notices. 96 tests green.
- **P8 Local readiness (Verified 26 Nov 2026):** in-process scheduled jobs (expiry → suspend + tombstone + notice; 7d/1d reminders, deduped; wired into `start()`), `pnpm smoke` end-to-end (request → approve → ingest → grounded chat → FAQ → suspend → restore), app booted locally on :3000 with **SMOKE PASS**. Remaining: staging execution per `STAGING_CHECKLIST.md` (owner-gated).

## Model-retirement migration item (Accepted — roadmap, not done)

- Chat: `gemini-3.5-flash-lite` has **no published shutdown 26 Nov 2026** (owner "Jul 2027+" Unverified). Watch `.../docs/deprecations` + changelog; abstraction in `packages/llm` lets us swap with prompt/contract tests.
- Embeddings: `emb-2` current; `001` dies 14 May 2028. Any model change ⇒ **full re-embed + HNSW rebuild + regression** (cost ≈ initial index). Test re-index job in P2.
- Generation price Unverified at Gate 2 — pin before P4 load test.

## Deferred (not MVP)

CMS wrapper, preview mode, password auth, grace period, PITR (→100 tenants), error tracker, OCR, auto domain verification, self-service signup.
