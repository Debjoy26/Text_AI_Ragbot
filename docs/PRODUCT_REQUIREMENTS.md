# Product Requirements (Draft)

**Status:** Proposed | **Source:** Master prompt v3 §§2, 6–17. Open items per §5; Gate 2 pins apply.

## 1. Users

- **Visitor:** anonymous site user. Gets short-lived server session; cannot supply trusted prompts/knowledge/roles/history; sees only publicly approved knowledge.
- **Client Owner / Member:** Google-sign-in only at MVP (no passwords). Owner manages members, origins, grants; members manage knowledge/settings per role matrix. See [SECURITY_AND_PRIVACY.md](SECURITY_AND_PRIVACY.md#roles).
- **Provider staff (1–3):** allowlisted Google emails via Cloudflare Access; metadata-visible by default; private content only under scoped, time-limited, revocable, logged client grant.

## 2. Lifecycle (end to end, §6)

1. Client Google-signs-in, submits service request (intended use, traffic, sources, plan, accepts terms + privacy-notice version/date incl. 2SV requirement).
2. Account + service stay **pending** until review.
3. Provider approves/rejects → email notice (Brevo).
4. Approval provisions bot, isolated data space, config, subscription (plan/status/dates/limits).
5. Client adds knowledge (Path A) + authors/approves FAQs (Path B), sets allowed origins, appearance, contact card.
6. System mints **public widget ID** (post-approval only) + install snippet.
7. Client pastes snippet. 8. Visitors chat. 9. Client reviews unanswered questions, authors/approves answers. 10. Answers go live only via Path A (validated + indexed + atomic activation) or Path B (validated + versioned manifest republish) — never auto-published. 11. Provider manages subscription after offline payment (plan/dates/limits/status + reason, audit-logged; suspend/revoke need confirmation). 12. Server enforces expiry/suspension/revocation on every request; manifest tombstone + CDN purge; stale tabs fail closed after status expiry. 13. Offboarding: export → delete → retain per [SECURITY_AND_PRIVACY.md](SECURITY_AND_PRIVACY.md#retention).

## 3. Client profile (§8) — all nullable except Google-verified email

Organization (name, industry, URLs, country/TZ, logo, brand color) · Billing contact — offline invoicing only, **no payment data** (name/email/phone/address/tax no. — flag tax/address for legal review) · Users (name/phone/role/last-sign-in; email required) · Service request fields · Bot config (name, greeting, languages, tone, appearance, contact card, no-answer/handoff message — safe defaults when null; **null contact card ⇒ bot must not recommend contact**).

- **Not nullable:** allowed-origin list (≥1 before serving; provider confirms domain at approval; automated DNS verification deferred) and subscription record (plan/status/dates once provisioned).
- No feature may fail/block/render wrong on null. Log changes to contact email, origins, billing contact, members.

## 4. Subscription — manual billing (§9)

One record/bot: plan, status, start/end, limits (msgs/tokens/spend), optional payment-reference note (e.g. invoice no.). **No grace period** — bot stops at end date. Reminders default **7 d + 1 d** (configurable) to client + provider; dashboard lists expiring soon. Every change needs a reason + audit entry. Enforcement is **request-time authoritative**; scheduled job handles notices/state/manifest publish. Plan budgets cap Gemini exposure per tenant.

## 5. Knowledge & chatbot (§§13/15)

- **Path A (RAG):** upload/fetch → validate → ingest → chunk → embed (`emb-2 @768`) → index → active only after success; failures never replace active set; replacement atomic. Text PDFs only at MVP (scanned rejected with clear message — Status: Accepted, avoids OCR native binary). URL fetch hardened: SSRF/internal-network/redirect/DNS-rebinding/size guards + Gate 2 egress question (host network controls or egress proxy — Status: Open, documented in TECH_DECISION).
- **Path B (FAQ manifest):** client authors/approves → public-disclosure confirm → length/content/PII-secret screen → versioned publish. No vector indexing, but audit-logged + revocable.
- Precedence: confident local FAQ hit answers locally; else RAG backend. Citations validated against retrieved IDs. Visitor input + retrieved docs + model output treated as untrusted (prompt-injection defenses). Moderation = Gemini safety settings (thresholds set, default Off on v2.5/3 — must set explicitly) **plus** app-layer PII/secret screen, rate limits, budgets, idempotency, safe errors, no-answer/handoff flow. Never auto-publish visitor Q/A as knowledge.
- Vector spec: pgvector HNSW, `vector(768)`, tenant-filtered queries first; re-index plan on model change (full re-embed; cost ≈ initial index — $5/100-tenant corpus std).

## 6. Widget behavior (§§10–12) — detail in [WIDGET_SPEC.md](WIDGET_SPEC.md)

Install snippet (versioned bundle + public ID, no secrets) · Shadow-DOM isolation (Accepted; iframe only if strict isolation proven needed) · states: loading/ready/error/offline/minimized/expanded/service-unavailable · WCAG 2.1 AA target · versioned immutable paths + movable channel (`/v1/widget.js`) + rollback via channel repoint · removing snippet removes bot immediately · privacy: bundle+manifest fetch exposes visitor IP to CDN; Turnstile is a subprocessor (only engaged where the provider enabled the per-bot bot check); specify pre-engagement vs post-engagement loads + notice text.

Local FAQ cache: init loads versioned signed manifest (public content only) → deterministic matcher → confident hit answers with **no chat/token/LLM call**; else token + SSE API path. Every cached answer requires fresh valid **short-lived status token/endpoint** (≤15 min staleness — Accepted); fail closed past expiry; tombstone + purge on suspend/expire/revoke; residual stale-tab window stated honestly.

## 7. Intent-based support recommendation (§14)

Configurable deterministic rules first; server-side AI classification only if needed. Show contact recommendation only; never claim a person was contacted without integration proof; null contact card ⇒ no recommendation. Analysis minimal + transparent.

## 8. Non-functional

- Availability: always-on web + worker (free-sleep tiers rejected — Status: Accepted).
- Latency: Mumbai DB + Singapore app; measure p50/p99 India at staging load check.
- Budgets: per-tenant + per-IP/session limits; anomaly alerts + auto-throttle; per-bot kill switch; **global stop-LLM switch**.
- Accessibility: WCAG 2.1 AA target, tested in Playwright + manual.
- Currency: INR; ceiling set by owner post-Gate 2.

## 9. Out of MVP (deferred)

CMS wrappers (e.g. WordPress plugin), preview mode, email/password auth, grace period, PITR (until ~100 tenants), error tracker (logs first), OCR/scanned PDFs, automated domain verification, self-service signup.

## 30 Nov 2026 scope update

The product remains a site-independent text widget and serves each bot from its approved knowledge. The working tree adds contextual chunking, hybrid retrieval, and live-draft evidence checks. The earlier text-PDF requirement describes the original MVP. The implementation now has a configured OCR path for scanned PDFs. [Implemented features](IMPLEMENTED_FEATURES.md)

The proposed next release scope starts with dictation, spoken replies, and a dedicated Voice Conversation mode. A later phase pilots bounded agentic retrieval, then site-enabled support tickets with visitor confirmation. Each capability is scoped per bot. Provider requirements and acceptance criteria are in the [future scope plan](FUTURE_RAGBOT_SCOPE.md).
