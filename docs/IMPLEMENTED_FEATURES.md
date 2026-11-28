# Implemented Features — RAGbot (updated 28 Nov 2026)

> One universal engine, many website-specific assistants. All features below are **implemented and verified** (`pnpm -r build` clean, `pnpm -r lint` 8/8, `pnpm test` green: server 125, llm 6, widget 13, db 26, shared 14). Domain-agnostic — no per-site hardcode anywhere.

## 1. Universal Website Intelligence (§2, §12)
* Tenant-isolated retrieval `searchActive(tenantId,botId)` `apps/server/src/rag.ts:345` + `citationsValid()` + RLS `SET LOCAL app.tenant_id` `packages/db/src/pg.ts:28`
* Generic ingestion cleaning `cleanIngestText()` `rag.ts:24` strips `<script>/<style>` for any site, JSON `key:"value"` → values via `humanizeGeneric()` `rag.ts:57` `index.ts:86` — no fixed selectors.
* Website URL mandatory `AccountProfile.websiteUrls: z.array(url).min(1).max(10)` `packages/shared/src/index.ts:112` (P3) — others `nullable` per your request.
* Optional sitemap `POST /c/ingest {source:"url", content:"https://.../sitemap.xml"}` `knowledge.ts:40` parses `<loc>` up to 20, ingests up to 5 pages `cleanIngestText()`; client may skip — single URL still works.
* Optional crawl (client opt-in) `POST /c/crawl {botId,startUrl,maxPages?}` `knowledge.ts:40` — same-origin BFS default 5 max 10, SSRF-guarded, skips failures, refreshes overview. Depends on client; not required.
* Auto-infer website identity (draft only) `GET /c/website-identity?botId=` `knowledge.ts:314` — infers `{name,purpose,sources,draftDisplayName,draftWelcome}` from `account.profile + activeDocs`; never authoritative until client reviews and saves via `PUT /c/config`. Portal Knowledge tab has Preview button.
* Auto website overview `refreshWebsiteOverview()` `knowledge.ts:33` — after each ingest (if `parts>80` chars) creates `key:"__overview__"` from first chunks of up to 5 docs; generic `Website overview (auto-generated from N sources): ...` so `tell me about this website` is grounded even with low similarity. Fallback `isOverviewIntent` `index.ts:498` synthesizes from any active docs if `hits==0`.

## 2. Client Portal `apps/portal/src/App.tsx:17`
* Tabs: Dashboard/Service/Knowledge/FAQs/Origins/Team/Subscription/Unanswered/Install/**Appearance (optional)** `App.tsx:715`
* Service: manual `POST /c/requests` with mandatory `websiteUrls`; no auto-request on Google login `onboarding.ts:77` — preserves use of service request.
* Knowledge: `Direct text` + `Website URL` + **Sitemap (optional)** card `App.tsx:341` + `Recent jobs` + atomic supersede `rag.ts:339`.
* Appearance (optional, provider-gated): `displayName/welcomeMessage/brandColor/tone/instructions/placement/startersEnabled/visibility` `shared/src/index.ts:182` via `PUT /c/config` `websiteConfig.ts:38` — shows `Advanced branding is not enabled...` when `brandingAllowed===false`; basic defaults work without it. `GET /c/config` returns `brandingAllowed`. Visibility toggle hides widget everywhere; opens only on click.
* Team: `POST /c/members` invite member; Subscription: status + `Handoff contact` + `Gemini key` + `Delete account` `onboarding.ts:433`.
* Analytics (counts only, no PII): `GET /c/analytics?botId=` `websiteConfig.ts:38` + Dashboard At-a-glance `App.tsx:281` (`totalChats/handoffs/noAnswers/escalations/ingests`).
* Persistence: `STORE_BACKEND=pg` `render.yaml:50` + `Backend.hydrate()/hydrateKnowledge()/hydrateManifests()/hydrateAudit()` `backend.ts:47` on cold start — rehydrates accounts/bots/subs/origins/requests/users/links + grants/keys/usage + configs/branding/watermark (`009_bot_config.sql`) + documents/chunks/jobs + FAQs/manifests + recent audit history. Write-through on every write path (`mirrorKnowledge/mirrorFaq*/mirrorManifestPublish/mirrorWebsiteConfig/mirrorBranding/mirrorWatermark*/mirrorGrant*`) plus `mirrorAudit()` via the `audit()` hook (`attachAuditPersister()`), so PG stays warm for visitor, client, and provider actions; memory stays the read model. All hydrates are idempotent (`Map.set` overwrites, SQL upserts/`ON CONFLICT DO NOTHING`, audit fills only when memory empty) — re-runs never duplicate. Render rebuild/cold start no longer wipes clients, knowledge, FAQs, branding, or timeline (verified `pnpm test` 120).

## 3. Provider Console `apps/console/src/App.tsx:38`
* Tabs: Requests `GET /p/requests` + `approve|reject` `onboarding.ts:194` / Clients `GET /p/clients` / Bots `GET /p/bots` + `PUT /p/subscriptions/:botId` + `kill|restore` `index.ts:482` + `Usage alerts` + `Kill switches` global `POST /p/llm/stop|resume`.
* Per-bot advanced branding: `POST /p/bots/:botId/branding {enabled}` `websiteConfig.ts:63` + `GET` check; `BrandingPanel` `console/App.tsx:439` Enable/Disable.
* Watermark branding (default on every bot): Global `GET/POST /p/watermark {text,link}` `websiteConfig.ts:72` (provider decides content, default `Powered by RAGbot`) + per-bot `POST /p/bots/:botId/watermark {enabled}` `websiteConfig.ts:82` to hide on client request. Widget fetches `GET /m/:botId/watermark` `websiteConfig.ts:111`.
* Audit timeline + analytics: `GET /p/audit?tenantId=` `index.ts:666` newest-200 visitor/client/provider timestamped events; `GET /p/analytics?tenantId&botId=` `index.ts:665` counts-only; Console ClientDetail shows Timeline + metrics.

## 4. Widget `apps/widget/src/`
* Shadow DOM `ui.ts:55` 7 states, `applyConfig()` `ui.ts:171` brandColor/displayName/placement (`bottom-right` default, `bottom-left` left), `setVisible()` hides everywhere, `setWatermark()` `ui.ts:171` `.rb-watermark` `ui.ts:20` default on, hidden when `watermarkDisabled`. Panel starts minimized, opens only on bubble click.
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

## 8. Deployment `render.yaml:14` `plan: starter` (no sleep) `healthCheckPath: /health` + `STORE_BACKEND=pg` + `Backend.hydrate()` cold-start fix; `pnpm -r build` clean, `pnpm -r lint` 8/8, `pnpm test` green (server 125, llm 6, widget 13).

## 9. 7-site matrix (§21 harness, not product code)
* `apps/server/src/matrix.test.ts:1` — same engine across e-commerce/university/healthcare/SaaS/corporate/news/portfolio synthetic sites; asserts per-tenant overview retrieval, isolation (`jobId` never crosses), `isValidOutput` no raw leak. Proves universal architecture + website-specific answers without per-site branches.

## 10. Data-driven intelligence (no portfolio-specific code)
* Topic extraction `extractKeyTopics()` `packages/llm/src/index.ts` — frequency + universal section-vocabulary boost over the site's own words; a topic only surfaces when it actually occurs in that tenant's knowledge. Used by the fake provider's structured overviews (`On this site you can explore: …`) and by server `generateFollowUpSuggestions()` (`Tell me more about {topic}?` rotation), so suggestions are always grounded in the retrieved hits — never a fixed label list.
* UI-noise stripping `stripUiNoise()` (server `index.ts` + llm package) removes result counts, empty-filter complaints, copy/colophon crumbs, numbered nav fragments while preserving real content; system prompt keeps instructions before the knowledge block and the fake cuts at any `Guidance:` marker so prompt text can never leak into answers.
* Widget opens only on bubble click (`ui.ts` hides every non-`expanded` panel state).

## 11. PDF attach with scanned OCR
* Portal Knowledge tab has a PDF file picker (20 MB cap) → base64 `POST /c/ingest {source:"pdf"}`; `knowledge.ts` validates `%PDF`, extracts text inline, and detects image-only scans (`isProbablyScannedPdf()` — printable-ratio + binary-stream heuristics, domain-agnostic). Scanned PDFs go through `OcrProvider` (`@ragbot/llm`: `FakeOcrProvider` locally returns empty with a clear `422 ocr_unavailable` message; `GeminiOcrProvider` uses the REST `generateContent` endpoint, no extra deps, only on explicit client ingest when `GEMINI_API_KEY` is set).

## 12. Provider global appearance for all bots
* Migration `010_global_appearance.sql` (single row, RLS read-open, service-role writes). Server `GET/POST /p/appearance` (`websiteConfig.ts`) + `mirrorGlobalAppearance()`/`hydrate` (`backend.ts`). Effective config = built-in defaults ← provider global ← per-bot (client) config; public `/m/:botId/config` and the chat prompt both consume the merged result. Console has a dedicated **Branding** tab with the global form; per-bot overrides stay in Bots → Branding (provider-gated). Widget needed no change (reads merged config). Basic defaults still apply when nothing is set.

## 13. Banner discipline (portal + console)
* `run()` accepts `{quiet:true}` — all mount-effect auto-loads are silent (no banner, no spinner; errors still surface). Switching tabs clears the banner. Success banners use a `NICE` map (`Appearance saved.`, `Crawl finished — new pages ingested.`, …) so every banner states its purpose; chained post-action refreshes stay silent so the action's own confirmation is never overwritten.

## Not yet (optional per your notes)
* Verify domain automated — manual origins only.
* Full sitemap recursive crawl beyond 10 pages / dynamic render (current: sitemap 5 + crawl 10 same-origin).
* Analytics retention policy + latency/widget-error metrics beyond counts.

## How to verify
* Portal: Google login → Service → submit with `https://example.com` → provider Console → Approve → Dashboard select bot → Appearance shows gated message until provider `Bots → Enable` → then customizable; Knowledge → ingest URL or sitemap → `tell me about this website` → grounded summary + suggestions, no raw `slug:`/`classList`.
* Widget: `data-bot="w_..."` snippet → shows default welcome + watermark `Powered by RAGbot` by default; provider can `POST /p/bots/:botId/watermark {enabled:false}` to hide per bot.
