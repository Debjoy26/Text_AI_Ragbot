-- 001_init.sql — P0 foundations: tenants, RLS scaffolding, audit.
-- pgvector + HNSW indexes arrive with the chunks table (P2); dim pinned 768 (Gate 1).
-- Applied identically everywhere by packages/db runner; never dashboard DDL.

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

CREATE TABLE IF NOT EXISTS tenants (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS bots (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  public_widget_id TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','active','suspended','revoked','expired')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS audit_log (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID REFERENCES tenants(id) ON DELETE SET NULL,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  entity TEXT NOT NULL,
  reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Defense-in-depth RLS: app predicates are primary; RLS fails closed.
ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE bots ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_log ENABLE ROW LEVEL SECURITY;

-- Service role used by server sets app.tenant_id via SET LOCAL; no direct tenant access otherwise.
DROP POLICY IF EXISTS tenant_isolation ON tenants;
CREATE POLICY tenant_isolation ON tenants
  USING (id = NULLIF(current_setting('app.tenant_id', TRUE), '')::UUID);

DROP POLICY IF EXISTS bot_isolation ON bots;
CREATE POLICY bot_isolation ON bots
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', TRUE), '')::UUID);

-- Audit is append-only for app roles; reads scoped to tenant.
DROP POLICY IF EXISTS audit_tenant_read ON audit_log;
CREATE POLICY audit_tenant_read ON audit_log FOR SELECT
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', TRUE), '')::UUID);
