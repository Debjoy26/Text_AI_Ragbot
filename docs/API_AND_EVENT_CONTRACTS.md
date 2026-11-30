# API and Event Contracts (Draft)

**Status:** Proposed | **Source:** v3 §§7, 9, 11–13, 17. Base: `packages/shared` Zod schemas (single source).

## Conventions

JSON REST + SSE (`text/event-stream`); UTC ISO-8601; errors `{code, message}` — never leak internals; idempotency key on chat POSTs (replay returns the stored response, no double budget); auth: visitor session token in body (short-lived, HMAC, bot+origin-bound) · client test/JWT bearer (Google JWT verified server-side at staging) · provider test/Access bearer + allowlist. CORS allowlist for browser callers; security headers on all API responses.

## Visitor API (public, exact-origin-checked)

- `POST /v/session` → `{sessionToken}` (binds bot+origin; 60/min/IP with `retry-after`; bot must have ≥1 registered origin). Turnstile bot-check is **per-bot opt-in** (`challengeRequired` on the bot config, default off): skipped unless enabled; when enabled, real verification with `TURNSTILE_SECRET` (test tokens pass only when `NODE_ENV` isn't `production`), missing secret fails closed `503 challenge_unconfigured`, failed check fails closed `403 challenge_required`.
- `POST /v/chat` → JSON `{reply, citations, suggestions, auditCount}` by default; with `Accept: text/event-stream`, `event: token` frames + `event: done` with `{citations, suggestions}`. Small-talk (greetings incl. stretched typing, how-are-you, typo-tolerant thanks, byes, who-are-you, acknowledgements like `nice`/`good`) answers without retrieval; typo'd overviews route to the overview path; mentioned-but-undetailed topics get an honest shallow reply instead of a dump or flat no-answer. Suggestions (2–4) are data-driven from the retrieved knowledge only — never fixed lists. Enforced server-side: session signature + 15-min expiry (30 s skew leeway), exact origin match, durable global stop-switch, active subscription, prompt/output moderation, per-tenant monthly budget (429 + alert at 50/80/100), history asserted user-final, citations validated against the active set (fail closed), PII-redacted logging. Provider selection per request: fake by default, live Gemini when `LLM_PROVIDER=gemini` + resolvable per-tenant key (503 otherwise — no silent fallback). No-answer path still consumes the reserved input budget and records the question for client review.
- Suspended/expired/revoked ⇒ `403 service-unavailable` + tombstone. Moderated input ⇒ `400 moderated` with the safe no-answer text.

Live Gemini answers pass through a budgeted evidence check before JSON or SSE is sent. The reply contains only draft statements whose supporting quotes match retrieved passages, and citations identify the passages used for those statements. Invalid, missing, or unavailable verification returns the standard no-answer reply. Replays are scoped to the visitor session and require current citations.

## Client portal API (JWT)

- `GET/PUT /c/profile`, `GET/POST /c/members` (Owner-only mutating), `POST /c/requests` (manual only — Google sign-in never auto-creates one), `GET /c/subscriptions` (view), `GET/POST /c/bots/:id/origins` (Owner-only post-approval edits logged), `POST /c/ingest` (body limit = MAX_DOC_BYTES + 1 MB; text/URL/sitemap/PDF — PDFs validated by `%PDF` magic, image-only scans go through OCR with the tenant's resolved Gemini key (BYOK/managed first, platform `GEMINI_API_KEY` fallback), else `422 ocr_unavailable`), `POST /c/crawl` (opt-in same-origin crawl, default 5 max 10 pages; SSRF-guarded, failures skipped), `GET /c/website-identity` (draft auto-infer: name/purpose/sources + draft display name/welcome; review before saving), `GET /c/ingest/:jobId`, `POST /c/faqs` + `POST /c/faqs/:id/approve` (disclosure confirm), `POST /c/manifests/publish` (409 when nothing approved), `GET /c/search` (budget-checked), `GET /c/unanswered` (tenant-scoped review queue with reason; never auto-publishes), `GET /c/analytics` (counts-only, per bot), `GET/PUT /c/config` (Owner-only; gated per bot by provider `brandingAllowed`; merged view = defaults ← provider-global ← per-bot), `GET/POST/DELETE /c/key` (Owner-only BYOK set/revert; fingerprint-only reads), `DELETE /c/account` (Owner-only, confirm:true + reason; revokes all bots, purges, severs login), `POST /c/bots/:botId/contact` (Owner-only handoff contact set/clear), `GET/POST/DELETE /c/grants` (Owner-only provider-access permits; view/manage, expiring, revocable).
- Public widget config (no auth, bot-existence-checked): `GET /m/:botId/config` (merged branding fields incl. `visibility`; widget stays hidden until the bubble is clicked), `GET /m/:botId/watermark` (`null` when the provider disabled it for that bot).
all bots, purges, severs login), `POST /c/bots/:botId/contact` (Owner-only handoff contact set/clear; shown to visitors only inside handoff messages), `GET /c/unanswered` items carry `reason: no-answer|escalation`.

## Provider console API (Access-gated)

- `GET /p/accounts?filter=pending|expiring`, `POST /p/requests/:id/{approve|reject}` (reason + Brevo email + provision on approve), `PUT /p/subscriptions/:botId` (plan/dates/limits/status + reason; suspend/revoke need `confirm:true`), `POST /p/bots/:id/{kill|restore|rotate-id}`, `POST /p/bots/kill-many|restore-many` (`{botIds[1..100], reason, confirm:true}` for kills; per-bot results), `GET/POST/DELETE /p/bots/:botId/key` (managed/BYOK set/revert at approval or rotation; fingerprint-only reads), `GET /p/clients` (all tenants + bots, newest first, incl. `createdAt`) / `GET /p/bots` (all bots, newest first, incl. `createdAt`), `GET /p/clients/:tenantId/grants` (grant status; no grant needed), `GET /p/clients/:tenantId/content` (full client view; active view|manage grant required), `POST /p/clients/:tenantId/contact|origins` (delegated edits; active manage grant required), `GET/POST /p/bots/:botId/config` (provider-owned per-bot config incl. `challengeRequired`; audited + PG-mirrored), `POST /p/bots/:botId/branding` (`{enabled}` — gates client advanced branding per bot) + `GET` check, `GET/POST /p/watermark` (provider-decided text/link, default on every bot) + `POST/GET /p/bots/:botId/watermark` (per-bot on/off on client request), `GET/POST /p/appearance` (provider-global appearance defaults for all bots; per-bot provider config overrides), `GET /p/audit?tenantId=` (newest-200 timestamped visitor/client/provider timeline, in-memory + PG-durable), `GET /p/analytics?tenantId&botId=` (counts-only metrics), `POST /p/llm/stop|resume` (global switch, PG-durable), `GET /p/usage/alerts`.

## Events / jobs (pg-boss, session pooler only)

`ingest.run → ingest.done|failed` · `manifest.publish → cdn.purge` · `subscription.expire-check (cron/min) → notices(7d/1d) → suspend → tombstone+purge` · `email.send` (Brevo) · `rollup.usage`. Every job carries `tenant_id`; handlers re-assert predicates + RLS context; dead-letter + retry with backoff; idempotent consumers.

## Webhook/outbox

Email events via internal outbox only (no inbound webhooks at MVP). CDN purge confirmed before marking manifest `live`.

## 30 Nov 2026 contract status

P29/P30 are working-tree changes to the existing `POST /v/chat` implementation. The JSON fields and SSE `token` and `done` events remain the published interface. Evidence verification applies to successful live model drafts. Deterministic branches and the source-text fallback follow their existing handling. Retry keys are scoped by tenant, bot, and visitor session, and cached citation IDs must still refer to active sources.

Voice endpoints, reply references, agent planner contracts, and action confirmations remain proposals. Add approved wire contracts in `packages/shared` during implementation. [Future scope](FUTURE_RAGBOT_SCOPE.md) · [Release status](ROADMAP_AND_STATUS.md)
