# Testing Strategy (Draft)

**Status:** Proposed | **Source:** v3 §§3A, 5, 21. One command set: Vitest + Playwright + ESLint + `tsc --noEmit`.

## Pyramid

Unit (Vitest): matcher thresholds, Zod schemas, budget math, status-gate logic, prompt builder (history ends user-turn), citation check, short-word fuzzy rules, dedupe, shallow-reply gating. Integration: Fastify routes + PG (RLS on), pg-boss on session pooler, Brevo sink, fake Gemini (deterministic default) + stubbed-REST live path (`live-llm.test.ts`: synthesized reply + citations, no-key 503, generation-failure fallback — no real spend) + one recorded real-model smoke (approved only). E2E (Playwright): sign-in → request → approve → provision → ingest → chat stream → FAQ local hit (assert **no** `/v/chat` call) → miss fallback → suspend ⇒ 403 + service-unavailable incl. cached FAQs after status expiry/tombstone.

## Mandatory suites (release gates)

1. **Cross-tenant access:** API + vector search + storage + manifest paths; suspended-tenant replay; RLS bypass attempt (direct `tenant_id` spoof). Must fail closed.
2. **Null-profile:** every nullable field null — no crash, no approval block, no bad render.
3. **Revocation/expiry:** tombstone + purge + ≤15-min re-check + fail-closed offline; stale-tab window measured.
4. **Ingestion regression:** bad PDF/oversize/SSRF URL never replaces active; atomic swap verified.
5. **Budgets/abuse:** per-tenant + per-IP/session caps, kill switches (incl. durable global stop), per-bot Turnstile gate on/off paths (`challenge_required` vs skipped; 503 without secret), **idempotent-chat replay (no double budget)**, **exact-origin spoof rejection**, **SSE frame assertions**, typo-tolerant small-talk + no-jargon/no-dump replies.
6. **Staging parity gaps:** CDN/purge, WAF/Access, CORS across subdomains, SSE via proxies, pooler incl. pg-boss, cold-start, redirect URLs, SPF/DKIM/DMARC, **100-tenant load (concurrent SSE + PG conns + queue + rate-limit counters on one DB)**.
7. **Eval + security review + backup/restore rehearsal** before release. Never weaken checks to get green.
8. **Hardening + auth + keys + offboard + escalation suites (implemented):** `hardening.test.ts` (origin spoof, idempotency, SSE, CORS/headers, clock-skew leeway, `:6543` refusal, unanswered queue), `access.test.ts` (Access JWT, assertion header, test-token coexistence), `provider-google.test.ts` (staff allowlist, portal-client rejection), `auth.test.ts` (Google signup/invite/member), `apikeys.test.ts` + `keys.test.ts` (seal/open, no-leak, 503 fail-closed, owner/member/cross-tenant gates), `offboard.test.ts` (revoke-all, purge, sever-login, fresh restart, member forbidden), `escalation.test.ts` + `escalation-routes.test.ts` (signal detection, score/threshold/reset, no-budget handoff, isolation), `backend.test.ts` (pg write-through incl. keys/contact/offboard/origins/requests/flags), `pg.test.ts` (tenant context, rollback), `session.test.ts` (per-bot challenge on/off), `websiteConfig.test.ts` (provider-owned config incl. `challengeRequired`), `typo.test.ts` (site-grounded correction + shallow replies), `live-llm.test.ts` (stubbed live path), widget offline/online notices + session-error mapping; memory-cap invariants (36 tenant-months in the 100-tenant scale test).

## Data

Seeded fixtures only; no prod data in lower envs; PII-redaction tests on logs; audit-log pseudonymization test on offboarding.

## Current local verification

**30 Nov 2026 (V0 text baseline, commit `094e85d`).** Build, lint, and type checks passed using the installed workspace dependencies. The local suite passed **226 Vitest tests** (server 147, LLM 18, widget 15, shared 14, DB 31, email 1), including the P30 evidence-verification stubs, tenant-key OCR, per-bot analytics scoping, and the P4 golden eval (answers goldens from approved knowledge with valid citations). Post-baseline voice work (commits through V1.7): **251 tests** (server 158, LLM 18, widget 24, shared 18, DB 32, speech 7, email 1) — V1 transcribe route + idempotency + per-bot flags + language hint + migration runner + VoiceRepo, all stubbed/fake (zero paid calls in CI). The Playwright lifecycle passed against a loopback API running the memory backend with deterministic Gemini. The API health and readiness endpoints responded before the test.

- Retrieval uses the contextual chunking, hybrid ranking, and cross-tenant fixtures in `apps/server/src/knowledge/`.
- Evidence verification and failure handling use the stubbed REST cases in `apps/server/src/chat/live-llm.test.ts`. The 29 Nov synthetic live smoke is recorded in [P30](ROADMAP_AND_STATUS.md). Hosted evaluation and paid calls were outside this verification pass.
- Future voice acceptance adds browser, permission, cancellation, and spoken-answer checks. Agentic acceptance adds controlled evaluation for the retry and a fake-then-sandbox connector lifecycle. [Future scope](FUTURE_RAGBOT_SCOPE.md)
