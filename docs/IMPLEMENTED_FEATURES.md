# Implemented Features — RAGbot (updated 29 Nov 2026)

> One universal engine, many website-specific assistants. All features below are **implemented and verified** (`pnpm -r build` clean, `pnpm -r lint` 8/8, `pnpm test` green: server 136, llm 17, widget 15, db 31, shared 14, email 1 — 214 total). Domain-agnostic — no per-site hardcode anywhere.

## 1. Universal Website Intelligence (§2, §12)
* Tenant-isolated retrieval with `searchActive(tenantId,botId)`, `citationsValid()`, and RLS via `SET LOCAL app.tenant_id`. [Retrieval](../apps/server/src/knowledge/rag.ts) · [Database](../packages/db/src/pg.ts)
* Generic ingestion cleaning `cleanIngestText()` `rag.ts:24` strips `<script>/<style>` for any site, JSON `key:"value"` → values via `humanizeGeneric()` `rag.ts:57` `index.ts:86` — no fixed selectors.
* Website URL mandatory `AccountProfile.websiteUrls: z.array(url).min(1).max(10)` `packages/shared/src/index.ts:112` (P3) — others `nullable` per your request.
* Optional sitemap `POST /c/ingest {source:"url", content:"https://.../sitemap.xml"}` `knowledge.ts:40` parses `<loc>` up to 20, ingests up to 5 pages `cleanIngestText()`; client may skip — single URL still works.
* Optional crawl (client opt-in) `POST /c/crawl {botId,startUrl,maxPages?}` `knowledge.ts:40` — same-origin BFS default 5 max 10, SSRF-guarded, skips failures, refreshes overview. Depends on client; not required.
* Auto-infer website identity (draft only) `GET /c/website-identity?botId=` `knowledge.ts:314` — infers `{name,purpose,sources,draftDisplayName,draftWelcome}` from `account.profile + activeDocs`; never authoritative until client reviews and saves via `PUT /c/config`. Portal Knowledge tab has Preview button.
* Auto website overview `refreshWebsiteOverview()` `knowledge.ts:33` — after each ingest (if `parts>80` chars) creates `key:"__overview__"` from first chunks of up to 5 docs; generic `Website overview (auto-generated from N sources): ...` so `tell me about this website` is grounded even with low similarity. Fallback `isOverviewIntent` `index.ts:498` synthesizes from any active docs if `hits==0`.

## 2. Client Portal `apps/portal/src/App.tsx:17`
* Tabs (named by content): Overview / Service request / Knowledge sources / FAQs / Allowed origins / Team & access / Subscription & keys / Unanswered questions / Install snippet / Appearance (provider-managed).
* Service: manual `POST /c/requests` with mandatory `websiteUrls`; no auto-request on Google login `onboarding.ts:77` — preserves use of service request.
* Knowledge: `Direct text` + `Website URL` + **Sitemap (optional)** card `App.tsx:341` + `Recent jobs` + atomic supersede `rag.ts:339`.
* Appearance (read-only, provider-managed): shows the effective merged config + watermark exactly as visitors see it, with a "contact your provider" note — the client cannot edit anything. Provider sets per-bot config via `POST /p/bots/:botId/config` (`websiteConfig.ts`, audited + PG-mirrored); `GET /c/config` stays read-only. Portal Install tab adds a Step 2b production Turnstile wiring card (dynamic `data-challenge` injection — the static snippet can't carry a per-visitor token).
* Team: `POST /c/members` invite member; Subscription: status + `Handoff contact` + `Gemini key` + `Delete account` `onboarding.ts:433`.
* Analytics (counts only, no PII): `GET /c/analytics?botId=` `websiteConfig.ts:38` + Dashboard At-a-glance `App.tsx:281` (`totalChats/handoffs/noAnswers/escalations/ingests`).
* Persistence: `STORE_BACKEND=pg` `render.yaml:50` + `Backend.hydrate()/hydrateKnowledge()/hydrateManifests()/hydrateAudit()` `backend.ts:47` on cold start — rehydrates accounts/bots/subs/origins/requests/users/links + grants/keys/usage + configs/branding/watermark/global-flags (`009_bot_config.sql`, `010_global_appearance.sql`, `011_global_flags.sql`, `012_bot_challenge.sql`) + documents/chunks/jobs + FAQs/manifests + recent audit history. Write-through on every write path (`mirrorSignup` accounts+login links, `mirrorOrigin`, `mirrorRequestCreate/Decide`, `mirrorKnowledge/mirrorFaq*/mirrorManifestPublish/mirrorWebsiteConfig/mirrorBranding/mirrorWatermark*/mirrorGrant*/mirrorKey/mirrorStatus/mirrorLlmFlag`) plus `mirrorAudit()` via the `audit()` hook (`attachAuditPersister()`), so PG stays warm for visitor, client, and provider actions; memory stays the read model. Origin writes fail fast (`persist_failed`) instead of silently vanishing on rebuild. Backup tolerates not-yet-migrated tables (records 0 rows + warns instead of failing). Root `pnpm test` auto-builds first (`pretest`), so the server never tests against a stale `dist`. All hydrates are idempotent (`Map.set` overwrites, SQL upserts/`ON CONFLICT DO NOTHING`, audit fills only when memory empty) — re-runs never duplicate. Render rebuild/cold start no longer wipes clients, knowledge, FAQs, branding, flags, or timeline.

## 3. Provider Console `apps/console/src/App.tsx:38`
* Tabs (named by content): Requests (`GET /p/requests` + `approve|reject`) / Clients (`GET /p/clients`, newest first) / Bots (`GET /p/bots`, newest first, checkboxes + Select all + **Kill/Restore selected** via `POST /p/bots/kill-many|restore-many` with per-bot results) + per-bot `PUT /p/subscriptions/:botId` + `kill|restore` / Usage alerts / **Kill switches** (`POST /p/llm/stop|resume`, persisted) / **Watermark** (own tab) / **Global appearance**.
* Per-bot appearance editor: `GET|POST /p/bots/:botId/config` (full config incl. `challengeRequired`; audited + PG-mirrored). Advanced-branding toggle `POST /p/bots/:botId/branding {enabled}` kept for the legacy client-edit gate.
* Watermark branding (default on every bot): Global `GET/POST /p/watermark {text,link}` (provider decides content, default `Powered by RAGbot`) + per-bot `POST /p/bots/:botId/watermark {enabled}` to hide on client request. Widget fetches `GET /m/:botId/watermark`.
* Audit timeline + analytics: `GET /p/audit?tenantId=` newest-200 visitor/client/provider timestamped events; `GET /p/analytics?tenantId&botId=` counts-only; Console ClientDetail shows Timeline + metrics.

## 4. Widget `apps/widget/src/`
* Shadow DOM `ui.ts:55` 7 states, `applyConfig()` `ui.ts:171` brandColor/displayName/placement (`bottom-right` default, `bottom-left` left), `setVisible()` hides everywhere, `setWatermark()` `ui.ts:171` `.rb-watermark` `ui.ts:20` default on, hidden when `watermarkDisabled`. Panel starts minimized, opens only on bubble click.
* Default welcome for every bot `bundle.ts:114` `websiteConfig?.welcomeMessage ?? "Hi 👋 I'm your assistant for this site. Ask me anything..."` — personalized via advanced config when allowed `index.ts:450` `wc.welcomeMessage`.
* Starters `bundle.ts:114` from `manifest.faqs.slice(0,3)` when `startersEnabled!==false`; `addSuggestions()` `ui.ts:134` clickable chips.
* `isStatusValidForFaq()` `shared/src/index.ts:99` 15-min TTL `STATUS_TTL_SECONDS` fail-closed; `evaluateAnswer()` `gate.ts:21` deterministic `0.55/0.08`.

## 5. Chat Intelligence

The visitor chat route is registered in the [server entry point](../apps/server/src/index.ts).
* `POST /v/chat` — `RateLimiter(60)`, session (`/v/session` binds bot+origin; Turnstile bot-check is **per-bot opt-in via `challengeRequired`, off by default** — no challenge needed unless the provider enabled it for that bot; missing server secret with the check on fails closed `503 challenge_unconfigured`), `verifySessionToken()` HMAC 900s, `originMatches()` exact host, `llmStopped` (durable: `global_flags` table, survives rebuilds), `active` subscription, `assertTenantKeyUsable()`, per-request provider selection (`llmForTenant()` `llm.ts`: fake by default, live Gemini when `LLM_PROVIDER=gemini` + resolvable key, 503 instead of silent fake), `IdempotencyCache` no double budget.
* Small-talk `isSmallTalkMessage()` — greetings (incl. stretched `heiii` via letter-squeeze), how-are-you, thanks (typo-tolerant, incl. `thnak you`), bye, who-are-you, **acknowledgements** (`nice`/`good`/`ok got it` → warm one-liner, never a knowledge dump) → varied deterministic replies, no retrieval, no code leak via `isCodeLike`.
* Follow-up: `ConversationStore` 12-turn/15min `context.ts:11` `lastIntent` + `resolveFollowUp()` for `that product`/`its price`; `adaptiveTone()` per situation; retrieval query is spell-corrected against the site's own vocabulary (`correctQueryTypos()` — `satck`→`stack` only when that word exists in that tenant's knowledge).
* Grounded: `expandedQuery` embed → `searchActive` topK 3 `MIN_SCORE 0.1` → `isCodeLike` filter + injection drop `hasInjection` → `citationsValid` → live `generate` (or deterministic fake) with `buildGroundedSystemPrompt()` + `websiteConfig.instructions`. **Honest middle for thin knowledge:** single nav-strip hit → names topics without inventing details (`buildShallowReply`); topic known but nothing retrievable → topics + follow-up offer instead of flat no-answer; truly unknown → no-answer + unanswered queue. Duplicate chunks collapse (`dedupeSnippets`, incl. ≥85% near-dupes); auto-generated overview prefix is stripped before display; visitor never sees "approved knowledge" jargon.
* Output `isValidOutput()` `rag.ts:75` + `humanizeForPrompt()` generic JSON handling + `isLowQualityChunk()` `rag.ts:60` `<10` + code filter. Generation failures degrade to structured bullets with a server log line (never hallucination).

## 6. Predictive Follow-up Suggestions §5
* `generateFollowUpSuggestions()` `index.ts:112` — domain-agnostic, grounded in `hits`, 2-4, not repeating original, not after casual/`NO_ANSWER`; overview → `What services are available?` etc. Returned `reply+citations+suggestions` `index.ts:602` + SSE `done {citations,suggestions}` `index.ts:645`; widget `api.ts:40` `ChatResult.suggestions` + `ui.addSuggestions()` clickable → same `sessionToken` validation.

## 7. Security & Isolation
* Tenant isolation app predicates + RLS `SET LOCAL` session pooler `pg.ts:28`; cross-tenant tests `rag.test.ts:188` + `raw-leak.test.ts` 4 tests + `suggestions.test.ts`.
* `preModerate()` `safety.ts:25` `ignore previous instructions`/`blockme`, `redactPii()`, `textContent` not `innerHTML` `ui.ts:126`, prompt injection treated as untrusted.

## 8. Deployment `render.yaml:14` `plan: starter` (no sleep) `healthCheckPath: /health` + `STORE_BACKEND=pg` + `Backend.hydrate()` cold-start fix; `pnpm -r build` clean, `pnpm -r lint` 8/8, `pnpm test` green (server 136, llm 17, widget 15, db 31, shared 14, email 1). Root `pnpm test` auto-builds first (`pretest`), so the server never tests against a stale `dist`.

## 9. 7-site matrix (§21 harness, not product code)
* `apps/server/src/knowledge/matrix.test.ts:1` — same engine across e-commerce/university/healthcare/SaaS/corporate/news/portfolio synthetic sites; asserts per-tenant overview retrieval, isolation (`jobId` never crosses), `isValidOutput` no raw leak. Proves universal architecture + website-specific answers without per-site branches.

## 10. Data-driven intelligence (no portfolio-specific code)
* Topic extraction `extractKeyTopics()` `packages/llm/src/index.ts` — frequency + universal section-vocabulary boost over the site's own words; a topic only surfaces when it actually occurs in that tenant's knowledge. Used by the fake provider's structured overviews (`On this site you can explore: …`), by server `generateFollowUpSuggestions()` (`Tell me more about {topic}?` rotation), and by the shallow-reply path (`buildShallowReply`/`extractQuestionTopic`), so suggestions are always grounded in the retrieved hits — never a fixed label list.
* UI-noise stripping `stripUiNoise()` (server `index.ts` + llm package) removes result counts, empty-filter complaints, copy/colophon crumbs, numbered nav fragments while preserving real content; system prompt keeps instructions before the knowledge block and the fake cuts at any `Guidance:` marker so prompt text can never leak into answers. Matching is typo-tolerant with short words pinned to exact match (`the`≠`thx`, so "tell me about the…" never misfires as thanks).
* Widget opens only on bubble click (`ui.ts` hides every non-`expanded` panel state).

## 11. PDF attach with scanned OCR
* Portal Knowledge tab has a PDF file picker (20 MB cap) → base64 `POST /c/ingest {source:"pdf"}`; `knowledge.ts` validates `%PDF`, extracts text inline, and detects image-only scans (`isProbablyScannedPdf()` — printable-ratio + binary-stream heuristics, domain-agnostic). Scanned PDFs go through `OcrProvider` (`@ragbot/llm`: `FakeOcrProvider` returns empty with a clear `422 ocr_unavailable` message when no key resolves; `GeminiOcrProvider` uses the REST `generateContent` endpoint, no extra deps, on explicit client ingest with the tenant's resolved key — BYOK/managed first, platform `GEMINI_API_KEY` fallback, same door as chat and embeddings so OCR spend follows the same key).

## 12. Provider global appearance for all bots
* Migration `010_global_appearance.sql` (single row, RLS read-open, service-role writes). Server `GET/POST /p/appearance` (`websiteConfig.ts`) + `mirrorGlobalAppearance()`/`hydrate` (`backend.ts`). Effective config = built-in defaults ← provider global ← per-bot (client) config; public `/m/:botId/config` and the chat prompt both consume the merged result. Console has a dedicated **Branding** tab with the global form; per-bot overrides stay in Bots → Branding (provider-gated). Widget needed no change (reads merged config). Basic defaults still apply when nothing is set.

## 13. Banner discipline (portal + console)
* `run()` accepts `{quiet:true}` — all mount-effect auto-loads are silent (no banner, no spinner; errors still surface). Switching tabs clears the banner. Success banners use a `NICE` map (`Appearance saved.`, `Crawl finished — new pages ingested.`, …) so every banner states its purpose; chained post-action refreshes stay silent so the action's own confirmation is never overwritten. Tabs are named by content (portal: Overview / Service request / … / Appearance (provider-managed); console: Requests / Clients / Bots / Usage alerts / Kill switches / Watermark / Global appearance) and both console lists sort newest-first.

## 14. Live Gemini path (opt-in, default fake)
* `GeminiLlmProvider` (`@ragbot/llm`, plain REST, no new deps): `generate` with system instruction + temperature 0.2 + 512-token cap + empty-output refusal; `batchEmbedContents` with `outputDimensionality: 768` and separate query and document instructions in the input text for Gemini Embedding 2; same `moderate` contract as the fake. Selector `llmForTenant()` (`apps/server/src/chat/llm.ts`): `LLM_PROVIDER=gemini` + resolvable per-tenant key (BYOK/managed/platform) → live; anything else → fake, zero paid calls. Missing key in live mode fails closed 503 instead of silently answering fake; generation/embed failures degrade to bullets/no-answer with a server log line (never hallucination). **Switching an existing bot to live requires re-ingesting its knowledge** (fake and real vectors live in different spaces; old chunks degrade to no-answer, never to wrong answers). Boot logs the active path (`ragbot api up (llm=gemini-live|fake, ...)`). Verified via stubbed-REST integration tests (synthesized reply + citations; no-key 503; generation-failure fallback) — no real spend in CI.

## 15. Per-bot Turnstile gate (opt-in, default off)
* `GET/POST /p/bots/:botId/config {challengeRequired}` (`websiteConfig.ts`, migration `012_bot_challenge.sql`, mirrored + hydrated). `/v/session` enforces Turnstile only when the bot's merged config has it on; otherwise the challenge is skipped entirely (origin binding + rate limits + budgets still apply). Enabled without server-side `TURNSTILE_SECRET` fails closed `503 challenge_unconfigured`; failed checks fail closed `403 challenge_required` with widget notices that name the cause. No per-client Cloudflare work needed until a bot is enabled — hosts can be appended to the shared widget via Cloudflare's widgets API (`POST|PUT /accounts/{id}/challenges/widgets[/{sitekey}]`, max 10 domains each).

## Not yet (optional per your notes)
* Verify domain automated — manual origins only.
* Full sitemap recursive crawl beyond 10 pages / dynamic render (current: sitemap 5 + crawl 10 same-origin).
* Analytics retention policy + latency/widget-error metrics beyond counts.

## How to verify
* Portal: Google login → Service → submit with `https://example.com` → provider Console → Approve → Bots select bot → Appearance shows the provider-set values read-only; Knowledge → ingest URL or sitemap → `tell me about this website` → grounded summary + suggestions, no raw `slug:`/`classList`, no `auto-generated…` prefix, no `- -` bullets.
* Widget: `data-bot="w_..."` snippet → shows default welcome + watermark `Powered by RAGbot` by default; provider can `POST /p/bots/:botId/watermark {enabled:false}` to hide per bot. Session without a challenge succeeds unless the bot's bot-check is on (`403 challenge_required` / `503 challenge_unconfigured` when enforced).
* Live path: set `LLM_PROVIDER=gemini` + key, re-ingest, ask a grounded question → synthesized answer with citations; check the boot line says `llm=gemini-live`.

## 30 Nov 2026 working-tree update

- **P29 contextual and hybrid retrieval.** New HTML ingests preserve the available page title and nearest heading in the stored chunk text. Chat ranks keyword and exact identifier matches alongside vector results and merges the ranked lists per active tenant and bot. Re-ingest older pages to add heading context. They can already enter keyword ranking.
- **P30 Gemini evidence checks.** A successful live draft is checked against its retrieved passages before streaming. Supported draft statements keep citations to the active sources used. Missing or unusable evidence returns the standard no-answer reply. Replays are scoped to the tenant, bot, and visitor session.
- **Handover.** The server modules and their tests now live in five responsibility groups. The API and worker entrypoint paths match the existing Render scripts. [File map](FILEMAP.md)

The text upgrades are locally verified and pending release. Voice Conversation and agentic retrieval and actions are proposed. [Roadmap](ROADMAP_AND_STATUS.md) · [Future scope](FUTURE_RAGBOT_SCOPE.md)
