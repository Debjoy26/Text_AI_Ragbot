-- 010_global_appearance.sql — provider-wide appearance defaults for every bot.
-- Client per-bot config (009 website_configs) overrides these when present.
-- A single global row (id = 1), edited only by the provider. Applied identically
-- everywhere by packages/db runner; never dashboard DDL.

CREATE TABLE IF NOT EXISTS global_appearance (
  id INTEGER PRIMARY KEY CHECK (id = 1),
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
INSERT INTO global_appearance (id) VALUES (1)
ON CONFLICT (id) DO NOTHING;

ALTER TABLE global_appearance ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS global_appearance_read ON global_appearance;
CREATE POLICY global_appearance_read ON global_appearance FOR SELECT USING (true);
