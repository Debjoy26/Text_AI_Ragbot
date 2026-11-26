-- 004_persistence.sql — P6: durable tables for data the server still keeps in memory.
-- Conversations/messages (PII-redacted at write time), FAQs + immutable manifest versions,
-- monthly usage counters (request-time budget authority moves here from memory),
-- outbox for email/purge jobs (pg-boss tables are created by pg-boss itself at runtime).
-- Applied identically everywhere by packages/db runner; never dashboard DDL.

CREATE TABLE IF NOT EXISTS conversations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  bot_id UUID NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
  visitor_key TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  conversation_id UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('user','assistant','system')),
  content TEXT NOT NULL,
  tokens_in INTEGER NOT NULL DEFAULT 0,
  tokens_out INTEGER NOT NULL DEFAULT 0,
  citations JSONB NOT NULL DEFAULT '[]',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS messages_conversation_idx ON messages (conversation_id, created_at);

CREATE TABLE IF NOT EXISTS faqs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  bot_id UUID NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
  q TEXT NOT NULL,
  a TEXT NOT NULL,
  contact TEXT,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','approved')),
  disclosure_confirmed_at TIMESTAMPTZ,
  manifest_version INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Immutable published manifests: one row per (bot, version), never updated.
CREATE TABLE IF NOT EXISTS manifests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  bot_id UUID NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  faqs JSONB NOT NULL DEFAULT '[]',
  signature TEXT NOT NULL,
  published_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (bot_id, version)
);

-- Monthly counters: the budget authority. Updated in the same transaction as serving.
CREATE TABLE IF NOT EXISTS usage_monthly (
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  bot_id UUID NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
  month TEXT NOT NULL CHECK (month ~ '^[0-9]{4}-[0-9]{2}$'),
  messages INTEGER NOT NULL DEFAULT 0,
  tokens_in INTEGER NOT NULL DEFAULT 0,
  tokens_out INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, bot_id, month)
);

-- Outbox for email/purge/enqueue-once jobs; a worker marks rows sent/failed.
CREATE TABLE IF NOT EXISTS outbox (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID REFERENCES tenants(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('email','purge','notice')),
  payload JSONB NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sent','failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS outbox_pending_idx ON outbox (status, created_at) WHERE status = 'pending';

ALTER TABLE conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE faqs ENABLE ROW LEVEL SECURITY;
ALTER TABLE manifests ENABLE ROW LEVEL SECURITY;
ALTER TABLE usage_monthly ENABLE ROW LEVEL SECURITY;
ALTER TABLE outbox ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS conversation_isolation ON conversations;
CREATE POLICY conversation_isolation ON conversations
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', TRUE), '')::UUID);

DROP POLICY IF EXISTS message_isolation ON messages;
CREATE POLICY message_isolation ON messages
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', TRUE), '')::UUID);

DROP POLICY IF EXISTS faq_isolation ON faqs;
CREATE POLICY faq_isolation ON faqs
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', TRUE), '')::UUID);

DROP POLICY IF EXISTS manifest_isolation ON manifests;
CREATE POLICY manifest_isolation ON manifests
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', TRUE), '')::UUID);

DROP POLICY IF EXISTS usage_isolation ON usage_monthly;
CREATE POLICY usage_isolation ON usage_monthly
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', TRUE), '')::UUID);

DROP POLICY IF EXISTS outbox_isolation ON outbox;
CREATE POLICY outbox_isolation ON outbox
  USING (tenant_id IS NULL OR tenant_id = NULLIF(current_setting('app.tenant_id', TRUE), '')::UUID);
