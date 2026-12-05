-- 013_voice.sql — V1.7 per-bot voice flags + per-second usage counters.
-- voice_settings is the durable mirror of the in-memory per-bot voice map;
-- hydrate restores it on boot (absence = closed, fail safe). voice_usage_monthly
-- is the durable per-second ledger; the console usage panel reads the memory
-- audit window, PG stays the billing source of truth.
-- Applied identically everywhere by packages/db runner; never dashboard DDL.

CREATE TABLE IF NOT EXISTS voice_settings (
  bot_id UUID PRIMARY KEY REFERENCES bots(bot_id) ON DELETE CASCADE,
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  allowed BOOLEAN NOT NULL DEFAULT FALSE,
  input BOOLEAN NOT NULL DEFAULT FALSE,
  language TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS voice_usage_monthly (
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  bot_id UUID NOT NULL REFERENCES bots(bot_id) ON DELETE CASCADE,
  month TEXT NOT NULL CHECK (month ~ '^[0-9]{4}-[0-9]{2}$'),
  clips INTEGER NOT NULL DEFAULT 0,
  input_seconds INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, bot_id, month)
);

ALTER TABLE voice_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE voice_usage_monthly ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS voice_settings_isolation ON voice_settings;
CREATE POLICY voice_settings_isolation ON voice_settings
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', TRUE), '')::UUID);

DROP POLICY IF EXISTS voice_usage_isolation ON voice_usage_monthly;
CREATE POLICY voice_usage_isolation ON voice_usage_monthly
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', TRUE), '')::UUID);
