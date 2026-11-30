# Coverage Matrix — every practice in the audit, status + evidence

**Legend:** Done (implemented + tested) · Partial (implemented with a staging tail, or by-design subset) · Open (staging/launch-gated) · N/A (deliberately not applicable, with reason). Evidence paths are relative to repo root. Re-checked 29 Nov 2026; 214 tests green (server 136, llm 17, widget 15, db 31, shared 14, email 1).

## Identity, auth, sessions

| Item | Status | Evidence / next |
|---|---|---|
| Authorizations (roles, Owner-only gates, provider gates) | Done | `auth.ts`, `onboarding.ts` owner checks, `hardening.test.ts` (403s), cross-tenant suite |
| Authentication (Google JWT, Cloudflare Access) | Partial | Test-token auth works locally; **real verification is a staging gate** (`STAGING_CHECKLIST.md`); prod refuses test tokens (`auth.ts`, tested) |
| Session management | Done | HMAC bot+origin tokens, 15-min TTL, 30 s skew leeway, verified per request (`session.ts`, tested) |
| Token expiry + refresh | Done | Short-lived sessions, no refresh tokens by design — re-issue per visit; rotation = new secret + rolling deploy |
| RBAC | Done | owner / member / provider realms + field-ownership matrix (`SECURITY_AND_PRIVACY.md`) |
| RLS (row-level security) | Partial | Policies on all 18 tables (`migrations/*`); `SET LOCAL` per txn (`pg.ts`); live verification staging-gated |
| SSO | Partial | Google sign-in (clients) + Cloudflare Access (provider) at staging; local stubs marked as such |
| Magic links | N/A | Rejected by design — Google sign-in only (§3 decided) |
| Password reset flows | N/A | No passwords exist anywhere (grep-verified); nothing to reset |
| Mass assignment | Done | Explicit field picking + Zod; `onboarding.test.ts` proves extra `status/tenantId/role` fields are ignored |
| IDOR | Done | Same mechanism as tenant isolation: server-derived IDs, cross-tenant suite blocks direct-object swaps |
| Brute-force protection | Partial | 60/120-per-min IP limits + per-tenant budgets + per-bot Turnstile gate (default off; provider enables per attacked bot, fails closed both ways); no login lockout needed (no passwords) |
| Secret rotation | Partial | Runbook procedure exists; dual-run automation deferred to staging ops |
| Hashing / salting | N/A + Done | No passwords to hash; session/status tokens use HMAC-SHA256 (verified signatures, timing-safe compare) |
| Encryption at rest / in transit | Open | Supabase TLS + at-rest encryption and Cloudflare TLS terminate at staging; verify fingerprints in `STAGING_CHECKLIST.md` before launch |

## Input, validation, injection

| Item | Status | Evidence / next |
|---|---|---|
| Input validation | Done | Zod at every boundary (`packages/shared`); invalid bodies → 400 (tested) |
| Server-side data validation | Done | All trust decisions re-validated server-side; client input never trusted |
| SSRF | Done | Scheme/host/IP/DNS/redirect/size guards (`rag.ts`), 13 vectors blocked (tested); host-egress control still Open (§5.8) |
| Path traversal | Done | `migrate()` rejects `..`/`/` filenames (tested); no user-controlled file paths elsewhere |
| Command injection | N/A | No shell execution with input anywhere (grep-verified); only static pnpm scripts |
| Open redirects | Done | URL fetcher follows only validated http(s) hops (max 3, re-checked per hop); no login redirects exist; OAuth `state` required at staging |
| File-upload security | Partial | PDF magic check, 20 MB cap, 21 MB body limit, SSRF-safe URL fetch; AV scanning + real PDF text extraction at staging |
| XSS | Done | `textContent` rendering, React escaping, no `dangerouslySetInnerHTML`, security headers; CSP via Cloudflare at staging |
| Clickjacking | Done | `X-Frame-Options: DENY` on API; widget iframe guidance in `WIDGET_SPEC.md`; portal/console framing via Cloudflare headers at staging |
| CORS | Done | Portal/console APIs keep the strict allowlist; public widget paths (/v/session, /v/chat, /m/*) reflect any http(s) origin (no cookies or ambient auth anywhere; real gates are bot-registered origins + HMAC session + budgets). Tested: strict on APIs, reflected on widget paths. |
| CSRF | N/A | Token-in-body/header auth, no cookies — nothing to forge; documented |
| Webhooks | N/A | No inbound webhooks by design (outbox pattern instead) |

## Resilience

| Item | Status | Evidence / next |
|---|---|---|
| Rate limiting | Done | 60/min visitor IP, 120/min API IP, per-tenant budgets, `retry-after`; bounded key sets (tested) |
| Timeouts | Done | Fetch 15 s abort, pool 10 s/30 s, ingest body cap; no unbounded waits in code |
| Exponential backoff | Done | Fetch retries `base * 2^attempt` (tested incl. delay schedule) |
| Idempotency | Done | Chat keys replay stored responses without double budget (tested) |
| Circuit breaker | Done | `Breaker` (3 fails / 30 s cooldown / half-open trial) wraps LLM calls; outage degrades to safe no-answer + audit (tested) |
| Load balancing / reverse proxies / API gateway / CDN | Open | Single Fastify API by design (no gateway needed); Render + Cloudflare provide LB/proxy/CDN at staging; `trustProxy` + health/ready endpoints already speak their protocol |
| Msg queues / background jobs / cron jobs | Partial | In-process scheduler runs expiry/notices now; pg-boss + Render cron at staging (worker entry ready) |
| Caching / cache invalidation | Done | Immutable manifests (long cache) + 60 s status + tombstone + purge recording; Cloudflare purge at staging |
| Database read replicas | Open | Team-tier feature; revisit past ~100 tenants |
| Stateless services | Partial | API is stateless except in-memory read models; horizontal scale unlocks with the PG read-model swap (tracked) |
| Horizontal / vertical scaling | Doc'd | Vertical first (instance sizes in Gate 2); horizontal after stateless swap; 100-tenant scale smoke green locally |
| Load testing | Partial | 100-tenant scale smoke (2 s for 100 grounded chats); real load test staging-gated |
| Disaster recovery | Partial | Dumps + verified restore tool + runbook done; rehearsal on a scratch project is staging-gated |

## Operations

| Item | Status | Evidence / next |
|---|---|---|
| Health checks | Done | `/health` (cheap) + `/ready` (DB path in pg mode) + `x-ragbot-version` fleet header (tested); boot logs the active LLM path (`fake` vs `gemini-live`) + backend |
| Graceful shutdown | Done | SIGTERM/SIGINT drain pool + server + jobs (tested paths; staging rehearses) |
| Structured logging | Done | JSON-line `log()` (ts/level/msg/fields) used by worker + jobs (tested) |
| Timestamp logs | Done | UTC ISO-8601 everywhere (`monthKey`, audit, logs) |
| Monitoring / alerting | Open | Uptime checks + spend alerts are `STAGING_CHECKLIST.md` steps 5–7; budget alerts fire in-app today |
| Error tracking | Open | Host logs first per simplicity rules; add Sentry only if logs prove insufficient |
| Time zones | Done | UTC everywhere; Windows-native + Linux-hosted parity rules (`AGENTS.md`) |
| Character encoding | Done | UTF-8 end to end; `\r\n` normalization; `TextDecoder` on fetch; unicode covered in chunking tests |
| Concurrency / async-await | Done | Single-threaded atomic sections + PG row-atomic upserts; no floating promises (`void` + catch); breaker serializes provider pressure |
| Database migrations | Done | Ordered, transactional, skip-if-applied, traversal-guarded runner + real CLI (tested; migrations through `012_bot_challenge.sql`, live runs recorded in `STAGING_CHECKLIST.md`) |
| Database indexing | Done | HNSW + tenant/document + FK-side + audit + pending-outbox indexes (`003`, `005`) |
| Database normalization | Done | Normalized schema; JSONB only for limits/faqs/citations (documented in `DATA_MODEL.md`) |
| Debug mode off | Done | Generic errors, logger off, prod guards refuse dev secrets + test auth (tested) |

## Process & delivery

| Item | Status | Evidence / next |
|---|---|---|
| Automated testing | Done | 214 tests; `lint/build/typecheck/test` one command (root `pnpm test` auto-builds first via `pretest`, so the server never tests a stale `dist`); CI workflow (`.github/workflows/ci.yml`) runs secret-scan + lint + typecheck + build + test + advisory audit on every push/PR, e2e vs staging on main, production gate with required reviewers |
| Unit vs integration vs e2e | Done | Unit + Fastify-integration green; Playwright e2e written and PASS vs staging (1 passed, 8.1s) |
| Load testing | Partial | See Resilience |
| Debugging | Done | Vitest + structured logs + 30 s per-package timeout for app-booting suites |
| Code review | Process | Conventional commits; PR = tests + checklist §21 (`AGENTS.md`); no unreviewed prod path exists (no prod yet) |
| Semantic versioning | Done | `0.1.0` pinned everywhere; stamp script refuses non-semver; widget immutables per version |
| API versioning | Done | Additive-only contracts + `x-ragbot-version`; breaking changes ride new routes, never silent edits |
| Penetration test | Open | Pre-launch activity; recorded in `TESTING_STRATEGY.md` suite 7 |
| Memory leaks | Partial | All caches/intervals bounded; no listener leaks (single handlers); heap profiling staging-gated |
| Data privacy | Done | Minimization, PII redaction, grant-gated provider access, pseudonymized retention |
| Accessibility | Partial | Widget: 7 states, aria-live, focus, Esc, reduced-motion (happy-dom tested); portals need axe pass at staging |
| Mobile responsiveness | Partial | Widget fluid (`min(360px, 100vw-40px)`); portals are desktop-first forms — responsive pass tracked for staging |
| Secret scanning | Done | `pnpm secret-scan` (skips git-ignored local `.env*`) + CI pinned-OSS-binary gitleaks with repo `.gitleaks.toml` (test-fixture `generic-api-key` noise allowlisted by path only); history clean; negative-control tested |

## 30 Nov 2026 coverage update

| Practice | Status | Evidence and remaining checks |
| --- | --- | --- |
| Contextual and hybrid retrieval | Verified locally | `apps/server/src/knowledge/rag.test.ts` and `matrix.test.ts` cover retrieval or site isolation. Representative staging questions and latency remain open. |
| Gemini claim verification | Verified locally with stubs and a prior limited live smoke | `apps/server/src/chat/live-llm.test.ts` covers supported claims, usable citations, failure behavior, and replay. Broader live evaluation remains open. |
| Handover and release entrypoints | Verified locally | Source and tests are grouped by responsibility. Build, typecheck, lint, Vitest, and the Playwright lifecycle passed. |
| Voice and agentic controls | Proposed | Audio permissions and privacy, read-only retrieval limits, and confirmed external actions are acceptance gates in the [future plan](FUTURE_RAGBOT_SCOPE.md). |

The new local result is 223 Vitest tests plus one local Playwright lifecycle check. Earlier totals above are historical. [Test evidence](TESTING_STRATEGY.md#current-local-verification)
