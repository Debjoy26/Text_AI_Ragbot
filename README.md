# RAGbot

RAGbot is a multi-tenant website chatbot. The repo contains the embeddable widget, client portal, provider console, and their shared Fastify API.

## Developer handover

| Area | Where to look |
| --- | --- |
| Product scope, architecture, and project status | [Product docs](docs/README.md), [architecture](docs/SYSTEM_ARCHITECTURE.md), [roadmap](docs/ROADMAP_AND_STATUS.md) |
| Voice RAGbot and agentic RAG plans | [Future scope](docs/FUTURE_RAGBOT_SCOPE.md) |
| API startup and route registration | [Server entry point](apps/server/src/index.ts) |
| Identity, visitor sessions, Gemini keys, and access grants | [Auth](apps/server/src/auth/) |
| Client onboarding, subscriptions, FAQs, and bot settings | [Bots](apps/server/src/bots/) |
| Chat, Gemini selection, evidence checks, and handoff | [Chat](apps/server/src/chat/) |
| Ingestion, chunking, and hybrid search | [Knowledge](apps/server/src/knowledge/) |
| Data persistence, budgets, jobs, and logging | [Runtime](apps/server/src/runtime/) |
| Visitor widget and staff interfaces | [Widget](apps/widget/), [portal](apps/portal/), [console](apps/console/) |
| Contracts, database migrations, and provider adapters | [Shared contracts](packages/shared/), [database](packages/db/), [LLM](packages/llm/), [email](packages/email/) |
| Render and release operations | [Operations runbook](docs/DEPLOYMENT_AND_OPERATIONS.md), [staging checklist](docs/STAGING_CHECKLIST.md) |

Tests sit next to the backend code they cover. The cross-app lifecycle checks live in [tests/e2e](tests/e2e/). For an individual file, use the [file map](docs/FILEMAP.md).

## Local development

Use the Node version in `.nvmrc` and the pnpm version in `package.json`. From the repo root, run `pnpm install --frozen-lockfile` and `pnpm test`. After a build, `pnpm start` runs the local API using the workspace `.env` if present. [Environment template](.env.example) · [Repo working agreements](AGENTS.md)

## Project status

**30 Nov 2026.** The 29 Nov Render check reported API commit `13eb9e5160c7`, with PostgreSQL ready. The working tree contains contextual and hybrid retrieval, Gemini claim verification, and the backend file reorganization. Voice RAGbot and agentic RAG are proposed phases. [Roadmap and verification status](docs/ROADMAP_AND_STATUS.md#current-progress)

For routine local checks, select `LLM_PROVIDER=fake` and `STORE_BACKEND=memory` when the shell or local environment is configured for live providers. [Local test evidence](docs/TESTING_STRATEGY.md#current-local-verification)

The future plans are available as standalone PDFs. [Voice RAGbot](output/pdf/voice-ragbot-plan.pdf) · [Agentic RAG and visitor actions](output/pdf/agentic-rag-and-visitor-actions-plan.pdf)
