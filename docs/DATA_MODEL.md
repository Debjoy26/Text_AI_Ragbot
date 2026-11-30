# Data Model (Draft — entities only; SQL lives in `packages/db/migrations`)

**Status:** Implemented 001–004 (runner-tested; live-DB run staging-gated) | **Source:** v3 §§5, 7–9, 13; embedding pin Gate 1; isolation Gate 2.

Conventions: `tenant_id` (bot/account scope) on every tenant row; server sets it, never trusts client; RLS + app predicates; UTC timestamps; soft state via `status`, not deletes (except offboarding hard-delete); audit every mutation in §9/§7 areas.

## Entities (migrations 001–004)

Foundations (001): `tenants`, `bots` (`public_widget_id`, status), `audit_log` (append-only).

- **accounts** — client business. Nullable profile fields (org name/industry/URLs/country/TZ/logo/brand; billing contact name/email/phone/address/tax_no — flag tax/address for legal; contact card). **Not null:** `primary_email` (Google-verified), `terms_version`, `terms_accepted_at` (null ⇒ block activation, flag for legal). Owner: client edits profile; provider metadata-view.
- **users** — `account_id`, `google_sub`, `email` (required), `name/phone` nullable, `role` (Owner/Member; schema-ready for more), `last_sign_in_at`. Owner-only member management.
- **service_requests** — intended use, expected traffic, planned sources, requested plan. `status`: pending/approved/rejected.
- **bots** — one per subscription: `public_widget_id` (post-approval only, reuse on restore; rotate on leak/request), `name/greeting/languages/tone/appearance/contact_card/no_answer/handoff` (nullable with safe defaults; null contact ⇒ no recommendation), `approval_status`, `allowed_origins[]` (≥1 required to serve; provider confirms at approval), `status`: pending/active/suspended/revoked/expired, `contact` (008: client-owned handoff contact, suggested to visitors only on severity), `created_at` (console sorts newest-first; hydrated from PG, epoch fallback for pre-column rows).
- **subscriptions** — `bot_id`, `plan`, `status`, `start_at/end_at`, `limits {msgs, tokens_in, tokens_out, spend_inr}`, `payment_ref` (invoice no. only), `history[]`. No grace period. Every change: reason + actor + audit.
- **documents / chunks** — Path A. `source_type` (pdf/url/text), `uri`, `status` (pending/active/failed), `embedding_model`, `chunk_index`, `embedding vector(768)` (HNSW), `token_count`. Failed never replaces active; replacement atomic.
- **faqs** — Path B. `question/answer`, `disclosure_confirmed_at/by`, `status`, `manifest_version`. No vectors.
- **manifests** (004) — immutable published versions: one row per (`bot_id`, `version`), `faqs` JSONB, `signature`; never updated. Tombstone = status token, not a row.
- **conversations / messages** (004) — `visitor_key`, open/closed; messages carry role, PII-redacted content, tokens, `citations` JSONB. Retention-windowed; never auto-published.
- **usage_monthly** (004) — PK (`tenant_id`, `bot_id`, month `YYYY-MM`); the budget authority the server updates transactionally while serving.
- **tenant_api_keys** (007) — per-tenant Gemini keys: `mode` platform|managed|byok; AES-256-GCM `key_ciphertext/iv/tag` under `KEY_ENCRYPTION_KEY` + non-reversible `key_fingerprint`; revert = platform row (no DELETE, stays in-ledger). Platform = no row. Billable paths fail closed (503) on undecryptable rows.
- **outbox** (004) — `email/purge/notice` jobs (pending/sent/failed + attempts). pg-boss creates its own tables at runtime.
- **unanswered_queue** — candidate Q/A for client approval; never auto-publishes. **Not yet migrated (Open):** fold into `messages` with an `unanswered` flag or add table in a future migration.
- **website_configs** (`009`, +`challengeRequired` in `012`) - per-bot display name, welcome, brand color, tone, instructions, placement, starters/visibility toggles, and the provider-owned bot check. Merged: defaults <- provider-global <- per-bot. Hydrated on boot; mirrored on every write.
- **global_flags** (`011`) - platform safety switches that must survive rebuilds (today: `llm_stopped`); read on boot, written on stop/resume.
- Accounts + bots carry `createdAt` (hydrated from PG, epoch fallback for pre-column rows); the console sorts both lists newest-first.
- **grants** — provider access: `scope`, `expires_at`, `revoked_at`, `reason`; metadata-default-deny enforced here.
- **audit_log** — actor, action, entity, before/after, reason; 12-month retention; pseudonymize on offboarding (Accepted).
- **jobs/outbox** — pg-boss state + email queue + purge queue.

## Nullability rule

Any nullable profile/config field must render, validate, and pass approval-flow tests when null. First candidates to require later: `organization.name`, `billing_contact.email`, `bot.name/greeting/languages`. Schema designed so requiring them is a constraint change, not a rewrite (Status: Proposed).

## 30 Nov 2026 working-tree update

The repository contains migrations `001–012`. Those numbers describe the files in the repo. Use the hosted migration ledger to establish what has been applied in a specific environment. [Migration file map](FILEMAP.md) · [Staging checklist](STAGING_CHECKLIST.md)

P29 stores page and heading context in the existing chunk text for new HTML ingests, while retaining 768-dimensional embeddings. P30 verifies against retrieved passages and returns existing source IDs as citations. The local changes add no migration. Proposed voice settings and aggregate usage, connector configuration, expiring proposals, execution state, and receipts are conceptual. Their persistence, retention, and tenant policies require review before schema work. [Future scope](FUTURE_RAGBOT_SCOPE.md)
