-- 012_bot_challenge.sql — per-bot Turnstile bot-check gate.
-- NULL/false (default): sessions skip the challenge (rate limits + origin
-- binding + budgets still apply). TRUE: /v/session enforces Turnstile.
-- Provider-owned; the client portal shows it read-only.
-- Applied identically everywhere by packages/db runner; never dashboard DDL.

ALTER TABLE website_configs ADD COLUMN IF NOT EXISTS challenge_required BOOLEAN;
