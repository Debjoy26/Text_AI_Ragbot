# File Map — what every file in this repo is for

**Status:** Living doc — update it whenever you add, rename, or delete a file. Generated paths only (`dist/`, `node_modules/`) are not listed.

## Root

| File | Use |
|---|---|
| `render.yaml` | Render Blueprint: api web + worker + portal + console static (Singapore); secrets via dashboard only. |
| `scripts/secret-scan.mjs` | Local secret scan (`pnpm secret-scan`): high-confidence patterns + documented fixture allowlist; negative-control tested. |
| `.github/workflows/secret-scan.yml` | CI: local scan + pinned OSS-binary gitleaks (`.gitleaks.toml`) on every push/PR. |
| `.gitleaks.toml` | Gitleaks config: default rules + one narrow allowlist (test-file `generic-api-key` fixtures only). |
| `scripts/stamp-widget.mjs` | Stamps `dist/widget-<semver>.js` + `dist/channel.json` after the esbuild bundle (rollback = repoint channel). Appends `apps/widget/versions.json` release ledger (committed; `dist/` copy for the CDN). |
| `scripts/smoke.mjs` | Staging smoke test (`pnpm smoke`): request → approve → ingest → chat → FAQ → suspend-check → restore. |
| `package.json` | Private monorepo root. Workspace scripts: `install / build / test / migrate / start / lint / typecheck` (+ `smoke`, `secret-scan`, `backup`). Root `pretest` builds first so tests never run against a stale `dist`. Node `>=20 <27`. |
| `pnpm-workspace.yaml` | Declares workspaces (`apps/*`, `packages/*`); identical dependency tree everywhere. |
| `pnpm-lock.yaml` | Committed lockfile; CI/host install with `--frozen-lockfile`. |
| `tsconfig.base.json` | Shared `strict` TS config (ES2022, `NodeNext`, UTC-safe). All packages extend it. |
| `.nvmrc` | Pinned Node major (24, Active LTS). Local runs v26 — downgrade before staging (Open). |
| `.env.example` | Documented env template (never real secrets). Validated at startup by Zod in `apps/server/src/env.ts`. |
| `.gitattributes` | Parity: LF everywhere, CRLF for ps1/bat. |
| `.gitignore` | Ignores `node_modules/`, `dist/`, `.env*`, logs. |
| `eslint.config.mjs` | Root flat config (TS rules live per-package). |
| `AGENTS.md` | Working agreements for agents/operators (gates, stack, commands, isolation rules). |

## `docs/` — decision + contract docs (Gate 3 drafts, now implemented)

| File | Use |
|---|---|
| `README.md` | Product intro, repo layout, stack, scale assumptions, doc index, contributing. |
| `PRODUCT_REQUIREMENTS.md` | Users, lifecycle, subscription, knowledge paths, widget behavior, out-of-MVP list. |
| `SYSTEM_ARCHITECTURE.md` | Topology, components, chat data flow, isolation decision, failure modes. |
| `SECURITY_AND_PRIVACY.md` | Roles/matrix, abuse controls, DPDP/GDPR notes, subprocessors, secrets. |
| `DATA_MODEL.md` | Entities, nullability rule, ownership (design only — SQL lives in `packages/db`). |
| `API_AND_EVENT_CONTRACTS.md` | REST/SSE/job contracts mirrored by `packages/shared` Zod schemas. |
| `WIDGET_SPEC.md` | Snippet, isolation, states, manifest/matcher, expiry + tombstone, §7 implementation notes. |
| `TECHNOLOGY_AND_DEPLOYMENT_DECISION.md` | A–D comparison, verifications, INR cost breakdown + totals. |
| `DEPLOYMENT_AND_OPERATIONS.md` | Envs, hostnames, CI/CD, backups, one-page runbook, operator burden. |
| `TESTING_STRATEGY.md` | Test pyramid, mandatory suites (cross-tenant, null-profile, revocation, load), P7 suites. |
| `ROADMAP_AND_STATUS.md` | Plan/status of record: P0–P8 phases, model-retirement item, deferred list. |
| `DECISIONS_AND_OPEN_QUESTIONS.md` | Append-only log: accepted/corrected decisions, P4 review, P5 pins, P7 hardening, P8 readiness. |
| `STAGING_CHECKLIST.md` | Owner-run staging launch steps (accounts, migrate, deploy, DNS, smoke). |
| `SECURITY_CHECKLIST.md` | Per-item security audit: status, evidence, residuals. Re-run every release. |
| `FILEMAP.md` | This file. |

## `packages/shared` — single source of contracts (`@ragbot/shared`)

| File | Use |
|---|---|
| `src/index.ts` | Zod schemas + helpers: TenantId, Subscription, StatusToken, Manifest/FaqEntry, Chat, AccountProfile, ServiceRequest, Member, OriginValue, SubscriptionChange, DocumentIngest/Chunk/IngestJob, FaqAuthor/Approval, WebsiteConfig/Update (appearance incl. visibility + provider-owned `challengeRequired`), limits (20 MB, 50 docs, 1000/200 chunking), `assertHistoryEndsWithUser`, `isStatusValidForFaq`. |
| `src/index.test.ts` | Contract tests: fail-closed history/status, null-profile, reason/confirm gates, origins, limits. |
| `package.json` / `tsconfig.json` / `eslint.config.mjs` | Package build (`dist/`), strict TS, TS-ESLint. |

## `packages/db` — migrations + runner (`@ragbot/db`)

| File | Use |
|---|---|
| `migrations/001_init.sql` | Tenants, bots, audit_log + RLS isolation policies. |
| `migrations/002_onboarding.sql` | Accounts, users, service_requests, subscriptions, bot_origins, grants + RLS. |
| `migrations/003_knowledge.sql` | Documents, chunks (`vector(768)` + HNSW index), ingest_jobs (incl. `superseded`) + RLS. |
| `migrations/004_persistence.sql` | Conversations, messages, faqs, immutable manifests, usage_monthly, outbox + RLS. |
| `migrations/005_indexes.sql` | FK-side + audit-trail + pending-outbox indexes. |
| `migrations/006_bots_pk.sql` | Renames `bots.id` → `bot_id` to match repositories (names, never ordinals). |
| `migrations/007_tenant_keys.sql` | Per-tenant Gemini keys (`tenant_api_keys`: mode + AES-256-GCM ciphertext + fingerprint + RLS; revert = platform row). |
| `migrations/008_bot_contact.sql` | Per-bot handoff contact column (`bots.contact`, nullable; RLS unchanged). |
| `migrations/009_bot_config.sql` | Per-bot website config + branding gate + watermark tables (`website_configs`, `branding_allowed`, `watermark_global`, `watermark_disabled`) + RLS. |
| `migrations/010_global_appearance.sql` | Provider-wide appearance defaults, single row (`global_appearance`, id = 1; read-open RLS, service-role writes). |
| `migrations/011_global_flags.sql` | Platform safety switches that must survive rebuilds (`global_flags` key/value; today: `llm_stopped`). |
| `migrations/012_bot_challenge.sql` | Per-bot Turnstile gate (`website_configs.challenge_required`, nullable; off = no challenge). |
| `src/index.ts` | `listMigrations`, `loadMigration`, `withTenant` (fail-closed), `assertTenantRow` (cross-tenant guard). |
| `src/migrate.ts` | `migrate()` — ordered, skip-if-applied, one-transaction-per-file runner with `_migrations` ledger + rollback naming. |
| `src/cli.ts` | Real migration run (`pnpm migrate`): connects via `SESSION_POOLER_URL`/`DATABASE_URL`, never auto-runs. |
| `src/backup.ts` | `backupDb` / `verifyBackup` / `restoreDb` (scratch-only, per-table rollback, prod-target block). |
| `src/backup-cli.ts` | Real dump run (`pnpm backup [outdir]`): JSON-per-table + manifest + self-verify. |
| `src/restore-cli.ts` | Scratch-only restore (`RESTORE_TARGET_URL` + `YES` guard, refuses live target). |
| `src/pg.ts` | `withTenantTx()` — transactions with `SET LOCAL app.tenant_id` (session pooler only, never transaction mode). |
| `src/repos.ts` | PG repositories: Tenant/Bot/Subscription/Origin/Request/Knowledge/Faq/Usage/Message/Outbox (tenant-bound SQL). |
| `src/repos.test.ts` / `src/pg.test.ts` | Repo SQL-shape tests + tenant-context/rollback tests (fake client; live run staging-gated). |
| `src/*.test.ts` | Tenant guards, migration order + skip-if-applied, runner commit/rollback, backup round-trip + refusals, no-destructive-SQL guardrail (fake client). |
| `package.json` / `tsconfig.json` / `eslint.config.mjs` | As above, plus `pg` driver dep and the `migrate` + `backup` scripts. |

## `packages/llm` — provider-neutral AI boundary (`@ragbot/llm`)

| File | Use |
|---|---|
| `src/index.ts` | `LlmProvider` interface (`generate`/`embed`/`moderate`), model pins (`gemini-3.5-flash-lite`, `gemini-embedding-2 @768`), `FakeLlmProvider` (deterministic token-bucket embed; default locally/CI — no paid calls) + `GeminiLlmProvider` (plain REST: system instruction, 512-token cap, `batchEmbedContents` with task types + `outputDimensionality`; throws instead of hallucinating). `OcrProvider` + `FakeOcrProvider` (local no-op) + `GeminiOcrProvider` (REST, key-gated) for scanned PDFs. `extractKeyTopics()` + `extractQuestionTopic()`/`buildShallowReply()` (data-driven site topics from the site's own words + section-vocabulary boost). Only package allowed to import the Gemini SDK later. |
| `src/index.test.ts` | Determinism, pinned dims, model-final-history refusal, moderation pattern, topic extraction, OCR providers. |

## `packages/email` — mail boundary (`@ragbot/email`)

| File | Use |
|---|---|
| `src/index.ts` | `EmailSender` interface, `MemoryEmailSink` (default everywhere pre-staging; inspectable in tests), `UnconfiguredEmailSender` (fails loudly if real mail is missing). Brevo sender lands here at staging. |
| `src/index.test.ts` | Sink records without delivery. |

## `apps/server` — Fastify REST + SSE API + jobs host (`@ragbot/server`)

| File | Use |
|---|---|
| `src/index.ts` | `buildApp()` wiring, `/health`, `/v/session` (per-bot Turnstile gate when `challengeRequired`, else skipped), `/v/chat` (session + origin + stop-switch + subscription + moderation + budget + typo-tolerant small-talk/ack + site-grounded typo-corrected retrieval + shallow-reply-on-thin-knowledge + overview fallback + grounded answer + citations + follow-up `suggestions`), `GET /p/audit` (timestamped visitor/client/provider timeline), `GET /p/analytics` + `hydrateAudit`/`attachAuditPersister` on `start()`, provider kill/LLM switches (+`kill-many`/`restore-many`), `start()` (logs active llm/backend). |
| `src/llm.ts` | Per-request provider selection: `llmForTenant()` (fake default; live Gemini when `LLM_PROVIDER=gemini` + resolvable key, else 503) + `embedderForTenant()` with task types. |
| `src/env.ts` | Zod env validation, fail-fast (768-dim pin enforced). |
| `src/tenant.ts` | `RequestContext` (server-derived), `requireTenant`, in-memory audit sink + `setAuditPersister()` hook for durable PG mirroring. |
| `src/auth.ts` | P1/P3-STUB auth: `test-client:<tenant>:<role>` / `test-provider` parsing. Real Google-JWT + Access verification is a staging gate. |
| `src/store.ts` | In-memory stores (accounts incl. `createdAt`, requests, bots incl. `createdAt`, subscriptions, origins, flags incl. durable `llmStopped`, grants, tenant keys, websiteConfigs, brandingAllowed, watermark, globalAppearance). PG-backed swap at staging; behavior identical. |
| `src/onboarding.ts` | Client requests (manual only — no auto-request on Google sign-in) + provider approve/reject + subscription view/update + Owner-only origins routes. |
| `src/rag.ts` | Chunking, generic extraction cleaning (`cleanIngestText`), SSRF guards (`assertSafeUrl`, DNS + redirect + size), low-quality chunk filter, atomic `ingestDocument`, tenant-scoped `searchActive` (+ `MIN_SCORE`), `citationsValid`, output validation (`isValidOutput`), cosine. |
| `src/knowledge.ts` | `POST /c/ingest` (text/URL/PDF incl. scanned-PDF OCR path), sitemap handling, `POST /c/crawl` (opt-in same-origin crawl), `GET /c/website-identity` (draft auto-infer for client review), `GET /c/ingest/:jobId`, `GET /c/search` (budget-checked), `GET /c/analytics` (counts-only). |
| `src/websiteConfig.ts` | `GET/PUT /c/config` (owner-only, provider-gated per bot), `GET/POST /p/bots/:botId/config` (provider-owned per-bot config incl. `challengeRequired`), `POST/GET /p/bots/:botId/branding`, watermark endpoints, `GET/POST /p/appearance` (provider-global defaults), public `GET /m/:botId/{config,watermark}` (merged global ← per-bot). |
| `src/escalation.ts` | Sentiment/severity detection (`detectSentiment`/`classifySituation`), adaptive tone per situation, handoff message builder with contact fallback. |
| `src/context.ts` | Session-scoped conversation memory (`ConversationStore`: history/intent/unresolved/contact-dedupe) + contact extraction from approved knowledge. |
| `src/manifest.ts` | FAQ author/approve/publish, HMAC-signed manifests + status tokens, tombstone + purge recording, public manifest/status endpoints. |
| `src/session.ts` | HMAC session tokens, per-IP `RateLimiter` (10k-key cap), Turnstile verify (real siteverify or test-token behavior), exact `originMatches`, 30 s skew leeway. |
| `src/idempotency.ts` | Bounded LRU idempotency cache (1k keys / 10 min) for retry-safe chat. |
| `src/resilience.ts` | Circuit breaker (failures/cooldown/half-open) for provider calls. |
| `src/logger.ts` | JSON-line `log()` (ts/level/msg/fields). |
| `src/offboard.ts` (+ `src/offboard.test.ts`) | Account deletion: revoke all tenant bots, tombstone + purge, drop serving data, null PII (email + terms kept), sever Google/invite links, retain audit; PG mirror via UPDATEs only. |
| `src/backend.ts` | Write-through `Backend` (`STORE_BACKEND=memory\|pg`): PG-durable budgets/chat logs/outbox/status/tenant keys/account PII + login links + origins + service requests + knowledge/FAQs/manifests/configs/branding/watermark/grants/global-flags mirrors; `hydrate()` + `hydrateKnowledge()`/`hydrateManifests()`/`hydrateAudit()` cold-start rehydration incl. `createdAt` + flags (idempotent, non-fatal; pre-column rows fall back to epoch); memory read model until staging verifies PG reads. |
| `src/apikeys.ts` (+ `src/apikeys.test.ts`, `src/keys.ts`, `src/keys.test.ts`) | Per-tenant Gemini keys: AES-256-GCM seal/open + fingerprint, `resolveGeminiKey` seam for the real provider swap, fail-closed usability gate; provider managed + client BYOK routes (secret never returned); key tests incl. no-leak + 503 paths. |
| `src/grants.ts` (+ `src/grants.test.ts`) | Provider access grants (view/manage, expiring, revocable): client permit/revoke, view-as-client content gate, delegated contact/origin edits; safety powers never gated. |
| `src/backend.test.ts` | Memory no-op paths + pg write-through query assertions incl. keys, offboard PII nulling, bot contact (fake pool). |
| `src/jobs.ts` | Scheduled `runExpiry` (expire + tombstone + notices, deduped) + `startJobs` interval driver. |
| `src/jobs.test.ts` | Expiry, notice windows, no-dupe, tombstone purge recording. |
| `src/usage.ts` | `UsageLedger`: monthly per-tenant budgets, atomic check-then-consume, 50/80/100 alerts. |
| `src/safety.ts` | `preModerate`, `redactPii`, `NO_ANSWER_MESSAGE`. |
| `src/*.test.ts` (30 files) | P0 health/chat/ready gates; P1 onboarding + mass assignment + Google/client isolation; P2 rag + knowledge routes; P3 manifest + session (incl. per-bot challenge on/off) + Access JWT + provider-Google + tenant keys + offboard + escalation; P4 enforcement + golden eval + 100-tenant scale; P7 hardening; P8 jobs; P11 breaker/fetch-retry; key no-leak + 503 paths; no destructive-SQL guardrail; raw-leak extraction, structured suggestions + portfolio overviews, 7-site matrix isolation, PDF/OCR ingest, optional crawl + auto-infer, audit persistence + hydrate idempotency; typo-tolerant small-talk/shallow-reply suites (`typo`, `live-llm` stubbed-REST incl. no-key 503 + generation-failure fallback), website-config + bulk kill/restore suites. |

## `apps/widget` — embeddable snippet (`@ragbot/widget`)

| File | Use |
|---|---|
| `src/bundle.ts` | IIFE entry: reads `data-*` snippet attrs, boots UI, manifest → status → local-or-API flow, 15-min recheck. Panel stays minimized until the bubble is clicked (no auto-open); shows default welcome + FAQ starters; `visibility: false` hides the widget. Built by esbuild to `dist/widget.js` (~74.6 KB). |
| `src/ui.ts` | Shadow-DOM chat UI (7 states, aria-live, Esc, focus, reduced-motion), suggestion chips, brand color/placement, watermark footer, safe rich-text rendering (`renderRichText`: `**bold**` + `-` bullets; user text stays plain `textContent`), safe-area + small-screen bottom-sheet layout. |
| `src/api.ts` | Public manifest/status/config/watermark + session/chat HTTP client (Zod-validated, no secrets); chat returns `{reply, citations, suggestions}`. |
| `src/matcher.ts` | Deterministic FAQ matcher (0.55 threshold, 0.08 ambiguity margin). |
| `src/gate.ts` | Pure answer gate: local / fallback / unavailable (fail closed). |
| `src/index.ts` / `src/placeholder.ts` | Public re-exports / legacy placeholder shim. |
| `src/widget.test.ts` / `src/widget-ui.test.ts` | Matcher + gate verdicts; DOM tests (happy-dom): open/send, aria-live, unavailable, boot args. |

## `apps/portal` — client SPA (`@ragbot/portal`, Vite + React 19)

| File | Use |
|---|---|
| `index.html` / `vite.config.ts` | SPA shell (port 5173) / Vite + React build to static `dist/`. |
| `src/main.tsx` / `src/index.ts` | React entry / no-op module note. |
| `src/App.tsx` | Tabs: Overview, Service request, Knowledge sources (text/URL/sitemap/PDF attach incl. scanned OCR, optional crawl + identity preview), FAQs, Allowed origins, Team & access, Subscription & keys, Unanswered questions, Install snippet (incl. Step 2b dynamic-challenge Turnstile wiring), Appearance (read-only, provider-managed) + watermark view. Banners only for explicit user actions (quiet background loads; cleared on tab switch). Test-token auth locally; Google sign-in at staging. |
| `src/api.ts` | Typed fetch wrapper for the client API (config, crawl, website-identity, analytics included). |

## `apps/console` — provider SPA (`@ragbot/console`, Vite + React 19)

| File | Use |
|---|---|
| `index.html` / `vite.config.ts` | Shell (port 5174) / static build. |
| `src/main.tsx` / `src/index.ts` | React entry / no-op module note. |
| `src/App.tsx` | Tabs: Requests, Clients (search, newest first), Bots (search, checkboxes + Select all, newest first, bulk kill/restore, per-bot suspend/revoke/restore/kill, subscription + key + per-bot appearance incl. `challengeRequired` + watermark toggles), Usage alerts, Kill switches (durable global stop/resume), Watermark (own tab), Global appearance. Per-client audit timeline + analytics. Banners only for explicit user actions. Test-provider token locally; Cloudflare Access at staging. |
| `src/api.ts` | Typed fetch wrapper for the provider API (bots incl. `createdAt`, bulk kill/restore, per-bot config, branding, watermark, global appearance, audit, analytics included). |
