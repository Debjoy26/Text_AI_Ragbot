# API and Event Contracts (Draft)

**Status:** Proposed | **Source:** v3 §§7, 9, 11–13, 17. Base: `packages/shared` Zod schemas (single source).

## Conventions

JSON REST + SSE (`text/event-stream`); UTC ISO-8601; errors `{code, message}` — never leak internals; idempotency key on chat POSTs (replay returns the stored response, no double budget); auth: visitor session token in body (short-lived, HMAC, bot+origin-bound) · client test/JWT bearer (Google JWT verified server-side at staging) · provider test/Access bearer + allowlist. CORS allowlist for browser callers; security headers on all API responses.

## Visitor API (public, exact-origin-checked)

- `POST /v/session` → `{sessionToken}` (Turnstile stub: test keys only locally; binds bot+origin; 60/min/IP with `retry-after`; bot must have ≥1 registered origin).
- `POST /v/chat` → JSON `{reply, citations, suggestions, auditCount}` by default; with `Accept: text/event-stream`, `event: token` frames + `event: done` with `{citations, suggestions}`. Small-talk (`hi`, `how are you`, …) answers without retrieval; broad overviews synthesize from active docs when similarity is low. Suggestions (2–4) are data-driven from the retrieved knowledge only — never fixed lists. Enforced server-side: session signature + 15-min expiry (30 s skew leeway), exact origin match, global stop-switch, active subscription, prompt/output moderation, per-tenant monthly budget (429 + alert at 50/80/100), history asserted user-final, citations validated against the active set (fail closed), PII-redacted logging. No-answer path still consumes the reserved input budget and records the question for client review.
- Suspended/expired/revoked ⇒ `403 service-unavailable` + tombstone. Moderated input ⇒ `400 moderated` with the safe no-answer text.

## Client portal API (JWT)

- `GET/PUT /c/profile`, `GET/POST /c/members` (Owner-only mutating), `POST /c/requests` (manual only — Google sign-in never auto-creates one), `GET /c/subscriptions` (view), `GET/POST /c/bots/:id/origins` (Owner-only post-approval edits logged), `POST /c/ingest` (body limit = MAX_DOC_BYTES + 1 MB; text/URL/sitemap/PDF — PDFs validated by `%PDF` magic, image-only scans go through OCR when a Gemini key is set, else `422 ocr_unavailable`), `POST /c/crawl` (opt-in same-origin crawl, default 5 max 10 pages; SSRF-guarded, failures skipped), `GET /c/website-identity` (draft auto-infer: name/purpose/sources + draft display name/welcome; review before saving), `GET /c/ingest/:jobId`, `POST /c/faqs` + `POST /c/faqs/:id/approve` (disclosure confirm), `POST /c/manifests/publish` (409 when nothing approved), `GET /c/search` (budget-checked), `GET /c/unanswered` (tenant-scoped review queue with reason; never auto-publishes), `GET /c/analytics` (counts-only, per bot), `GET/PUT /c/config` (Owner-only; gated per bot by provider `brandingAllowed`; merged view = defaults ← provider-global ← per-bot), `GET/POST/DELETE /c/key` (Owner-only BYOK set/revert; fingerprint-only reads), `DELETE /c/account` (Owner-only, confirm:true + reason; revokes all bots, purges, severs login), `POST /c/bots/:botId/contact` (Owner-only handoff contact set/clear), `GET/POST/DELETE /c/grants` (Owner-only provider-access permits; view/manage, expiring, revocable).
- Public widget config (no auth, bot-existence-checked): `GET /m/:botId/config` (merged branding fields incl. `visibility`; widget stays hidden until the bubble is clicked), `GET /m/:botId/watermark` (`null` when the provider disabled it for that bot).
all bots, purges, severs login), `POST /c/bots/:botId/contact` (Owner-only handoff contact set/clear; shown to visitors only inside handoff messages), `GET /c/unanswered` items carry `reason: no-answer|escalation`.

## Provider console API (Access-gated)

- `GET /p/accounts?filter=pending|expiring`, `POST /p/requests/:id/{approve|reject}` (reason + Brevo email + provision on approve), `PUT /p/subscriptions/:botId` (plan/dates/limits/status + reason; suspend/revoke need `confirm:true`), `POST /p/bots/:id/{kill|restore|rotate-id}`, `GET/POST/DELETE /p/bots/:botId/key` (managed/BYOK set/revert at approval or rotation; fingerprint-only reads), `GET /p/clients` (all tenants + bots for the console dashboard), `GET /p/clients/:tenantId/grants` (grant status; no grant needed), `GET /p/clients/:tenantId/content` (full client view; active view|manage grant required), `POST /p/clients/:tenantId/contact|origins` (delegated edits; active manage grant required), `POST /p/bots/:botId/branding` (`{enabled}` — gates client advanced branding per bot) + `GET` check, `GET/POST /p/watermark` (provider-decided text/link, default on every bot) + `POST/GET /p/bots/:botId/watermark` (per-bot on/off on client request), `GET/POST /p/appearance` (provider-global appearance defaults for all bots; per-bot client config overrides), `GET /p/audit?tenantId=` (newest-200 timestamped visitor/client/provider timeline, in-memory + PG-durable), `GET /p/analytics?tenantId&botId=` (counts-only metrics), `POST /p/llm/stop|resume` (global switch), `GET /p/usage/alerts`.

## Events / jobs (pg-boss, session pooler only)

`ingest.run → ingest.done|failed` · `manifest.publish → cdn.purge` · `subscription.expire-check (cron/min) → notices(7d/1d) → suspend → tombstone+purge` · `email.send` (Brevo) · `rollup.usage`. Every job carries `tenant_id`; handlers re-assert predicates + RLS context; dead-letter + retry with backoff; idempotent consumers.

## Webhook/outbox

Email events via internal outbox only (no inbound webhooks at MVP). CDN purge confirmed before marking manifest `live`.
