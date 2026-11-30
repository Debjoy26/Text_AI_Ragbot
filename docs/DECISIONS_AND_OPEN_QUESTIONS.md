# Decisions and Open Questions (Draft)

**Status:** Proposed (living log) | **Source:** v3 §§3, 5, 18. Format: decision · source · status · date.

## Accepted (do not reopen without concrete problem)

- Chat `gemini-3.5-flash-lite` (owner-paid key); claims re-verified except retirement/price (Unverified 26 Nov 2026) · owner + `ai.google.dev/.../models/gemini-3.5-flash-lite`, `/changelog`, `/deprecations` · Accepted 26 Nov 2026.
- Embeddings `gemini-embedding-2 @768` → `vector(768)`; provider-neutral interface · Gate 1 lookup (`.../docs/embeddings`, `/deprecations`) · Accepted 26 Nov 2026.
- Manual billing; no gateway/invoicing/card data · owner · Accepted.
- No Docker/AWS by default · owner + Gate 2 · Accepted.
- Monorepo layout + §3A parity (WSL2, pnpm, Fastify+pg-boss, Vite SPAs, SQL migrations, Zod) · owner · Accepted (versions pinned at P0).
- Google-sign-in-only clients; 2SV in terms (residual risk) · owner · Accepted.
- Brevo email (+SPF/DKIM/DMARC runbook) · Gate 2 · Accepted.
- Owner/Member roles; 1–3 allowlisted staff; ID reuse on restore; no grace (7d+1d notices); metadata-by-default + grant-gated content · owner · Accepted.
- Shadow DOM MVP · Gate 1–2 · Accepted (iframe only if proven needed).
- Audit 12 mo + pseudonymize on offboarding · Accepted.
- Stack B (Supabase Mumbai + Render Singapore + Cloudflare + Brevo) · Gate 2 · Accepted 26 Nov 2026.
- Tenant isolation = app-primary + RLS · Gate 2 · Accepted.
- Provider identity = Cloudflare Access (fall back to 2nd project only if §7 unmet) · Gate 2 rule 8 · Accepted.
- Text-PDF-only MVP (scanned rejected) · §3A rule 1 · Accepted.
- Fail-closed expiry beats offline; paid-safe tiers beat free; PITR deferred to ~100 tenants · §1 · Accepted.

## Corrected at Gate 2

- "Render Blueprints are paid" → **free on all plans** (`render.com/pricing`) · Corrected 26 Nov 2026 (scripted setup kept for portability).
- "Free tiers suffice" → **rejected** for web-sleep, DB backups/logs, Gemini training-use · §1 · Corrected.

## P4 security review (26 Nov 2026 — local implementation; staging re-run required)

Reviewed: tenant isolation (app predicates + RLS SQL, cross-tenant tests API/vector/storage/suspended paths) · auth stubs clearly marked test-only (real Google-JWT + Access verification is a staging gate) · HMAC session/status secrets default dev-only (staging requires strong secrets) · SSRF guards app-level (host egress still Open item 1) · PII redaction best-effort (real DLP review with counsel pre-launch) · no secrets committed (`.env.example` only) · no paid calls made (fake provider throughout). Residual risks: in-memory stores (PG-backed swap at staging), live-RDBMS + pgvector + Turnstile + purge untested locally, matcher/MIN_SCORE need calibration on real embeddings, generation pricing still Unverified.

## Open (Gate 4+ or counsel)

1. Fetcher egress controls (host firewall vs proxy) — Open, P2.
2. Exact generation $/1M + rate/data terms at implementation — Open, P0 (Unverified 26 Nov 2026).
3. Kysely vs Drizzle; matcher thresholds; widget KB budget — Open, P0/P3.
4. Tax/invoice counsel; terms/privacy-notice counsel (incl. 2SV, DPDP/GDPR); `.in` renewal; uptime-vendor re-check — Open, pre-launch.
5. Abuse-report contact + takedown SLA text — Open, P4 docs.
6. ~~Budget ceiling (INR) — owner sets post-Gate 2.~~ **Dropped by owner (26 Nov 2026)** — no ceiling; per-tenant budgets + kill switches + global stop + spend alerts are the cost control.

## P5 UI pins (26 Nov 2026 — verified via `pnpm -r build`)

- Widget bundle: **esbuild 0.28.2** IIFE (`dist/widget.js`, 69.9 KB minified), single-file, no runtime deps. DOM tests: **happy-dom 21.0.4** (vitest environment). Matcher 0.55 / ambiguity 0.08; status recheck 15 min per spec §12.
- Portal + console: **Vite 8.4.0 + @vitejs/plugin-react 6.3.0 + React 19.3.1** SPAs, static `dist/`, API base configurable. Local dev uses pasted test tokens; staging uses Google sign-in (portal) and Cloudflare Access (console).
- Playwright browser e2e deferred to staging (needs hosted env + browsers); server + happy-dom coverage stands in locally (75 tests).
- **Render cost correction (26 Nov 2026, owner report):** the Blueprint *YAML/IaC itself* is free, but every compute service it provisions bills (Starter $7/mo each). Staging therefore skips the Blueprint: manual Free-tier web service (sleeps; wake before use) + free static sites + in-process jobs (the API already runs the scheduler; the dedicated worker is a production-scale concern). Production always-on ≈ $14/mo (api + worker) + free statics.
- **P7 hardening (26 Nov 2026):** `@fastify/cors 11.x` pinned (allowlist, not `*`); exact-origin matching replaces substring check (documented spoof class closed); `idempotencyKey` replays without double budget; SSE as progressive enhancement over the same grounded payload; ingest body cap 21 MB; `:6543` refused at boot; memory bounds (10k rate keys / 36 tenant-months / 10k audits / 500 unanswered / 1k idempotency keys); unanswered queue stored redacted, never auto-published. Test count: 96 (P7) + jobs (P8) + hardening — see roadmap.
- **P9 backups (26 Nov 2026):** operator dumps need no managed-backup plan (`@ragbot/db backup` → JSON-per-table + signed manifest + self-verify); restores only into empty scratch DBs with `YES` + prod-target block + per-table rollback; destructive SQL banned from app code by a build-failing guardrail test; migrations skip-if-applied so re-runs are no-ops.
- **P10 rollback (26 Nov 2026):** forward-only everything. Widget = immutable files + movable channel (rollback in seconds, no visitor action). API/worker/portal/console = dashboard rollback to last green build + `x-ragbot-version` fleet check + secrets untouched. DB = backup-first rule, rollback via dump-restore (no down-migrations by design). Release rule: staging SMOKE PASS on the exact artifacts, then 24 h watch.
- **P8 local readiness (26 Nov 2026):** jobs run in-process against the memory model locally (same checks the staging worker runs against PG); `start()` wires jobs + graceful shutdown; app booted on :3000, `pnpm smoke` → **SMOKE PASS** (grounded chat, FAQ publish, suspend → 403, restore). Server stopped afterward; no prod data touched.
- **P11 coverage sweep (26 Nov 2026):** 005 FK-side/audit indexes; fetch 15 s timeout + `base·2^n` backoff; breaker (3 fails/30 s/half-open trial) on LLM calls; JSON-line logger; `/ready` (load-balancer gate); traversal-guarded migrations; mass-assignment tests; full ~70-item matrix in `docs/COVERAGE_MATRIX.md` (Done/Partial/Open/N-A with evidence). Test count: 109.
- **SQL-injection sweep (26 Nov 2026):** all values parameterized (grep-verified); restore identifiers allowlisted; `x"); DROP TABLE...` payload rejected by test. Nothing left open.
- **Staging caught a third real bug (27 Nov 2026):** approve failed on `bots_tenant_id_fkey` — no `tenants` parent row existed. Fixed: `TenantRepo.ensure` (idempotent) runs first in every provision. Lesson: FK parents must be created by the same transaction that needs them, never assumed. Vitest per-package 30 s timeout for app-booting suites (infra fix, not weaker tests).
- **Windows-native operator (27 Nov 2026):** WSL2 requirement dropped per owner direction — all local commands run in Windows-native PowerShell; hosted (Render/Supabase) stays Linux. Guardrails: LF enforced in repo via `.gitattributes`, UTC everywhere, `pnpm --frozen-lockfile`, Node 24, PowerShell variants in runbook/checklist/smoke. Supersedes the WSL2 parity note above (history preserved).
- **Provider auth + e2e for prod readiness (27 Nov 2026):** Cloudflare Access JWT verification implemented in `apps/server/src/auth.ts` (RS256 team certs, aud/iss/expiry/allowlist, `cf-access-jwt-assertion` or Bearer; missing config fails closed; 6 offline + route tests green in `access.test.ts`) — mirrors the Google-JWT seam. Playwright staging e2e written (`tests/e2e/staging.spec.ts`, `test:e2e` script, env-gated skip) and verified locally against `:3000` (1 passed). Staging runs of both remain owner-gated (real Access app, secrets, hosted DB).
- **Console staff login without custom domain (27 Nov 2026):** provider routes additionally accept Google JWTs for emails in `PROVIDER_GOOGLE_ALLOWLIST` (verified via `verifyGoogleToken`, then allowlist gate; 3 tests incl. portal-client rejection in `provider-google.test.ts`). Portal client identities can never reach `/p/*` (403). Console UI gained staff Google sign-in; `test-provider` stays for local/CI only. Access path unchanged and preferred where a domain exists.
- **Per-tenant Gemini keys, both scenarios kept (27 Nov 2026):** BYOK (client pays Google) + managed (provider-provisioned, client pays provider) + platform default (shared key). Storage = `tenant_api_keys` (007, RLS): AES-256-GCM ciphertext under `KEY_ENCRYPTION_KEY`, fingerprint-only reads, revert = platform row (no DELETE per guardrail); billable paths 503 instead of silent fallback (no spend misattribution). Provider sets managed at approval/rotation via console; client sets BYOK via portal (owner-only). `resolveGeminiKey` seam stands ready for the real SDK swap. Staging needs: `KEY_ENCRYPTION_KEY` provisioning + `007` migrate.
- **No per-client Postgres (27 Nov 2026, owner items 1–4 review):** one Supabase project (Stack B, Gate 2) stays. What reads as a "dedicated database" per client is the dedicated tenant scope — isolated rows (tenant_id + RLS, cross-tenant tested) plus auto-provisioned bot + subscription + widget ID on approval. Real per-client databases would multiply hosting cost and break pooling/worker/backups; only on explicit owner override with that bill accepted.
- **Account deletion (27 Nov 2026):** owner-confirmed `DELETE /c/account` revokes every bot (services stop), tombstones + purges, drops serving data, nulls profile PII (email + terms kept), severs Google/invite links (re-login starts fresh), retains audit rows (12-mo rule). PG mirror via UPDATEs only. Console gained a Clients tab (`GET /p/clients`); portal Install tab is now a 4-step guide (copy, paste, verify, remove).
- **Severity handoff (27 Nov 2026):** server studies session conversation — explicit request hands off immediately; frustration + repeated no-answers accumulate a per-session score, >= 2 hands off; a grounded answer resets. Handoff names the client-configured per-bot contact, spends no budget, and lands in unanswered with reason escalation. Contact is client-published, owner-set, provider-visible; never a secret.
- **Provider see-all/change-on-permit (27 Nov 2026, owner request):** console Clients tab shows every client (metadata always; content only with an active client grant). Client permits via portal Team tab (`POST /c/grants`, view|manage, expiring, revocable). Provider `GET .../content` needs view|manage; delegated contact/origin edits need manage; safety powers (approve/suspend/revoke/kill/LLM stop) never need grants. Tested incl. cross-tenant isolation (`grants.test.ts`).
- **Per-bot Turnstile gate, default off (29 Nov 2026, owner request):** no visitor should need a challenge until a bot earns it, and no per-client Cloudflare work should be required up front. `/v/session` enforces Turnstile only when the bot's merged `challengeRequired` is true (`012_bot_challenge.sql`, provider-set via `POST /p/bots/:botId/config`); otherwise the challenge is skipped entirely (origin binding + rate limits + budgets still apply). Missing server secret with the check on fails closed `503`. Hostnames can be appended to the shared widget later via Cloudflare's widgets API instead of dashboard clicks.
- **Live Gemini behind an explicit switch (29 Nov 2026, owner request):** `llmForTenant()` uses the fake provider unless `LLM_PROVIDER=gemini` *and* a per-tenant key resolves; without a key it 503s instead of silently answering fake. Switching a bot to live requires re-ingesting its knowledge (fake and real embeddings live in different vector spaces; stale chunks fail to no-answer, never to wrong answers). Boot logs the active path; generation/embed failures degrade to bullets/no-answer with a server log line.
- **Backup tolerates pending migrations (29 Nov 2026):** `backupDb` records not-yet-applied tables as 0 rows with a warning instead of failing the whole backup, so backup-first stays safe on a live DB that hasn't migrated yet. Real errors still fail fast. `pnpm test` auto-builds first (`pretest`) so the server never tests against a stale `dist`.
- **Branding + watermark are provider-owned (29 Nov 2026, owner request):** portal Appearance tab is read-only (effective config + watermark as visitors see it); all edits happen in the console per-bot editor (`GET/POST /p/bots/:botId/config`, incl. `challengeRequired`). No client `PUT` path remains. Tabs renamed by content in both SPAs; console Bots/Clients sort newest-first (stored `createdAt`, hydrated from PG).
- **Visitor replies stay human, never leak internals (29 Nov 2026):** typo-tolerant small-talk with exact-only short-word matching (`the`≠`thx`; stretched `heiii` still greets), acknowledgement intent (`nice`/`good` → one-liner, never a dump), site-grounded query correction, shallow-topic replies instead of nav-strip dumps, near-duplicate collapse, `auto-generated…` provenance stripped, no "approved knowledge" phrasing to visitors.
- **Widget CORS without per-domain ops (27 Nov 2026):** public widget paths (`/v/session`, `/v/chat`, `/m/*`) reflect any http(s) origin via a delegator; portal/console APIs keep the env allowlist. Safe because this API uses no cookies or ambient auth and every widget call is re-validated (bot-registered origins + HMAC session + budgets). Client onboarding needs no Render CORS edit; bot origins are still managed per bot in the portal. Tested both directions in `hardening.test.ts`.

## 30 Nov 2026 progress checkpoint

- **Working-tree text upgrade.** Use contextual chunks, tenant- and bot-scoped hybrid ranking, and evidence checks on live Gemini drafts. Keep staged evaluation, cost, and deployment status separate from local verification. [P29 and P30](ROADMAP_AND_STATUS.md)
- **Developer handover.** Group server code and tests by responsibility while preserving the established Render package build and start paths. [File map](FILEMAP.md)
- **Future sequence.** Plan voice first, including the distinct Voice Conversation mode. Follow with bounded agentic retrieval, then client-enabled, visitor-confirmed support tickets. Provider choices, privacy and cost review, and implementation gates remain open. [Future scope](FUTURE_RAGBOT_SCOPE.md)
- **Commit authorization.** The owner asked to keep this work local until explicitly authorizing a commit.
