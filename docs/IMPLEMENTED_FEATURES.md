# Implemented Features — RAGbot (updated 28 Nov 2026)

> One universal engine, many website-specific assistants. All features below are **implemented and verified** `main: eb125f0..0dc4a7e` (`pnpm -r lint` 8/8, `pnpm test` 115/115). Domain-agnostic — no `slug/title` hardcode.

## 1. Universal Website Intelligence (§2, §12)
* Tenant-isolated retrieval `searchActive(tenantId,botId)` `apps/server/src/rag.ts:345` + `citationsValid()` + RLS `SET LOCAL app.tenant_id` `packages/db/src/pg.ts:28`
* Generic ingestion cleaning `cleanIngestText()` `rag.ts:24` strips `<script>/<style>` for any site, JSON `key:"value"` → values via `humanizeGeneric()` `rag.ts:57` `index.ts:86` — no fixed selectors.
* Website URL mandatory `AccountProfile.websiteUrls: z.array(url).min(1).max(10)` `packages/shared/src/index.ts:112` (P3) — others `nullable` per your request.
* Optional sitemap `POST /c/ingest {source:"url", content:"https://.../sitemap.xml"}` `knowledge.ts:40` parses `<loc>` up to 20, ingests up to 5 pages `cleanIngestText()`; client may skip — single URL still works.
* Auto website overview `refreshWebsiteOverview()` `knowledge.ts:33` — after each ingest (if `parts>80` chars) creates `key:"__overview__"` from first chunks of up to 5 docs; generic `Website overview (auto-generated from N sources): ...` so `tell me about this website` is grounded even with low similarity. Fallback `isOverviewIntent` `index.ts:498` synthesizes from any active docs if `hits==0`.

## 2. Client Portal `apps/portal/src/App.tsx:17`
* Tabs: Dashboard/Service/Knowledge/FAQs/Origins/Team/Subscription/Unanswered/Install/**Appearance (optional)** `App.tsx:715`
* Service: manual `POST /c/requests` with mandatory `websiteUrls`; no auto-request on Google login `onboarding.ts:77` — preserves use of service request.
* Knowledge: `Direct text` + `Website URL` + **Sitemap (optional)** card `App.tsx:341` + `Recent jobs` + atomic supersede `rag.ts:339`.
* Appearance (optional, provider-gated): `displayName/welcomeMessage/brandColor/tone/instructions/placement/startersEnabled` `shared/src/index.ts:182` via `PUT /c/config` `websiteConfig.ts:38` — shows `Advanced branding is not enabled...` when `brandingAllowed===false`; basic defaults work without it. `GET /c/config` returns `brandingAllowed`.
* Team: `POST /c/members` invite member; Subscription: status + `Handoff contact` + `Gemini key` + `Delete account` `onboarding.ts:433`.
* Persistence: `STORE_BACKEND=pg` `render.yaml:50` + `Backend.hydrate()` `backend.ts:52` on cold start — Render rebuild no longer wipes clients (verified `pnpm test` 115).

## 3. Provider Console `apps/console/src/App.tsx:38`
* Tabs: Requests `GET /p/requests` + `approve|reject` `onboarding.ts:194` / Clients `GET /p/clients` / Bots `GET /p/bots` + `PUT /p/subscriptions/:botId` + `kill|restore` `index.ts:482` + `Usage alerts` + `Kill switches` global `POST /p/llm/stop|resume`.
* Per-bot advanced branding: `POST /p/bots/:botId/branding {enabled}` `websiteConfig.ts:63` + `GET` check; `BrandingPanel` `console/App.tsx:439` Enable/Disable.
* Watermark branding (default on every bot): Global `GET/POST /p/watermark {text,link}` `websiteConfig.ts:72` (provider decides content, default `Powered by RAGbot`) + per-bot `POST /p/bots/:botId/watermark {enabled}` `websiteConfig.ts:82` to hide on client request. Widget fetches `GET /m/:botId/watermark` `websiteConfig.ts:111`.

## 4. Widget `apps/widget/src/`
* Shadow DOM `ui.ts:55` 7 states, `applyConfig()` `ui.ts:171` brandColor/displayName, `setWatermark()` `ui.ts:171` `.rb-watermark` `ui.ts:20` default on, hidden when `watermarkDisabled`.
* Default welcome for every bot `bundle.ts:114` `websiteConfig?.welcomeMessage ?? "Hi 👋 I'm your assistant for this site. Ask me anything..."` — personalized via advanced config when allowed `index.ts:450` `wc.welcomeMessage`.
* Starters `bundle.ts:114` from `manifest.faqs.slice(0,3)` when `startersEnabled!==false`; `addSuggestions()` `ui.ts:134` clickable chips.
* `isStatusValidForFaq()` `shared/src/index.ts:99` 15-min TTL `STATUS_TTL_SECONDS` fail-closed; `evaluateAnswer()` `gate.ts:21` deterministic `0.55/0.08`.

## 5. Chat Intelligence `apps/server/src/index.ts:290`
* `POST /v/chat` — `RateLimiter(60)`, `verifySessionToken()` `session.ts:34` HMAC 900s, `originMatches()` exact host, `llmStopped`, `active` subscription, `assertTenantKeyUsable()`, `IdempotencyCache` no double budget.
* Small-talk `isSmallTalkMessage()` `index.ts:42` `hi/how are you/thanks/bye/who are you` → generic `smallTalkReply()` `index.ts:56` or `welcomeMessage` if gated, no retrieval, no code leak via `isCodeLike` `index.ts:82`.
* Follow-up: `ConversationStore` 12-turn/15min `context.ts:11` `lastIntent` + `resolveFollowUp()` for `that product`/`its price`; `adaptiveTone()` `escalation.ts:56` per `situation` (casual/confused/technical/frustrated/repeated/complaint/critical/financial).
* Grounded: `expandedQuery` embed → `searchActive` topK 3 `MIN_SCORE 0.1` → `isCodeLike` filter + injection drop `hasInjection` → `citationsValid` → `buildGroundedSystemPrompt()` `index.ts:131` with `situation/tone/history/unresolved/intentContext` + optional `websiteConfig.instructions`.
* Output `isValidOutput()` `rag.ts:75` + `humanizeForPrompt()` generic JSON handling + `isLowQualityChunk()` `rag.ts:60` `<10` + code filter.

## 6. Predictive Follow-up Suggestions §5
* `generateFollowUpSuggestions()` `index.ts:112` — domain-agnostic, grounded in `hits`, 2-4, not repeating original, not after casual/`NO_ANSWER`; overview → `What services are available?` etc. Returned `reply+citations+suggestions` `index.ts:602` + SSE `done {citations,suggestions}` `index.ts:645`; widget `api.ts:40` `ChatResult.suggestions` + `ui.addSuggestions()` clickable → same `sessionToken` validation.

## 7. Security & Isolation
* Tenant isolation app predicates + RLS `SET LOCAL` session pooler `pg.ts:28`; cross-tenant tests `rag.test.ts:188` + `raw-leak.test.ts` 4 tests + `suggestions.test.ts`.
* `preModerate()` `safety.ts:25` `ignore previous instructions`/`blockme`, `redactPii()`, `textContent` not `innerHTML` `ui.ts:126`, prompt injection treated as untrusted.

## 8. Deployment `render.yaml:14` `plan: starter` (no sleep) `healthCheckPath: /health` + `STORE_BACKEND=pg` + `Backend.hydrate()` cold-start fix; `pnpm -r lint` 8/8 `pnpm test` 115/115.

## Not yet (optional per your notes)
* Verify domain automated — manual origins only.
* Full sitemap recursive crawl beyond 5 URLs / dynamic render.
* Analytics dashboard metrics (§19) beyond `unanswered` + budget alerts.
* Auto-infer website name/purpose into config (manual review).

## How to verify
* Portal: Google login → Service → submit with `https://example.com` → provider Console → Approve → Dashboard select bot → Appearance shows gated message until provider `Bots → Enable` → then customizable; Knowledge → ingest URL or sitemap → `tell me about this website` → grounded summary + suggestions, no raw `slug:`/`classList`.
* Widget: `data-bot="w_..."` snippet → shows default welcome + watermark `Powered by RAGbot` by default; provider can `POST /p/bots/:botId/watermark {enabled:false}` to hide per bot.
