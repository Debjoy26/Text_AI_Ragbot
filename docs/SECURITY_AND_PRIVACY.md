# Security and Privacy (Draft)

**Status:** Proposed | **Source:** v3 §§1, 7–8, 11, 16–18. Priority: security > privacy/legal > auth/enforcement > cost > UX > speed.

## 1. Roles {#roles}

| Actor | Auth | Can do | Cannot do |
|---|---|---|---|
| Visitor | Short-lived server session (bot+origin-bound) | Read public FAQs, chat within budgets | Supply trusted roles/history/knowledge; see other tenants |
| Client Owner | Google sign-in (verified email) | Manage members, origins, grants; knowledge/settings; view usage; approve FAQs | Change approval/subscription status |
| Client Member | Google sign-in | Knowledge/settings per matrix; review conversations/usage | Manage members/origins/grants (Owner-only) |
| Provider staff | Cloudflare Access (Google or OTP, MFA required, email allowlist 1–3) + provider-only tables | Read-only metadata all tenants; approve/reject/suspend/revoke/restore with reason+confirmation; record offline payment | Change client bot content without explicit scoped/time-limited/revocable logged grant; see content by default |

MFA: enforced on provider Access (`Require mfa`); client MFA not enforceable under Google sign-in — terms require 2SV on the Google account; residual risk disclosed (Accepted). Never expose service-role/Gemini keys to browsers.

### Field ownership (full matrix to be enforced in API + UI)

Provider-without-grant: approval status; subscription plan/dates/limits/status/reason; kill switch/suspend/revoke/restore; origin confirmation at approval. Client Owner-only: members, grants, post-approval origin edits (logged). Owner+Member: knowledge, FAQs, appearance, contact card (grant needed for provider to touch). Billing contact/profile: client-editable, provider metadata-view. Log all changes to contact email, origins, billing contact, members.

## 2. Tenant isolation

Both layers (Accepted, Gate 2): app predicates (server-derived `tenant_id`, fails closed) + RLS on tenant tables via `SET LOCAL` on session pooler. Vector + storage paths filtered by tenant first. Cross-tenant tests mandatory (see TESTING_STRATEGY).

## 3. Abuse controls (§11)

Per-bot origins (**exact hostname match** — substring matching was removed: `evilexample.com` never matches `example.com`; non-browser spoofing still honestly documented as weak), public manifest is fetchable by ID (acceptable: public content only), per-tenant + per-IP/session budgets (msgs, in/out tokens, monthly spend), rate limits (10k-key bounded, `retry-after`), Turnstile bot check **per-bot opt-in** (default off — no challenge issued or verified unless the provider enabled it for that bot; unlimited challenges free; test keys only locally), anomaly alerts + auto-throttle, per-bot kill switch, **global stop-LLM switch** (durable in PG, survives rebuilds), short-lived session tokens (30 s clock-skew leeway), per-env Gemini keys with spend caps + rotation. Retried chats replay via `idempotencyKey` without double-spending budgets.

## 4. Privacy & compliance (no legal conclusions — flag for counsel)

- Regimes: India's DPDP Act (primary), GDPR if EU visitors served, others as applicable. Requirements per regime mapped at implementation; terms/privacy-notice versioning enforced at request time.
- Widget notice: what loads pre-engagement (bundle + manifest exposes IP to CDN) vs post-engagement (chat, Turnstile), consent text at each point (see WIDGET_SPEC).
- Visitor data: minimized conversation logs (retention + access TBD pre-launch, default short), no browser persistence of conversation text without justification, PII redaction/minimization pipeline, no auto-publish.
- Offboarding {#retention}: export (knowledge, FAQs, conversations, usage) → delete → retain audit pseudonymized 12 months (Accepted; emails/IDs hashed on offboarding).
- Subprocessors: Google (Gemini generation/embed + sign-in — paid project: no training use; free quota trains — never prod PII on free), host (Render), DB/storage (Supabase), CDN/WAF/challenge (Cloudflare), email (Brevo). Payments out of scope. Maintain DPA links + data-location notes (Mumbai DB, global Gemini processing unless Vertex residency chosen later).
- Gemini key types: paid-project auth keys via backend proxy, IP-restricted, separate per env; data-use terms per `ai.google.dev/gemini-api/terms` (checked 26 Nov 2026).

## 5. Secrets & ops security

Env-validated at startup (Zod), secret manager per host, rotation runbook (Gemini, pooler, Brevo), MFA on every provider account, secret scanning in CI, separate DB/bucket/auth/keys per env.

## 6. P7 hardening notes (26 Nov 2026)

- CORS is an allowlist (`ALLOWED_WEB_ORIGINS`), not `*`; credentialed browser calls from unknown origins get no ACAO echo. API security headers (`nosniff`, `DENY`, `no-referrer`) on every response.
- Request history handed to any model is asserted to end with the user turn (fail-closed before any LLM call).
- Budgets check-then-consume atomically (single process) / row-atomic upsert (PG); idempotent replays never consume.
- Transaction-mode pooler (`:6543`) is refused at boot — pg-boss/RLS silently break on it.
- In-memory stores are bounded (usage months, audit, rate keys, unanswered, idempotency) with PG as the durable side; the read-model swap is the remaining staging task.

## 30 Nov 2026 security update

The local verifier treats retrieved passages and draft text as untrusted data. The API validates the returned structure, IDs, and quotes and checks that cited sources are still active. Replays are tied to the tenant, bot, and visitor session. Portal and console routes use the configured web-origin allowlist. Public widget routes use their existing request-specific bot and session checks. See the [release security checklist](SECURITY_CHECKLIST.md) for validation scope.

Voice privacy requirements cover microphone permission, browser playback consent, session-bound reply references, transient audio, vendor disclosures, and separate quotas. Agentic requirements cover same-bot retrieval, narrowly scoped server-side credentials, visible confirmation for writes, persistent duplicate protection, and verified external identity for private account actions. These are proposed controls and release gates. [Future scope](FUTURE_RAGBOT_SCOPE.md)
