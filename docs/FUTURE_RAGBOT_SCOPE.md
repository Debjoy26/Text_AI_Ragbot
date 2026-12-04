# Future scope for voice RAGbot and agentic RAG

**Status** Proposed · Updated 30 Nov 2026

The current product is an embeddable text RAGbot. Its local chat pipeline uses contextual chunking, BM25 and vector retrieval, and claim-level verification of live Gemini answers. The last Render check reported `13eb9e5160c7`. The local retrieval and verification changes are pending a release. Record the approved text baseline and its evaluation results before the voice pilot. [Roadmap and release status](ROADMAP_AND_STATUS.md)

The proposed order is **two-way voice → agentic retrieval → visitor-requested actions**. Two-way voice accepts spoken questions and speaks the bot’s answers. Agentic retrieval decides what to search next. Actions let the bot make a change in an external system. Each capability is configurable per bot, with the same widget snippet across sites.

## Voice RAGbot

### Visitor experience and data flow

Voice RAGbot has three visitor experiences: **voice input**, **spoken replies**, and **Voice Conversation**. The client owner can enable input and replies separately. Voice Conversation is available when both are enabled. The transcript, answer text, and clickable citations stay visible in all three experiences.

- **Voice input.** Start with push-to-talk. Show the microphone state, Stop and Cancel controls, and an editable transcript before Send. Stop recording when the widget closes or the visitor cancels.
- **Voice reply.** Offer **Play reply** and a visitor-controlled **Read replies aloud** toggle. The toggle starts off and applies for the current session. If the visitor activates it, play each eligible reply when it is ready. Provide pause, replay, and stop. If the browser blocks playback, leave the Play reply button available. Visitors can hear replies even if microphone permission is denied. [MDN autoplay behavior](https://developer.mozilla.org/en-US/docs/Web/Media/Guides/Autoplay) · Checked 30 Nov 2026.
- **Accessible controls.** Provide keyboard operation, clear control names, and screen-reader status for recording and playback. Text stays available through permission denial, unsupported browsers, provider outages, and muted playback.

### Voice Conversation

The visitor chooses **Start voice conversation**. They hold **Talk** to ask a question or use the equivalent Start and Finish controls. When they finish recording, the widget transcribes and submits the question in the same turn. RAGbot speaks the final eligible reply automatically when the browser permits it. The visitor can tap Talk again for the next turn. The transcript and citations remain visible, with an option to switch to the editable composer if a transcript needs correction.

```text
Start voice conversation → speak → finish recording
Transcribe → submit → grounded answer → speak the reply
```

Voice Conversation uses a turn-based state sequence of listening, transcribing, answering, speaking, and ready. Release the microphone before playing audio. A Cancel or End conversation control stops recording or playback and prevents late replies from playing. If transcription is empty or uncertain, offer Try again or the editable composer. If playback is blocked, show Play reply. Site-enabled actions still use the existing plan for visible review and confirmation.

Typed chat and dictation preserve eligible local FAQ matches. In Voice Conversation, when a spoken answer is expected, send the turn through the authenticated chat path to get a server-issued reply reference. Chat history, moderation, retrieval, verification, and handoff use the same server rules. Speak the final eligible reply after factual claims and citations pass the existing checks. Keep citation links on screen. Local FAQ playback remains a later evaluation under the existing signed-manifest and status-freshness rules.

### Proposed code and contract ownership

| Area | Proposed implementation |
| --- | --- |
| `apps/widget/src/voice/` | Recording, transcript review, media playback, and accessible status. Coordinate capture, automatic submission, playback, and cancellation during a Voice Conversation. Load controls on demand. |
| `apps/server/src/voice/` | Proposed `POST /v/voice/transcribe` validates and transcribes an audio clip. `POST /v/voice/replies/:replyId/audio` takes a short-lived server-issued reply reference and uses the server’s eligible reply as the synthesis input. |
| `apps/server/src/chat/` | Reuse the text chat handler. Include an optional reply reference on eligible final responses for voice-capable clients. Preserve existing JSON and SSE events for other widget clients. |
| `packages/shared` | Zod contracts for independent voice input and output capabilities, transcription, reply references, playback, and safe errors. |
| `packages/speech` | Proposed provider-neutral speech-to-text and text-to-speech adapters. Use deterministic fakes in local development and CI. |
| Portal and console | Portal settings for eligible bots, language, and voice. Console eligibility, usage and separate controls to disable voice features. |

### Dependencies and client setup

1. **Existing stack.** Reuse the widget snippet, Render API, Gemini chat, and active tenant-and-bot knowledge. Approve the text release baseline first. Transcript quality is independent of retrieval quality, so evaluate both before going live.
2. **Speech services.** Two transcription candidates go to a V0 bake-off on identical sample clips (representative accents, noisy audio, domain/product words): **(a)** the existing Gemini key via multimodal audio input — no new credential, tenant BYOK works, but generalist accuracy and model-retirement exposure; **(b)** Google Cloud Speech-to-Text V2 for completed clips — purpose-built (word timings, confidence), per-15s pricing, but needs project billing, quotas, and a least-privilege server identity in each hosted environment. Pick on measured transcript quality + real per-turn cost. Cloud Text-to-Speech remains the spoken-reply candidate. Review the credential method for Render. [Speech-to-Text V2 recognize](https://docs.cloud.google.com/speech-to-text/docs/reference/rest/v2/projects.locations.recognizers/recognize) · [Cloud Text-to-Speech synthesize](https://docs.cloud.google.com/text-to-speech/docs/reference/rest/v1/text/synthesize) · [Cloud TTS authentication](https://docs.cloud.google.com/text-to-speech/docs/authentication) · Checked 30 Nov 2026.
3. **Client setup.** The client owner selects the bot, confirms its registered HTTPS origins, reviews the recording and processing notice, and chooses enabled input and reply modes, supported languages, and a voice. If the site enforces content-security or microphone permissions policies, verify the widget’s network and audio playback paths and microphone access on that site. An iframe installation must also satisfy the parent page’s microphone permissions. [MDN microphone permissions](https://developer.mozilla.org/en-US/docs/Web/API/MediaDevices/getUserMedia) · [MDN recording format detection](https://developer.mozilla.org/en-US/docs/Web/API/MediaRecorder/isTypeSupported_static) · Checked 30 Nov 2026.
4. **Compatibility.** Feature-detect recording types on the browser. Validate a small supported codec and MIME allowlist against the speech provider on representative desktop and mobile browsers. Validate language and voice options for the selected region. Start with the existing snippet on a pilot origin and test its site policies before enabling public use.

### Authorization, data, and operating controls

| Who | What they can authorize |
| --- | --- |
| Provider operator | Set tenant eligibility, speech providers, quotas, and kill switches. See usage and operational metadata. |
| Client owner | Enable eligible voice capabilities on their own bot and configure the notice, language, and voice. Client members follow existing delegated permissions. |
| Visitor | Grant microphone permission, choose playback, or explicitly start and end Voice Conversation. Access transcription and synthesis through their current, short-lived bot session. |
| API service | Derive tenant, bot, origin, and session from verified context. Check bot status, Turnstile where enabled, per-feature eligibility, and rate and cost limits before a speech call. Recheck eligibility before delivering an in-flight result. |

Use distinct input and output budgets for transcription seconds, synthesized text, and concurrent requests. Set byte limits before decoding, validate duration and media type, and cap synthesis size and time. Bind the reply reference to the tenant, bot, origin, session, and expiry. Resolve the approved text server-side, scope deduplication to the same turn and session, and stop playback when the visitor cancels or the widget closes. Keep the verified text available when either speech service fails or exceeds its budget.

Keep raw recordings and generated audio transient. Use private, no-store responses, release audio buffers and browser object URLs promptly, and keep recordings, provider payloads, and credentials out of logs. Apply current chat retention and redaction to submitted transcripts. Persist capability settings and aggregate usage only as needed for enforcement, with server-side tenant predicates and RLS for new tenant-owned Postgres records. [Supabase row-level security](https://supabase.com/docs/guides/database/postgres/row-level-security) · Checked 30 Nov 2026.

Before a paid pilot, confirm provider processing regions, vendor retention, disclosures, cost in INR and USD, and billing alerts. Estimate cost per completed turn from transcription duration, synthesized output, and the existing chat calls. Track latency, interruptions, transcript correction rate, TTS failures, and cost by opted-in bot without collecting transcript or audio content for operational metrics. **Provider rates, region selection, and candidate language quality are unverified as of 30 Nov 2026.**

### Implementation phases and acceptance (plan of record, agreed 30 Nov 2026)

Three modes coexist on one snippet and one backend — phases add modes, never replace them:

| Mode | In | Out | Flag |
| --- | --- | --- | --- |
| M1 text→text | typed | on-screen text + citations (today's bot, always on) | — |
| M2 voice→text | mic → editable transcript → Send | on-screen text + citations, silent | `voice_input` |
| M3 voice→voice | mic → transcript → auto-submit | spoken reply + on-screen text + citations | `voice_conversation` (needs M2 + spoken replies on) |

Spoken replies (Play reply / read-aloud toggle) are the shared output piece M3 needs and M1 can borrow for typed questions.

**Multilingual rule (agreed 30 Nov 2026):** a visitor may speak any language. The pipeline transcribes verbatim in the source language (never force English), retrieves cross-lingually against the bot's knowledge, and replies in the visitor's language with citations. Transcript stays in the original script; translation happens through understanding, not through rewriting the visitor's words. Acceptance: Bengali/Hindi-mixed clips transcribe without language lock; a non-English question grounds in English knowledge and answers in the visitor's language. Embedding cross-lingual quality is verified in the V1.8 pilot, not assumed.

Every phase follows the same skeleton: contracts (`packages/shared`) → fakes (`packages/speech`, zero paid calls in CI) → server slice (routes + auth/eligibility/budgets) → widget slice (UI + fallbacks) → portal/console slice (toggles, usage, kill switch) → DB slice if needed (plain-SQL migration, RLS, tenant predicates) → proof (lint + `tsc` + Vitest + secret-scan, one-origin staging pilot) → owner gate before the next phase.

| Phase | Build | Acceptance |
| --- | --- | --- |
| **V0 Foundation lock** (no voice code) | Freeze text baseline (commit + golden-set hybrid/evidence scores) · cost sheet in INR+USD with 70/90% alerts · decision entries (transcription pick from bake-off below, Render credential method, three-mode flags) · Gate 4 text sign-off. | Baseline recorded in `ROADMAP_AND_STATUS.md`; costs approved; owner sign-off. |
| **V1 M2 voice→text** | Transcribe contracts · `Transcriber` + fake + Google STT V2 → `POST /v/voice/transcribe` (session-bound, budget-first, 20s/2 MiB caps, MIME allowlist) → widget mic + editable transcript → `voice_input` flags + metering → settings migration. | Text chat and FAQ regressions pass. Test mobile and desktop recording, permission denial, cancel, empty or garbled speech, unsupported formats, forged origins, cross-tenant session reuse, budget exhaustion, provider failure, and suspension during a turn. |
| **V2a Spoken output** | Reply-ref + synthesize contracts · `Synthesizer` + fake + Cloud TTS → `replyRef` on verified finals only → `POST /v/voice/replies/:replyId/audio` (signed, expiring, re-checked) → Play/replay/stop + read-aloud toggle → voice/language settings + output metering. | Verify typed-to-spoken turns, pause and stop, blocked autoplay, playback when mic access is denied, expired or foreign reply references, suspended replay, and text fallback. Nothing sensitive in logs. |
| **V2b M3 voice conversation** | Widget turn machine (listen→transcribe→answer→speak→ready) · turn dedupe + cancel propagation, zero new answering logic (chains V1→chat→V2a) → `voice_conversation` flag + usage. | Verify voice-in and voice-out without a separate Send or Play action, multiple turns, barge-in without overlap, cancellation with no late audio, expiry mid-turn, and recovery from transcription or playback failure. Measure p50/p95 from end of speech to audible answer, plus correction rate and cost/turn. |
| **V3 Real-time evaluation** | Evaluate partial transcripts, interruption, and streaming audio after the push-to-talk pilot. Gemini Live is a candidate transport for real-time audio. Keep any website-specific speech behind the server’s existing evidence and tenant gates. | Advance only if the pilot shows a clear latency or usability gain with acceptable costs, reconnect behavior, accessibility, and grounded-answer quality — otherwise V2b stays the product. [Gemini Live API](https://aistudio.google.com/docs/live-api) · Checked 29 Nov 2026. |

The voice pilot includes dictation, spoken replies, and the integrated Voice Conversation flow. Use samples with representative accents, noisy clips, domain vocabulary, and product names. Verify text chat from the same snippet with both voice capabilities turned off. Use independent per-mode flags for rollback; M3 depends on M2 + spoken replies. Text baseline stays green throughout — any phase that breaks it stops.

### V0 cost sheet (checked 30 Nov 2026, paid tiers — free tiers train on data and are rejected)

1 USD ≈ ₹90 est., GST extra. Paid tier assumed throughout (billing-enabled project; free-tier content may be used for model training).

| Leg (per turn) | Price (USD) | ₹ est. | Notes |
| --- | --- | --- | --- |
| STT V2, 20 s clip (candidate B) | $0.016/min → **$0.0053** | **₹0.48** | Per-second rounding, mono single channel. 60 free min/mo sit under V1 (confirm V2 coverage before relying on them); $300 new-customer credit once. |
| Gemini transcribe, 20 s clip (candidate A) | audio in at $0.30/1M tokens | ≈₹0.20–0.30 | Token count per 20 s measured in the bake-off; no separate credential. |
| Question embedding (`gemini-embedding-2`) | $0.20/1M text tokens | negligible (~50 tokens) | Same as today's text path. |
| Chat draft (`gemini-3.5-flash-lite`) | $0.30 in / $2.50 out per 1M | ≈₹0.05–0.10 | ~2k-token prompt + ≤512-token draft, same as today's text path. |
| Evidence verifier (P30, second call) | same model, ≤256 tokens | ≈₹0.03–0.06 | Already paid on today's live text path. |
| TTS reply, ~500 chars Standard/WaveNet | $4/1M chars → **$0.002** | **₹0.18** | 4M chars/mo free. Neural2 $16/1M, Chirp 3 HD $30/1M — Standard/WaveNet is the pilot default. |
| **M2 turn total (STT B + chat)** | **≈$0.006** | **≈₹0.55** | Dominated by the 20 s transcription. |
| **M3 turn total (M2 + Standard TTS)** | **≈$0.008** | **≈₹0.75** | ≈$8 / ~₹720 per 1,000 full voice conversations. |

### V0 transcription bake-off protocol

Same 5 sample clips through both candidates: (1) clear English + product names, (2) Indian-accented English, (3) 3 s background noise, (4) domain terms + codes (e.g. `E-104`), (5) 18–20 s long question near the cap. Score each on: word accuracy vs reference transcript, domain-term accuracy, empty/garbled handling, and measured cost. Confidence/word-timings (B only) count as a tiebreak for the Try-again UX. Winner needs both accuracy parity-or-better and no cost surprise; otherwise single-key simplicity (A) wins ties. Record per-clip transcripts, scores, and the decision in `DECISIONS_AND_OPEN_QUESTIONS.md`. Owner supplies the clips (phone recordings are fine); STT V2 needs a billing-enabled Cloud project before its side can run.

## Portal test bot (test chat)

A **Test chat** panel in the portal Dashboard lets a client try their own bot before installing the snippet: pick the bot, type a question, see the answer with citations and matched sources — the same reply visitors will get. No demo mode; the panel rides the real `/v/session` + `/v/chat` path so the test cannot lie.

| Decision | Rule |
| --- | --- |
| Session origin | Test sessions are minted server-side for the tenant's own bots only (portal origin is not a bot origin). A client can test their bots, never anyone else's. |
| Traffic labeling | Every test turn carries `test:true` on the session: excluded from analytics counts, billed to a separate visible test quota (or unbilled with a rate cap), and never lands in the unanswered review queue. |
| Debug view | Reply + citations + matched sources + the no-answer path, so "why did it say that?" is answerable pre-install. |

Slice (same skeleton as voice phases): portal tab + test-session endpoint + `test` flag threaded through chat/analytics/unanswered; no DB migration (flag on existing rows), no new credentials. Follows V1.5 in build order unless the owner reprioritizes. Acceptance: cross-tenant test session rejected; test traffic absent from analytics/budgets/unanswered; tested answer identical to the same question via the installed snippet.

## Planned client offerings (owner roadmap, 30 Nov 2026)

Five directions, kept separate so each ships and rolls back alone:

1. **Visitor task-performing bot (extends A2 below).** Today's bot answers from knowledge; tomorrow's also *does* — book, track, update — on the client's site when a visitor asks. Same safety shape as tickets: explicit visitor confirmation of a shown payload, server-owned parameters, idempotent submit, receipt + redacted audit. Starts with one action type per pilot (A2 tickets first), then generalizes the action registry. New action types need their own data contract, approval rules, and acceptance criteria — never a generic "do anything" tool.
2. **Portal test bot (already specified above).** Client tests the bot in-portal before launch. No duplicate spec — see "Portal test bot (test chat)".
3. **Install verification.** After the client pastes the snippet, the portal must show installed/not-installed per bot — not take their word for it. Widget heartbeats on boot (existing `/m/:botId/status`-style ping, bot-bound, rate-limited); portal reads last-seen per bot and shows green/grey with "last seen" time. No heartbeat for 7 days + active subscription ⇒ flag for provider follow-up. Privacy: heartbeat carries bot id + timestamp only, never visitor data.
4. **Portal assistant (meta-bot).** A separate agentic helper *inside* the client portal that does the client's own chores on request: "ingest my sitemap", "show unanswered this week", "publish the approved FAQs", "which pages lack coverage?". Same RAG core over portal-visible data, plus a scoped action set bound to the signed-in client's tenant (never cross-tenant, owner-only for mutating actions, every action confirmed + audited). It answers from docs + the client's live data; it never touches visitor sessions.
5. **Sector bots.** Beyond the blank bot that learns purely from client knowledge: pre-tuned bots per sector (healthcare, real-estate, education, …) that ship with sector vocabulary, typical questions, and guardrails (e.g. no-diagnosis rules for health), onto which the client adds their own knowledge. Client asks for a bot *type*, not just a bot. Sector packs are versioned data + policy overlays, not separate codebases or models — one engine, many packs. Medical/legal packs need compliance review before any pilot.

Order of attack: test bot + install verification first (they de-risk every launch), then sector packs, then the portal assistant, then general visitor tasks — each behind its own flag, each proven on one pilot before wide enablement.

## Agentic RAG and visitor actions

### How the patterns compare

These patterns operate at different points in the pipeline. Voice can use any of them through the existing chat path.

| Pattern | What it changes | Fit for RAGbot |
| --- | --- | --- |
| Basic vector RAG | Embeds the question and retrieves passages by semantic similarity. | Useful as the evaluation baseline. Exact names, codes, and identifiers benefit from keyword retrieval. |
| Hybrid RAG | Combines keyword and vector rankings. | **Local baseline.** Retain BM25, vector similarity, and rank fusion so it works across site types. [Hybrid ranking](https://learn.microsoft.com/en-us/azure/search/hybrid-search-ranking) |
| Contextual chunking | Carries page title and section context into the indexed passage. | **Local baseline.** Keep title and heading context for URL ingestion. Anthropic’s broader contextual retrieval approach can also generate context for individual chunks. [Contextual retrieval](https://www.anthropic.com/research/contextual-retrieval) |
| Reranking | Scores the first set of passages again against the original question. | Evaluate if the right evidence is already retrieved and often ranked too low. Keep model latency, cost, and gain in the same benchmark. |
| Corrective retrieval and evidence verification | Corrective retrieval tries to fix weak search results. Evidence verification checks whether the drafted claims are supported by retrieved passages. | **Local claim verification is in place.** A bounded retry can recover missing evidence. Self-RAG is a trained retrieve-and-reflect approach for comparison. [Self-RAG paper](https://proceedings.iclr.cc/paper_files/paper/2024/file/25f7be9694d7b32d5cc670927b8091e1-Paper-Conference.pdf) |
| Agentic RAG | Uses the question and interim results to decide whether to split, rephrase, or repeat a search. | **Proposed.** Keep the initial hybrid search and let the model propose a targeted follow-up for gaps in multi-part questions. [LangGraph retrieval agent](https://docs.langchain.com/oss/python/langgraph/agentic-rag) |
| GraphRAG | Indexes entities and relationships to support relationship queries and collection-wide summaries. | Defer unless evaluation shows frequent cross-document relationship questions and a graph pilot justifies maintaining tenant-specific indexes. [Microsoft GraphRAG](https://microsoft.github.io/graphrag/) |

Comparison sources checked 29 Nov 2026. Use the existing site matrix and a representative question set to compare baseline hybrid RAG with hybrid plus one retry. Evaluate reranking as a separate variant where top results are the problem. Keep the same tenant-scoped corpus and verifier for each run. Measure evidence recall, fully supported answers, appropriate abstention, p95 latency, and incremental cost. Include simple questions, exact identifiers, multi-part questions, missing evidence, and injected instructions in source documents.

### A1 Bounded agentic retrieval

Add the planner in `apps/server/src/chat/` and reuse the retriever in `apps/server/src/knowledge/`. Keep planner inputs and structured output in `packages/shared`. The server starts with the existing hybrid search. For an eligible request with partial evidence, Gemini can propose one search query for a missing part. The server validates it, searches the same active tenant-and-bot corpus, merges and deduplicates results, and calls the existing draft and claim-verification path. If evidence remains thin, return a supported partial answer, ask a clarifying question, or use the existing no-answer response.

Begin with one extra retrieval round, an explicit time and cost limit, and a per-bot feature flag. The server derives the tenant and bot from the visitor session. Retrieved text supplies evidence, Gemini proposes query text, and the server owns every parameter that affects authorization, source selection, and spending. A1 uses the existing read-only retrieval interface over approved knowledge. If the planner fails or times out, continue with the initial evidence and the existing verification or abstention path. Pass regression tests for text and voice, cross-tenant retrieval, and suspended replay. Prove gains over the baseline on the pilot corpus before wider enablement.

### A2 Site-enabled support tickets

Start with a single proposed `create_support_ticket` action. The site owner enables it for a specific bot and configures a supported help-desk integration. Define ticket fields and the action proposal, confirmation, and receipt schemas in `packages/shared`. Put execution policy and connector adapters in `apps/server/src/actions/`. Keep the widget generic so a site owner can use the same install snippet with or without a connector. [Gemini function calling](https://aistudio.google.com/docs/function-calling) · Checked 29 Nov 2026.

1. A visitor explicitly asks to open a ticket. The bot collects the connector’s required fields and shows a review card with the exact payload. The visitor confirms in the widget, including when the request began by voice.
2. The API binds the proposal to the tenant, bot, origin, visitor session, canonical payload, connector configuration version, and expiry. At confirmation, it rechecks permission, subscription, connector status, quotas, and payload. The visitor sees a new preview if the payload or destination changes.
3. The server submits once, using a stable upstream idempotency key where supported. It records a redacted audit event and returns the ticket reference after confirmed success. An ambiguous timeout enters reconciliation before any resend. Sites with no connector, or requests that fail eligibility, use the existing support contact path.

### Dependencies and client setup

| Capability | Dependencies and approvals |
| --- | --- |
| **A1 Agentic retrieval** | Approved text baseline, active bot knowledge, existing hybrid search and verifier, and a Gemini configuration that supports validated structured planner output. The client owner selects the bot, confirms its sources and pilot budget, supplies representative questions, and enables the feature where eligible. No help-desk account is needed for retrieval. |
| **A2 Support tickets** | A supported help-desk account with a sandbox, a scoped credential or approved OAuth consent flow, and a stable target queue or project. The client owner identifies the support team, required fields, permitted data, and fallback contact, reviews the visitor notice, and enables the connector for a specific bot after sandbox acceptance. |
| **Hosting and secrets** | Use the existing Render API, Supabase Postgres, and tenant audit stack. The operator configures credentials and separate staging and production destinations, reviews outbound egress, agrees rate and cost caps, and sets circuit breakers and alerts. Secrets stay in environment secret stores or encrypted tenant configuration. |

Confirm the connector’s scopes, charging and rate policies, idempotency and status lookup, retention, processing region, and revocation behavior before selecting a vendor. If an API cannot reconcile an ambiguous submission, leave it for operator review and suppress automatic resubmission. Supplier selection, rates, and data-handling terms are **unverified as of 30 Nov 2026**.

### Authorization and visitor identity

| Who | What they can authorize |
| --- | --- |
| Provider operator | Approve feature eligibility and supported connector types, set global limits, and disable features. Access to client content follows existing grant rules. |
| Client owner | Enable agentic retrieval and configure or revoke an approved connector for their own bot. Manage the destination and disclosures. Members use existing delegated permissions for review and cannot approve credentials or enable actions. |
| Visitor | Ask questions with the bot’s origin-bound session. Explicitly confirm a displayed action before submitting. An anonymous session can submit a low-risk support request only when the client allows it. |
| API and connector identity | Resolve the tenant, bot, action type, and configured destination from trusted server state. Enforce the tenant’s policy and call the service with narrowly scoped, revocable credentials. |

Actions involving private records or changes to an existing account, order, or appointment need a separate, verified end-user identity and resource-level authorization from the external system. Treat widget session details, a claimed email, and voice transcripts as inputs to the identity flow. Verify the visitor’s authority separately before execution. A later action needs its own data contract, approval rules, and acceptance criteria.

### Action structure, persistence, and failures

Use a server-controlled registry of supported action types and destinations. Retrieved passages, visitor text, and model output are untrusted data. The model can propose fields. The server validates them against the connector’s schema, chooses the tenant’s configured vendor endpoint and project, and enforces an approved outbound route, source-independent authorization, timeouts, response validation, and sanitized errors. Keep arbitrary HTTP calls and model-supplied destinations outside the action interface.

Plan for tenant-scoped connector configuration, expiring proposals, durable execution state, and redacted receipts and audit entries. Bind persistent records to server-derived tenant and bot IDs, keep them behind the API, and protect tenant rows with app predicates and RLS. Apply any new schema through the repo migration runner. Use an atomic claim on the confirmed proposal to protect against concurrent clicks, restarts, and worker retries. Validate live bot, action and connector status before a deferred attempt. Store only fields needed for execution and reconciliation, with expiry and documented retention. [Supabase RLS](https://supabase.com/docs/guides/database/postgres/row-level-security) · [Supabase Data API security](https://supabase.com/docs/guides/api/securing-your-api) · Checked 30 Nov 2026.

Track proposed, confirmed, submitted, succeeded, failed, and outcome-unknown states. Show the visitor a truthful result and offer the support contact when the action is unavailable. Monitor planner time and cost, action volume, duplicate suppression, errors and reconciliation backlog. Use separate kill switches for retrieval and external actions, and disable unused credentials when a client disconnects or offboards.

### Acceptance and rollout

- **A1.** Compare hybrid retrieval and verification with and without the bounded retry. Test cross-tenant and suspended replay, stale or inactive sources, injection in retrieved text, timeout, budget exhaustion, and text and voice regressions. Watch the extra Gemini calls and latency per eligible turn.
- **A2.** Exercise a deterministic connector in CI, then a vendor sandbox with synthetic ticket data. Test missing permission, unconfirmed or altered payloads, revoked connector, suspension between confirmation and execution, cross-tenant records and receipts, duplicate clicks, concurrency, process restart, quota rejection, timeout and reconciliation. Verify tickets and credentials cannot leak through logs, errors, or an unapproved integration.

## Release gates

Approve the plan and record the baseline first. Deliver V1 and V2 behind opt-in controls, then A1 as a read-only pilot, then A2 in a connector sandbox before allowing visitor-facing writes. V3 is a separate voice evaluation after the push-to-talk pilot. Confirm provider credentials, disclosures, processing regions, and costs before live tests. Run lint, type checks, tests, and secret scan at each code phase, including tenant isolation, storage where applicable, and suspended replay. Verify the text path on every phase. Document rollback and re-enablement, including how to reconcile pending actions. Render rollout, hosted migrations if required, and paid-provider tests follow the owner approval gates in [AGENTS.md](../AGENTS.md).
