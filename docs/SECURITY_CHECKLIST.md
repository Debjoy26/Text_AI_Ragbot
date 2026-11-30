# Security Checklist (living doc — re-run on every release)

**Scope:** everything the owner asked for, each item with status, evidence (`file:line`-style pointers), and residual risk. Checked 27 Nov 2026 against `main` + working tree (Access JWT verify + Playwright e2e). Labels: **Pass / Partial / Open**.

## 1. API keys hidden — Pass

- No live secret in source, docs, tests, or `dist/`. Grep for key/secret/password/token patterns returns only: dev-default placeholders in `.env.example`, `test-*` tokens in tests/docs, and the word "token" in code identifiers.
- All secrets arrive via environment (`SESSION_POOLER_URL`, `DATABASE_URL`, `GEMINI_API_KEY`, `SESSION_SECRET`, `MANIFEST_SECRET`) and are validated (never logged) at startup in `apps/server/src/env.ts`.
- Local dev runs entirely on fakes/sinks: fake Gemini provider (`packages/llm`, default even with keys present unless `LLM_PROVIDER=gemini`), memory email sink, no-op CDN purge, Turnstile test keys (bot check is per-bot opt-in, off by default).
- **Residual:** `.env.example` ships dev-default secrets (`p3-dev-*`) — harmless *iff* staging/prod overrides them. Enforced: `loadEnv` **refuses to boot in production** with dev defaults or secrets < 32 chars (tested in `hardening.test.ts`).

## 2. Environment variables checked — Pass

- Single schema: `apps/server/src/env.ts` (Zod, fail-fast, 768-dim pin). `STORE_BACKEND` allowlist (`memory|pg`); unknown values rejected.
- Production guard above = "debug mode off" for secrets; `trustProxy` is single-hop (Render/Cloudflare) with a documented direct-exposure warning.

## 3. Admin routes protected — Pass in code (staging-verify pending)

- Every provider route (`/p/*`) requires the provider bearer; every wrong/missing credential is 401-tested (`onboarding.test.ts`, `hardening.test.ts`, `access.test.ts`).
- **Test tokens can never work in production:** `NODE_ENV=production` refuses `test-client:*`, `test-provider`, and test Turnstile challenges outright (`auth.ts`, `session.ts`, tested). Turnstile itself is per-bot opt-in (`challengeRequired`, default off): no challenge is issued or verified unless the provider enabled it for that bot; enabling without server-side `TURNSTILE_SECRET` fails closed (`503`).
- **Implemented 27 Nov 2026:** Google-JWT verification (clients, `auth.ts:authenticateClient`), Cloudflare Access JWT verification (console, `auth.ts:authenticateProvider` — RS256 via team certs, aud/iss/expiry/allowlist checks, accepts the `cf-access-jwt-assertion` origin header or a Bearer JWT), and **Google staff login for the console** (`PROVIDER_GOOGLE_ALLOWLIST` — staff Gmails verified via Google JWT; portal client identities rejected with 403 by design; `provider-google.test.ts` green). Missing config fails closed everywhere. **Open (staging gate):** verify against the real Access application (if used) + real Google client ID + staff allowlist values. **Open (staging gate):** verify against the real Access application + allowlist and the real Google client ID; the code is structured for it (single `auth.ts` boundary). Do not launch without it.

## 4. Authentication proper — Pass in code (staging-verify pending)

- Visitors: HMAC session tokens, bot+origin-bound, 15-min TTL, 30 s skew leeway, signature-verified per request (`session.ts`).
- Clients: Google-JWT verification implemented (`auth.ts`, tested with deterministic seam); provider: Cloudflare Access JWT verification implemented (`auth.ts`, tested offline RS256 + route-level). Real-identity verification against live Google/Access is an explicit pre-launch item in `STAGING_CHECKLIST.md`.
- No sessions in URLs, no tokens in logs, no credentials in the widget bundle.

## 5. Users access only their own data (superadmin model) — Pass (design decided)

- **Recommendation (adopted): superadmin does NOT get automatic content access.** Provider staff see read-only *metadata* by default; private documents/conversations require an explicit, scoped, time-limited, revocable, audit-logged client grant (`grants` table, migration `002`). Implemented 27 Nov 2026 (`grants.ts`, `GET /p/clients/:tenantId/content|contact|origins`): view = see content, manage = see + edit contact/origins; client grants/revokes from the portal, expiry + revocation enforced server-side, tested incl. cross-tenant denial.
- Enforcement: app predicates (server-derived `tenant_id`, fail closed) + RLS (`SET LOCAL` on the session pooler). Proven by cross-tenant tests on API, vector search, storage paths, manifest paths, and suspended-tenant replay (`TESTING_STRATEGY.md` suite 1; `rag.test.ts`, `knowledge.test.ts`, `manifest.test.ts`).
- Gaps to close at staging: PG-as-read-model swap + live-RLS verification (memory is the read model locally by explicit transitional design).

## 6. Form sanitization — Pass

- Every input is Zod-validated server-side (lengths, enums, hostnames, base64/PDF magic, redirect/SSRF chain). React escapes by default; no `dangerouslySetInnerHTML` anywhere (grep-verified; only test-only `innerHTML` in widget tests).
- Prompt-injection pre-filter + output moderation + PII redaction in logs (`safety.ts`, tested).
- **SQL injection — swept clean 26 Nov 2026:** every value in every query goes through `$n` parameters (sweep of `apps/server/src` + `packages/db/src` found zero interpolated values). The only interpolated strings are migration file contents (reviewed repo files, never input) and table names from the fixed `BACKUP_TABLES` constant. The one dynamic-identifier path — restore column lists from backup-file keys — is allowlisted to `^[a-z_][a-z0-9_]*$` and rejects `x"); DROP TABLE...` payloads (tested). RLS is a second barrier even if a predicate were ever missed.

## 7. XSS — Pass (with one staging note)

- Widget renders all dynamic text via `textContent`; `innerHTML` is used once for a static template with zero user data (`apps/widget/src/ui.ts`).
- API sends `nosniff` / `DENY` / `no-referrer` headers. No CSP `<meta>` in the SPAs by decision: a meta tag can't vary per environment and would fight staging headers — CSP lands as **Cloudflare response headers** at staging (recorded in `STAGING_CHECKLIST.md`).
- **Residual:** add React-component/Playwright XSS tests with the staging pass.

## 8. Rate limiting — Pass

- Visitor API: 60/min/IP (`retry-after`); authenticated + public reads: 120/min/IP (`onRequest` hook); per-tenant + per-IP/session budgets with 429 + alerts (`usage.ts`); ingest body cap 21 MB. All limiters bounded (10k keys) so the limiter itself can't OOM. Tested incl. `429` shape.

## 9. CORS — Pass

- `@fastify/cors` allowlist (`ALLOWED_WEB_ORIGINS`, local Vite ports default); non-browser callers unaffected; disallowed origins get no ACAO echo (tested). Never `*` with credentials.

## 10. Security headers — Pass (API); staging for CDN

- API: `x-content-type-options: nosniff`, `x-frame-options: DENY`, `referrer-policy: no-referrer` on every response (tested). Static-site headers (HSTS/CSP) ride on Cloudflare at staging.

## 11. Debug mode off before production — Pass (enforced)

- No stack traces to clients: all error bodies are fixed `{code, message}` literals (the one fetch path that echoed `err.message` now returns generic `could not fetch URL`).
- Fastify logger off; dev secrets + test auth refused under `NODE_ENV=production` (tested); `SESSION_POOLER_URL` required in pg mode; `:6543` transaction pooler refused at boot.

## 12. Dependencies updated — Pass (within pinned majors)

- `pnpm update -r` applied (lockfile diff: minor/patch bumps). **Deliberately not taken:** eslint 10, TypeScript 7, vitest 5, zod 4 — all breaking majors needing migration + re-verification; scheduled as its own change, never bundled silently.
- Lockfile committed; CI/host install with `--frozen-lockfile`.

## 13. Unused packages removed — Pass (verified, none found)

- Every runtime/dev dep is referenced: `pg` (backend/CLI/repos), `@types/pg` (Pool types), `@fastify/cors` (index), `happy-dom` (vitest environments), `esbuild` (`build:bundle`), `vite`/`react` (portal/console builds), `typescript-eslint` (flat configs), `zod` (contracts). No removal needed; re-check on every dep change.

## 14. Exposed files — Pass (with publish discipline)

- `dist/` + `node_modules/` git-ignored; static hosts publish only `apps/*/dist` (portal/console) — and for the widget, **only `dist/widget.js`**, never the directory (tsc emits test files + sourcemaps beside it; they contain no secrets — grep-verified — but must not be uploaded).
- No `.env` file exists; `.env.example` holds templates only. Server serves no static files; `.git` is never served by Render web services.

## 15. Database secured — Pass (locally verified shapes; live run done for DDL)

- Migrations 001–005 applied to Supabase Mumbai via session pooler; `006_bots_pk.sql` pending (tracked in `STAGING_CHECKLIST.md`).
- RLS on all 18 tables; `SET LOCAL` per transaction via `withTenantTx`; `:6543` refused; pool bounded (max 10, timeouts); graceful drain on shutdown.
- Playwright staging e2e written (`tests/e2e/staging.spec.ts`, verified locally against `:3000`); staging run pending.
- **Open:** live-RLS verification + restore rehearsal re-run on the new build + read-model swap (staging-gated, in `STAGING_CHECKLIST.md`).

## 16. Password hashing — N/A by design (verified)

- The product has **no passwords anywhere**: Google sign-in only (verified email), no password fields, no credential columns in any migration (grep-verified). Nothing to hash; the residual is the documented 2SV-terms requirement (MFA isn't enforceable under Google sign-in — accepted risk, flagged for legal).

## 17. Git history leak scan — Pass

- `git log`: leak-pattern scan (`BEGIN PRIVATE KEY`, `AKIA…`, `ghp_…`, `sk-live`, embedded DB URLs with credentials) over the committed tree (`pnpm secret-scan` clean) **plus** CI gitleaks (`secret-scan.yml`, pinned OSS binary + repo `.gitleaks.toml`; test-fixture false positives allowlisted by path for `generic-api-key` only): **zero matches**. `.env.example` (templates only, incl. new `ACCESS_*` names) is intentionally committed; local `.env*` files hold real secrets by design, are git-ignored, and are skipped by the local scan (CI scans the committed tree). Real secrets never entered the repo.
- Going forward: never paste secrets in chat/issues; secret scanning stays a CI + per-change duty (see `TESTING_STRATEGY.md` — add the scanner when CI is created at staging).

## 18. Full audit result

- **No mistakes found outstanding in code under our control** for the items above; every Open item is a staging/environment step, not a code defect, and each names its gate (`STAGING_CHECKLIST.md`).
- Standing rules: never weaken checks to get green; re-run this checklist on every release; append, don't rewrite.

## 19. Per-tenant API keys — Pass in code (staging-verify pending)

- Secrets are AES-256-GCM ciphertext (`KEY_ENCRYPTION_KEY` 32 B from env; fail closed when missing); plaintext exists only transiently in the setting request. Never logged, never audited, never returned by any endpoint — only mode + fingerprint (`sha256:…last4`) leave the server.
- Routes: provider set/revert per bot-tenant + client BYOK set/revert (owner-only); client `managed` rejected; portal clients can never reach `/p/*` (tested 403). Billable paths (chat, ingest) 503 on undecryptable rows instead of falling back to the platform key (no silent misattribution).
- Revert = platform row, never DELETE (guardrail-tested); migration `007` + RLS mirrors tenant isolation; dumps include ciphertext (restores need the same KEK — recorded in `STAGING_CHECKLIST.md`).
- **Open:** `KEY_ENCRYPTION_KEY` provisioning + rotation drill and live decrypt on staging.

## 20. Account deletion — Pass in code (staging-verify pending)

- Owner-only `DELETE /c/account` with `confirm:true` + reason. Executes: revoke all tenant bots (services stop), tombstone + purge manifests, drop knowledge/FAQs/origins/requests/keys from serving stores, null profile PII (email + terms kept as identifier + notice address), unlink Google/invite links (same Gmail re-signing up starts a fresh tenant), email notice + audit.
- PG mirror = revoke statuses + key revert + PII nulling (UPDATEs only — the no-DELETE guardrail holds; audit rows retained per the 12-month rule, never deleted).
- Tested: confirm gate, member forbidden, cross-tenant isolation, post-delete 403s, fresh-tenant restart (`offboard.test.ts`).

## 21. Local RAG and future feature gates, 30 Nov 2026

- **Locally verified.** Use the P29 retrieval tests and P30 live-provider stubs to verify tenant and bot scoping, supported claims and source IDs, no-answer on insufficient evidence, and replay safeguards. The local Playwright lifecycle covers suspension and restore. [Current test evidence](TESTING_STRATEGY.md#current-local-verification)
- **Open for release.** Repeat representative grounding, cross-tenant, and suspended-replay checks against the approved staging build. Reconcile hosted migrations and confirm production security gates in the [staging checklist](STAGING_CHECKLIST.md).
- **Proposed.** Voice requires media and reply-reference abuse tests, permission and privacy checks, per-feature budgets, and text fallback. Agentic actions require tenant and connector authorization, confirmed-payload binding, duplicate suppression, expiry and revocation tests, and conflict and timeout reconciliation. [Future security and acceptance criteria](FUTURE_RAGBOT_SCOPE.md)
