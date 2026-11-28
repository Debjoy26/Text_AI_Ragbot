-- 009_bot_config.sql — P4: durable website config, branding gates, watermark.
-- Memory was the read model; PG becomes durable so Render rebuilds/cold starts
-- no longer wipe client customization. Applied identically everywhere by packages/db
-- runner; never dashboard DDL.

CREATE TABLE IF NOT EXISTS website_configs (
  bot_id UUID PRIMARY KEY REFERENCES bots(bot_id) ON DELETE CASCADE,
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  display_name TEXT,
  welcome_message TEXT,
  brand_color TEXT,
  tone TEXT CHECK (tone IS NULL OR tone IN ('friendly','professional','concise')),
  instructions TEXT,
  placement TEXT CHECK (placement IS NULL OR placement IN ('bottom-right','bottom-left')),
  starters_enabled BOOLEAN,
  visibility BOOLEAN,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS branding_allowed (
  bot_id UUID PRIMARY KEY REFERENCES bots(bot_id) ON DELETE CASCADE,
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS watermark_global (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  text TEXT NOT NULL DEFAULT 'Powered by RAGbot',
  link TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
INSERT INTO watermark_global (id, text, link) VALUES (1, 'Powered by RAGbot', NULL)
ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS watermark_override (
  bot_id UUID PRIMARY KEY REFERENCES bots(bot_id) ON DELETE CASCADE,
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE website_configs ENABLE ROW LEVEL SECURITY;
ALTER TABLE branding_allowed ENABLE ROW LEVEL SECURITY;
ALTER TABLE watermark_global ENABLE ROW LEVEL SECURITY;
ALTER TABLE watermark_override ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS website_config_isolation ON website_configs;
CREATE POLICY website_config_isolation ON website_configs
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', TRUE), '')::UUID);

DROP POLICY IF EXISTS branding_isolation ON branding_allowed;
CREATE POLICY branding_isolation ON branding_allowed
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', TRUE), '')::UUID);

DROP POLICY IF EXISTS watermark_global_read ON watermark_global;
CREATE POLICY watermark_global_read ON watermark_global FOR SELECT USING (true);

DROP POLICY IF EXISTS watermark_override_isolation ON watermark_override;
CREATE POLICY watermark_override_isolation ON watermark_override
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', TRUE), '')::UUID);
