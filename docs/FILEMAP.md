# File Map — what every file in this repo is for

**Status:** Living doc — update it whenever you add, rename, or delete a file. Generated paths only (`dist/`, `node_modules/`) are not listed.

## Root

| File | Use |
|---|---|
| `README.md` | Main developer handover and repository navigation. |
| `render.yaml` | Render Blueprint at the repository root. |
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
| `ROADMAP_AND_STATUS.md` | Plan and status of record, including delivery phases, model lifecycle, and future scope. |
| `FUTURE_RAGBOT_SCOPE.md` | Proposed architecture and acceptance criteria for voice RAGbot, agentic retrieval, and visitor actions, with a RAG pattern comparison. |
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
| `src/repos.ts` | PG repositories: Tenant/Bot/Subscription/Origin/Request/Knowledge/Faq/Usage/Message/Outbox/Voice (tenant-bound SQL). |
| `src/repos.test.ts` / `src/pg.test.ts` | Repo SQL-shape tests + tenant-context/rollback tests (fake client; live run staging-gated). |
| `src/*.test.ts` | Tenant guards, migration order + skip-if-applied, runner commit/rollback, backup round-trip + refusals, no-destructive-SQL guardrail (fake client). |
| `package.json` / `tsconfig.json` / `eslint.config.mjs` | As above, plus `pg` driver dep and the `migrate` + `backup` scripts. |

## `packages/llm` — provider-neutral AI boundary (`@ragbot/llm`)

| File | Use |
|---|---|
| `src/index.ts` | `LlmProvider` interface (`generate`/`embed`/`moderate`), model pins (`gemini-3.5-flash-lite`, `gemini-embedding-2 @768`), `FakeLlmProvider` (deterministic token-bucket embed; default locally/CI — no paid calls) + `GeminiLlmProvider` (plain REST: system instruction, 512-token cap, `batchEmbedContents` with retrieval instructions in the input text for Gemini Embedding 2 and `outputDimensionality`; throws instead of hallucinating). `OcrProvider` + `FakeOcrProvider` (local no-op) + `GeminiOcrProvider` (REST, key-gated) for scanned PDFs. `extractKeyTopics()` + `extractQuestionTopic()`/`buildShallowReply()` (data-driven site topics from the site's own words + section-vocabulary boost). Only package allowed to import the Gemini SDK later. |
| `src/index.test.ts` | Determinism, pinned dims, model-final-history refusal, moderation pattern, topic extraction, OCR providers. |

## `packages/email` — mail boundary (`@ragbot/email`)

| File | Use |
|---|---|
| `src/index.ts` | `EmailSender` interface, `MemoryEmailSink` (default everywhere pre-staging; inspectable in tests), `UnconfiguredEmailSender` (fails loudly if real mail is missing). Brevo sender lands here at staging. |
| `src/index.test.ts` | Sink records without delivery. |

## `apps/server` — Fastify API and jobs (`@ragbot/server`)

Start at `src/index.ts` for route registration. Each group below keeps its implementation and related tests together. Older phase notes may refer to a file by its original flat path.

### Entrypoints

| File | Purpose |
|---|---|
| `src/index.ts` | API startup, health/readiness, visitor chat and session routes, and registration for the other route groups. Compiles to `dist/index.js`. |
| `src/env.ts` | Zod environment validation. |
| `src/worker.ts` | Separate worker entry point. Compiles to `dist/worker.js`. |
| `src/index.test.ts` | API startup and health checks. |

### Auth and access (`src/auth/`)

| Files | Purpose |
|---|---|
| `auth.ts`, `auth.test.ts`, `access.test.ts`, `provider-google.test.ts` | Client and provider identity, Google and Cloudflare Access token verification, and local test auth. |
| `session.ts`, `session.test.ts` | Visitor session tokens, origin checks, rate limits, and per-bot Turnstile. |
| `apikeys.ts`, `apikeys.test.ts`, `keys.ts`, `keys.test.ts` | Per-tenant Gemini key encryption, resolution, and management routes. |
| `grants.ts`, `grants.test.ts` | Client grants for provider access to tenant content and permitted edits. |

### Bots and accounts (`src/bots/`)

| Files | Purpose |
|---|---|
| `onboarding.ts`, `onboarding.test.ts` | Client requests, provider approval, subscriptions, and allowed origins. |
| `offboard.ts`, `offboard.test.ts` | Account deletion and disabling visitor access. |
| `manifest.ts`, `manifest.test.ts` | FAQ approval, signed manifests and status, tombstones, and purge requests. |
| `websiteConfig.ts`, `websiteConfig.test.ts` | Appearance, watermark, visibility, and per-bot challenge settings. |
| `store.ts` | In-memory account, bot, configuration, and unanswered-question state. |

### Chat and answers (`src/chat/`)

| Files | Purpose |
|---|---|
| `llm.ts` | Selects the LLM provider and resolves the tenant's credentials. |
| `evidence.ts`, `live-llm.test.ts` | Claim verification and integration tests for grounded Gemini responses, citations, and abstention. |
| `context.ts` | Conversation memory, follow-up resolution, and contact lookup. |
| `escalation.ts`, `escalation.test.ts`, `escalation-routes.test.ts` | Sentiment, severity, and handoff behavior. |
| `safety.ts` | Moderation, PII redaction, and the standard no-answer message. |
| `eval.test.ts`, `suggestions.test.ts`, `typo.test.ts` | Grounded-answer fixtures, follow-up suggestions, and typo handling. |

### Knowledge and retrieval (`src/knowledge/`)

| Files | Purpose |
|---|---|
| `knowledge.ts`, `knowledge.test.ts`, `pdf-crawl-identity.test.ts` | Text, URL, sitemap, crawl, and PDF/OCR ingestion, plus client search. |
| `rag.ts`, `rag.test.ts` | Safe fetching, contextual chunking, atomic document activation, vector similarity, and citation validation. |
| `retrieval.ts` | BM25 keyword ranking, exact identifiers, and rank fusion within a bot. |
| `matrix.test.ts`, `raw-leak.test.ts` | Cross-site behavior and protection against raw markup in visitor replies. |

### Voice input M2 (`src/voice/`, `packages/speech/`)

| Files | Purpose |
|---|---|
| `src/voice/voice.ts`, `voice.test.ts` | `POST /v/voice/transcribe` (session/bot/origin/budget/eligibility/idempotency gates) + provider `allowed` / client `input`+`language` settings endpoints with bot-scoped usage. |
| `packages/speech/src/index.ts` (+ test) | `Transcriber` + deterministic `FakeTranscriber` + key-injected `GeminiTranscriber` (pinned chat model, optional verbatim language hint). |
| `apps/widget/src/voice.ts` (+ test) | Browser capture: MIME probe, bounded `VoiceRecorder` (auto-stop, cancel, no background capture), base64 encode. Mic UI lives in `ui.ts`; wiring in `bundle.ts`. |

### Runtime and operations (`src/runtime/`)

| Files | Purpose |
|---|---|
| `backend.ts`, `backend.test.ts`, `audit-persist.test.ts` | PostgreSQL write-through, cold-start hydration, and durable audit records. |
| `tenant.ts`, `logger.ts` | Tenant request context, auditing, and operational logs. |
| `jobs.ts`, `jobs.test.ts` | In-process expiry and notice jobs. |
| `usage.ts`, `enforcement.test.ts` | Tenant budgets, alerts, and enforcement. |
| `idempotency.ts`, `hardening.test.ts` | Chat replay cache and request-level security regressions. |
| `resilience.ts`, `resilience.test.ts`, `scale.test.ts` | Circuit breaker behavior and the multi-tenant load smoke test. |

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

## 30 Nov 2026 handover additions

| File | Use |
| --- | --- |
| `WORKFLOW_DESIGN.md` | Architecture and workflow navigation, including the repository diagram link. |
| `output/pdf/` | Standalone voice and agentic RAG planning PDFs for handover. See the [source plan](FUTURE_RAGBOT_SCOPE.md). |
| `IMPLEMENTED_FEATURES.md` | Working-tree text RAG features, evidence, and release status. |
| `COVERAGE_MATRIX.md` | Audit practices with local test evidence and open release checks. |
