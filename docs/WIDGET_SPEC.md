# Widget Spec (Draft)

**Status:** Proposed | **Source:** v3 §§10–12. Isolation: Shadow DOM Accepted; max staleness 15 min Accepted.

## 1. Snippet + bundle

```html
<script src="https://cdn.<domain>/v1/widget.js" data-bot="BOT_PUBLIC_ID" defer></script>
<!-- production bot-check only: <script ... data-bot="BOT_PUBLIC_ID" data-challenge="TURNSTILE_TOKEN"> injected after solving (portal Install Step 2b) -->
```

Versioned immutable: `/v1.2.3/widget.js` (1-yr immutable). Movable channel `/v1/widget.js` → latest vetted (short cache + purge on release). Install instructions issued post-approval only. Removing snippet removes bot immediately. No secrets/keys/prompts/private data in bundle. Size budget set at implementation (target ≤80 KB gzip, Status: Open). Browser support + CSP + cross-origin documented in portal install guide.

### 1a. Builder compatibility (confirmed 30 Nov 2026)

One plain `<script>` before `</body>` — builder-agnostic by design (Shadow-DOM isolation, no build step, no plugin).

| Builder | Where the tag goes | Note |
| --- | --- | --- |
| WordPress | Custom HTML block (footer), Customizer/footer plugin, or Elementor HTML widget | No restrictions |
| Shopify | `theme.liquid` before `</body>` (Themes → Edit code) | No restrictions |
| Wix | Settings → Custom Code → Body-end, all pages | No restrictions |
| Webflow | Settings → Custom Code → Before `</body>` | Paid plan required for custom code |
| Framer | Site Settings → Custom Code → body end | Paid plan required for custom code |
| Squarespace | Code Injection → Footer | Paid plan required for custom code |
| Plain HTML / other | Before `</body>` | — |

Rules: one bot per site (never paste site A's snippet into site B); strict custom CSPs must allow `script-src cdn.<domain>` + `connect-src api.<domain>` (defaults pass); no bubble → check snippet placement, then Origins tab, then subscription.

## 2. Isolation (Accepted: Shadow DOM)

Shadow DOM for style/DOM isolation at MVP (lower a11y/tooling cost than iframe). Compare recorded Gate 2: iframe wins only if strict host-CSS/JS isolation or `frame-ancestors` sandboxing required. CSP: host must allow `script-src cdn.<domain>`, `connect-src api.<domain>`, `frame-src` none at MVP; document `frame-ancestors` guidance if iframe adopted later. Accessibility: WCAG 2.1 AA — focus trap, Esc close, keyboard nav, aria-live for answers, contrast, reduced-motion.

## 3. States

loading → ready ⇄ expanded/minimized; error (retry), offline (queue nothing, show notice), service-unavailable (suspended/expired/revoked or status invalid).

## 4. Manifest + matcher (Path B local answers)

- `GET https://cdn.<domain>/m/<BOT_ID>/manifest.<ver>.json` — `{version, published_at, faqs: [{id, q, a, contact?}], signature}` — public approved content only, long cache (immutable per version).
- Deterministic matcher default (normalized token-overlap/Jaccard + threshold, Status: Proposed; alternatives — tiny WASM embedding, backend classify — deferred). Thresholds + max entries + refresh recorded here at implementation; never cache unreviewed model output. Session creation is per-bot gated: no Turnstile unless the provider enabled `challengeRequired` for that bot (`403 challenge_required` / `503 challenge_unconfigured` when enforced); per-bot enforcement means no per-client dashboard work.
- Confident hit ⇒ render locally, **no `/v/chat`, no token, no LLM**. Else token + SSE path.
- Manifest unloadable ⇒ safe fallback to API path (never block chat); API path itself still status-gated.

## 5. Expiry / revocation (fail-closed wins over offline)

- `GET .../status` (or short-lived signed status token): `{bot, status, valid_until, manifest_min_version, signature}` — short cache (`max-age=60`), re-checked every ≤15 min and each page load.
- Every cached answer requires fresh valid status; past `valid_until` or unreachable ⇒ `service-unavailable`, never extend validity offline.
- Suspend/expire/revoke ⇒ server publishes **tombstone** (`status ≠ active`) + Cloudflare single-file purge (Instant Purge). Residual window: stale tab may answer until next check (≤15 min) — stated honestly in client docs.

## 5b. Severity escalation (handoff to human)

- The server studies the session conversation: explicit handoff requests ("human", "call me", "urgent", …) hand off immediately; frustration language and repeated no-answers accumulate a per-session score — score ≥ 2 hands off; a grounded answer resets the score.
- Handoff replies name the client's configured contact (`POST /c/bots/:botId/contact`, owner-only; `null` ⇒ generic "contact the site owner" message). The contact is client-published info, shown to visitors only inside the handoff. No model call, no budget consumed, citations empty. Escalations land in the unanswered queue with `reason: escalation` for client review.

## 5b. Severity handoff (human hand-over)

The server studies the session conversation. An explicit handoff request hands off immediately; frustration language and repeated no-answers accumulate a per-session score (threshold 2); a grounded answer resets it.
A handoff reply names the client-configured per-bot contact, e.g. a name, email, or phone number set by the client in the portal, and is logged to the unanswered queue with an escalation flag for client review.
Handoff replies spend no budget and carry no citations. Without a configured contact the message falls back to a generic ask-the-site-owner note. The contact is client-published info shown to visitors only inside the handoff.
## 6. Privacy notice points

Pre-engagement loads (bundle + manifest) expose visitor IP to CDN — notice: "Loading the chat icon may share your IP with our CDN." Post-engagement (open/chat) adds API + Turnstile — notice + minimal consent before first message. Turnstile named as subprocessor. No conversation text persisted in browser storage without explicit justification (default: none).

## 7. Implementation status (P5, Verified 26 Nov 2026)

- Bundle: `apps/widget` esbuild IIFE `dist/widget.js` (69.9 KB minified, no runtime deps). Snippet: `<script src="…/widget.js" data-bot data-cdn data-api data-challenge>`. Versioned immutable paths + channel repoint land with static hosting (staging).
- UI: Shadow-DOM `createWidgetUI` — all 7 states, aria-live answers, labelled controls, Esc minimize, visible focus, reduced-motion. API client validates manifest/status via shared Zod schemas. `online`/`offline` events post honest notices (cached answers may be stale offline; status refreshes on reconnect).
- Matcher 0.55 / ambiguity 0.08; status recheck every 15 min (`STATUS_TTL_SECONDS`); local answers render contact card when present; Turnstile: test token locally (per-bot gate off by default), dynamic-challenge snippet + named session/user errors (`challenge_required`, `challenge_unconfigured`, `not_found`) when enforced.

## 30 Nov 2026 scope update

The existing widget delivers text answers, citations, suggestions, and eligible local FAQ replies. The P29/P30 text changes continue to use the existing chat payload. Preserve the current snippet, session gating, FAQ status checks, and text experience in future phases.

The voice proposal describes three visitor paths: dictation into the editable composer, spoken replies to a question, and a Voice Conversation turn that submits after recording and plays the grounded reply when the browser permits it. Text and citations stay visible. A later site-enabled action would show an explicit confirmation card before submission. These are future widget behaviors. [Voice and agentic plans](FUTURE_RAGBOT_SCOPE.md)
