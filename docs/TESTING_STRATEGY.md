# Testing Strategy (Draft)

**Status:** Proposed | **Source:** v3 §§3A, 5, 21. One command set: Vitest + Playwright + ESLint + `tsc --noEmit`.

## Pyramid

Unit (Vitest): matcher thresholds, Zod schemas, budget math, status-gate logic, prompt builder (history ends user-turn), citation check. Integration: Fastify routes + PG (RLS on), pg-boss on session pooler, Brevo sink, fake Gemini (deterministic default) + one recorded real-model smoke (approved only). E2E (Playwright): sign-in → request → approve → provision → ingest → chat stream → FAQ local hit (assert **no** `/v/chat` call) → miss fallback → suspend ⇒ 403 + service-unavailable incl. cached FAQs after status expiry/tombstone.

## Mandatory suites (release gates)

1. **Cross-tenant access:** API + vector search + storage + manifest paths; suspended-tenant replay; RLS bypass attempt (direct `tenant_id` spoof). Must fail closed.
2. **Null-profile:** every nullable field null — no crash, no approval block, no bad render.
3. **Revocation/expiry:** tombstone + purge + ≤15-min re-check + fail-closed offline; stale-tab window measured.
4. **Ingestion regression:** bad PDF/oversize/SSRF URL never replaces active; atomic swap verified.
5. **Budgets/abuse:** per-tenant + per-IP/session caps, kill switches, Turnstile test keys, **idempotent-chat replay (no double budget)**, **exact-origin spoof rejection**, **SSE frame assertions**.
6. **Staging parity gaps:** CDN/purge, WAF/Access, CORS across subdomains, SSE via proxies, pooler incl. pg-boss, cold-start, redirect URLs, SPF/DKIM/DMARC, **100-tenant load (concurrent SSE + PG conns + queue + rate-limit counters on one DB)**.
7. **Eval + security review + backup/restore rehearsal** before release. Never weaken checks to get green.
8. **Hardening + auth + keys + offboard + escalation suites (implemented):** `hardening.test.ts` (origin spoof, idempotency, SSE, CORS/headers, clock-skew leeway, `:6543` refusal, unanswered queue), `access.test.ts` (Access JWT, assertion header, test-token coexistence), `provider-google.test.ts` (staff allowlist, portal-client rejection), `auth.test.ts` (Google signup/invite/member), `apikeys.test.ts` + `keys.test.ts` (seal/open, no-leak, 503 fail-closed, owner/member/cross-tenant gates), `offboard.test.ts` (revoke-all, purge, sever-login, fresh restart, member forbidden), `escalation.test.ts` + `escalation-routes.test.ts` (signal detection, score/threshold/reset, no-budget handoff, isolation), `backend.test.ts` (pg write-through incl. keys/contact/offboard), `pg.test.ts` (tenant context, rollback), widget offline/online notices; memory-cap invariants (36 tenant-months in the 100-tenant scale test).

## Data

Seeded fixtures only; no prod data in lower envs; PII-redaction tests on logs; audit-log pseudonymization test on offboarding.
