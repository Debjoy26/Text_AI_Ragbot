-- 008_bot_contact.sql — per-bot escalation contact (handoff target).
-- Set by the client in the portal (owner-only); read by chat when severity
-- triggers a human handoff. Shown to visitors only inside the handoff message.
-- Applied identically everywhere by packages/db runner; never dashboard DDL.

ALTER TABLE bots ADD COLUMN IF NOT EXISTS contact TEXT;
