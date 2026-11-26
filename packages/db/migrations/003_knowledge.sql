-- 003_knowledge.sql — P2: documents, chunks (pgvector HNSW @768), ingest jobs.
-- Tenant-filtered queries first, vector similarity second. Model change => full re-embed.
-- Applied identically everywhere by packages/db runner; never dashboard DDL.

CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS documents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  bot_id UUID NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
  source TEXT NOT NULL CHECK (source IN ('pdf','url','text')),
  uri TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','active','failed','superseded')),
  version INTEGER NOT NULL DEFAULT 1,
  embedding_model TEXT NOT NULL DEFAULT 'gemini-embedding-2',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS chunks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  document_id UUID NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  chunk_index INTEGER NOT NULL,
  text TEXT NOT NULL,
  token_estimate INTEGER NOT NULL DEFAULT 0,
  embedding vector(768),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (document_id, chunk_index)
);

-- HNSW for tenant-filtered cosine search. Queries MUST filter tenant_id first.
CREATE INDEX IF NOT EXISTS chunks_embedding_hnsw
  ON chunks USING hnsw (embedding vector_cosine_ops);
CREATE INDEX IF NOT EXISTS chunks_tenant_document
  ON chunks (tenant_id, document_id);

CREATE TABLE IF NOT EXISTS ingest_jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  bot_id UUID NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
  document_id UUID REFERENCES documents(id) ON DELETE SET NULL,
  source TEXT NOT NULL CHECK (source IN ('pdf','url','text')),
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','running','active','failed')),
  version INTEGER NOT NULL DEFAULT 1,
  chunk_count INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE chunks ENABLE ROW LEVEL SECURITY;
ALTER TABLE ingest_jobs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS document_isolation ON documents;
CREATE POLICY document_isolation ON documents
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', TRUE), '')::UUID);

DROP POLICY IF EXISTS chunk_isolation ON chunks;
CREATE POLICY chunk_isolation ON chunks
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', TRUE), '')::UUID);

DROP POLICY IF EXISTS job_isolation ON ingest_jobs;
CREATE POLICY job_isolation ON ingest_jobs
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', TRUE), '')::UUID);
