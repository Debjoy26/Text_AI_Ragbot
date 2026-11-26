-- 005_indexes.sql — P11: FK-side and audit-trail indexes.
-- Primary keys are auto-indexed; foreign-key columns and tenant-scoped audit
-- reads are not. Without these, every enforcement lookup degrades as tenants grow.

CREATE INDEX IF NOT EXISTS subscriptions_bot_idx ON subscriptions (bot_id);
CREATE INDEX IF NOT EXISTS documents_bot_idx ON documents (bot_id);
CREATE INDEX IF NOT EXISTS ingest_jobs_bot_idx ON ingest_jobs (bot_id);
CREATE INDEX IF NOT EXISTS faqs_bot_idx ON faqs (bot_id);
CREATE INDEX IF NOT EXISTS manifests_bot_idx ON manifests (bot_id);
CREATE INDEX IF NOT EXISTS messages_conv_idx ON messages (conversation_id, created_at);
CREATE INDEX IF NOT EXISTS audit_log_tenant_idx ON audit_log (tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS outbox_pending_idx ON outbox (status, created_at) WHERE status = 'pending';
