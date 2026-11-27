-- 007_tenant_keys.sql — per-tenant Gemini keys (platform | managed | byok).
-- platform: shared GEMINI_API_KEY (default, no row needed). managed: provider-provisioned
-- key for this tenant. byok: client-supplied key. Secrets are AES-256-GCM ciphertext;
-- only mode + non-reversible fingerprint are ever readable. Applied identically
-- everywhere by packages/db runner; never dashboard DDL.

CREATE TABLE IF NOT EXISTS tenant_api_keys (
  tenant_id UUID PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  mode TEXT NOT NULL CHECK (mode IN ('platform','managed','byok')),
  key_ciphertext TEXT,
  key_iv TEXT,
  key_tag TEXT,
  key_fingerprint TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((mode = 'platform') OR (key_ciphertext IS NOT NULL AND key_iv IS NOT NULL AND key_tag IS NOT NULL))
);

ALTER TABLE tenant_api_keys ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_key_isolation ON tenant_api_keys;
CREATE POLICY tenant_key_isolation ON tenant_api_keys
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', TRUE), '')::UUID);
