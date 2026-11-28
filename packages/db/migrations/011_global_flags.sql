-- 011_global_flags.sql — platform-wide safety switches that must survive rebuilds.
-- The in-memory `flags` object (e.g. the global LLM stop) is the read model;
-- this table is the durable write-through mirror + hydrate source.
-- Applied identically everywhere by packages/db runner; never dashboard DDL.

CREATE TABLE IF NOT EXISTS global_flags (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE global_flags ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS global_flags_open ON global_flags;
CREATE POLICY global_flags_open ON global_flags FOR ALL USING (true) WITH CHECK (true);
