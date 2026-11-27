# AGENTS.md — working agreements for this repo

> Scope: all agents/human operators in `Text_AI_Ragbot`. Source: master prompt v3 + Gates 1–3 (26 Nov 2026). This file is instructions only — no secrets, no customer data.

## 1. What we're building

Multi-tenant embeddable AI widget (script snippet, not extension/CMS-bound). Stack B accepted: Supabase Mumbai (PG+pgvector+storage) + Render Singapore (API+worker+portal+console) + Cloudflare (DNS/CDN/WAF/Turnstile/Access) + Brevo + Gemini (`gemini-3.5-flash-lite` chat, `gemini-embedding-2 @768` → `vector(768)`).

## 2. Gates (do not skip)

- Gate 1 ✓ — embedding pin. Gate 2 ✓ — stack B + INR costs. Gate 3 = `docs/` 12 drafts (awaiting approval). Gate 4+ = implementation in P0→P4 phases only after docs approval.
- Never write app code or migrations before Gate 4 approval. Never do prod deploys, paid Gemini calls beyond approved minimum, destructive or hosted-migration actions without explicit owner approval. Never ask for API keys in chat — env + secret stores only.

## 3. How to work

- Small testable phases with acceptance criteria. Foundations first: identity → tenant isolation → audit → data model → contracts, then features.
- One stack everywhere (TS strict, pnpm `--frozen-lockfile`, Fastify+SSE, pg-boss on **session `:5432` only**, Zod at startup, UTC). Windows-native operator (PowerShell; WSL2 not required). No Docker/AWS/K8s without justification.
- Mocks behind interfaces only (fake deterministic Gemini default locally/CI; email sink; FS adapter; no-op purge; Turnstile test keys). Real providers in staging/prod only.
- Same commands: `install / build / test / migrate / start`. Lint + `tsc --noEmit` + Vitest + Playwright (where touched) + secret scan per change.
- Verify from official docs with URL+date; mark everything else `Unverified + date`. Never present estimates as quotes. Costs in INR (1 USD ≈ ₹90 est., GST extra) + USD.
- Tenant isolation = app predicates (server `tenant_id`, fail closed) + RLS (`SET LOCAL`, session pooler). Every change needs cross-tenant tests (API + vector + storage + suspended replay).
- Cached FAQs are public-only; every cached answer needs fresh ≤15-min status; fail closed past expiry; tombstone + purge on suspend/expire/revoke.
- Never weaken checks to get green. Report: implemented / tested / not-tested / still-open.

## 4. Files

- Contracts live in `packages/shared` (Zod) — don't duplicate by hand. Migrations: plain SQL in `packages/db`, one runner, applied identically everywhere, never dashboard DDL.
- Docs: `docs/` (16 files, incl. `FILEMAP.md` + `STAGING_CHECKLIST.md` + `SECURITY_CHECKLIST.md` + `COVERAGE_MATRIX.md`). Status/plan of record: `docs/ROADMAP_AND_STATUS.md`. Decision log: `docs/DECISIONS_AND_OPEN_QUESTIONS.md` (append, don't rewrite history).
- Commit style: conventional commits; PR = tests + checklist §21.

## 5. Priority order (§1)

security > privacy/legal > auth/enforcement > cost > UX > speed. Fail-closed expiry beats offline convenience. Paid-safe tiers beat free (sleep/no-backup/training-use free tiers rejected).
