# Deployment and Operations (Draft)

**Status:** Proposed | **Source:** v3 §18. Accounts target 6–7 (Accepted).

## 1. Accounts/dashboards you operate

GitHub · Supabase · Render · Cloudflare · Google (Gemini key + sign-in) · Brevo · registrar (Cloudflare if covered). Uptime ping on host or free monitor. No other dashboards at MVP.

## 2. Environments & hostnames

local / staging / prod — separate DB, bucket, auth, secrets, Gemini key each; no real customer data outside prod. `cdn.<domain>` (widget/manifest), `api.<domain>` (visitor API + SSE), `portal.<domain>`, `console.<domain>` (behind Access). `render.yaml` + scripted setup in repo (no paid IaC needed — Blueprints free).

## 3. CI/CD — no wrong push reaches production

**Implemented in repo** (`.github/workflows/ci.yml` + `secret-scan.yml`):
`pnpm install --frozen-lockfile` → secret scan (local patterns + gitleaks) → `pnpm -r lint` → `pnpm -r build` → `pnpm -r typecheck` → `pnpm -r test` (all hard gates) → dependency audit (advisory: vitest 3 / zod 3 majors deliberately pinned per `SECURITY_CHECKLIST.md` §12). Build runs before typecheck on purpose: workspace types resolve from each package's `dist/`, which does not exist on a fresh checkout. Every push/PR to `main` runs this; `main` pushes then run the full Playwright e2e against staging (needs `SMOKE_*` secrets; PRs skip it). Migrations never run in CI — always a manual step after a backup.

**Owner one-time setup (dashboard — nothing here is code):**
1. GitHub → repo Settings → Branches → Add rule for `main`: require pull request, require status checks (`ci / verify`, `secret-scan / scan`), block force-pushes and deletions. From then on, red CI cannot merge and history cannot be rewritten.
2. GitHub → Settings → Environments → `production` → **Required reviewers: yourself** (the `promote-production` job then pauses for your explicit approval on every `main` push; denying/skipping is safe — nothing deploys itself). `staging` environment needs no reviewers.
3. GitHub → Settings → Secrets → Actions: `SMOKE_BASE_URL` (staging api URL), `SMOKE_PROVIDER_TOKEN` (`test-provider`; the client token is minted fresh per run).
4. Render: staging services keep **auto-deploy ON** (every green `main` e2e-gates staging); production services get **auto-deploy OFF** (Deploy button on a pinned, smoke-green commit only). Never enable auto-deploy + auto-migrate on anything.

## 4. Data safety

Supabase daily backups 7d (Pro) + pre-launch **restore rehearsal**; PITR $100/mo added by ~100 tenants; bucket versioning; uptime checks on API + manifest/status; spend alerts on Gemini + Supabase + Render + Brevo; secrets in managers; MFA everywhere.

**Operator-owned dumps (works on Free too):** `SESSION_POOLER_URL=<owner-conn> pnpm --filter @ragbot/db backup [outdir]` (PowerShell: `$env:SESSION_POOLER_URL='...'; pnpm --filter @ragbot/db backup [outdir]`) writes one JSON file per table + `manifest.json` (timestamp, migrations, row counts) and self-verifies. Run before every migration and weekly on staging; copy the folder off-machine.
- **Verify (no DB needed):** the CLI prints `verify: clean` or lists mismatches; never restore an unverified folder.
- **Restore rehearsal:** restore only into an **empty scratch project** (never the live one), then run `pnpm smoke` against it and compare row counts with the manifest.
- **Why a wrong query can't wipe us:** migrations are one-transaction-per-file, skip-if-applied, and re-runnable as no-ops; app code contains **zero** `DELETE`/`TRUNCATE`/`DROP TABLE` (enforced by `guardrails.test.ts`, which fails the build on any occurrence — DDL lives only in `packages/db/migrations`); restores are per-table transactions with rollback + `ON CONFLICT DO NOTHING` and refuse to run without `YES` (plus a production-target block).

## 4b. Runtime guards (P7, implemented)

- Pool: `SESSION_POOLER_URL` required in pg mode; boot refuses `:6543` transaction pooler; `max 10`, 30 s idle / 10 s connect timeouts; SIGTERM/SIGINT drain pool + server before exit.
- Proxy: `trustProxy` covers the single managed-proxy hop; per-IP limits key on the real client IP.
- CORS allowlist via `ALLOWED_WEB_ORIGINS`; ingest body cap 21 MB; worker is the same image's second process (`start:worker`).

## 5. Runbook (one page)

- **Detect (automatic, minutes — set up once):** uptime monitor pings `/health` (cheap, every 1–5 min) + one `GET /m/<botId>/status` per flagship bot; Render deploy-failure + crash emails on; Gemini/Supabase/Render spend alerts at 70/90%; check the `ragbot api up (llm=...)` boot line after every deploy so a mis-set `LLM_PROVIDER` can't silently serve the wrong stack. No human watches dashboards — the alerts come to you.
- **Stop the bleeding (seconds, before any diagnosis):** console → Kill switches → **Stop all LLM calls** (global) or suspend the affected bot. Serving flips to safe no-answer/tombstone immediately; users see "unavailable", never wrong or leaked answers. Diagnose calmly afterward.
- **Roll back (minutes):** api/worker/console/portal = dashboard Rollback to last green deploy (verify `/health` `{version, commit}`); widget = repoint channel at the previous immutable from `versions.json` + purge; DB needs no rollback (forward-only) unless the release shipped a migration — then restore the pre-change dump.
- **Revoke bot:** console → suspend/revoke + reason + confirm → worker publishes tombstone → purge CDN (`/m/<id>/*` + status) → verify 403 + service-unavailable → email client.
- **Roll back widget:** repoint channel `/v1/widget.js` → prior immutable version → purge → verify snippet.
- **Restore DB:** pick backup → restore to new project → verify RLS/counts/vector dim → swap pooler strings → smoke test.
- **Rotate Gemini key:** create new per-env key → dual-run → switch secret → revoke old → verify chat + ingest.
- **Email DNS:** add SPF/DKIM/DMARC at registrar/Cloudflare → verify in Brevo → send test → check deliverability.
- **Abuse report:** triage (who) → throttle/kill-switch if harmful → preserve logs → notify client → suspend if unremedied → record audit.

## 6. Rollout & rollback (P10: users never feel a bad release)

**Widget (CDN, zero visitor action):** every build stamps immutable `dist/widget-<semver>.js` + `channel.json` + append-only `dist/versions.json` (last 20: version, file, builtAt, commit — the rollback source of truth for "previous good"). The snippet loads the movable channel file (`/v1/widget.js`). Roll forward = publish new immutable file, repoint channel, purge single file, watch `channel.json` + error rate. **Roll back = repoint the channel at the previous immutable file from `versions.json` + purge** (seconds, no snippet changes, no deploys). Never overwrite an immutable file; never point the channel at an un-smoke-tested bundle (`pnpm smoke` against the versioned file first).

**API + worker (Render):** deploys keep the previous build one click away — **roll back = dashboard Rollback** to the last green deploy, then verify `/health` shows the previous `{version, commit}` and `x-ragbot-version` matches fleet-wide (mixed versions during rollout are visible in that header). Secrets stay untouched across rollbacks (rotation is a separate, deliberate act). Graceful shutdown drains pool + server so in-flight chats finish.

**Portal / console (static):** every deploy is kept — **roll back = dashboard Rollback** to the previous static deploy; no data migration involved.

**Database (the dangerous one):** schema rolls *forward only* — there are no down-migrations by design. Rollback = **restore the pre-change operator dump** (`pnpm backup` output) into the project, then `verify: clean` + `pnpm smoke`. Always `pnpm backup` immediately before `pnpm migrate`; the runner itself is re-runnable and skip-if-applied.

**Release rule:** staging `SMOKE PASS` → promote the exact same artifacts (same widget version file, same Render build) → watch `/health`, `x-ragbot-version`, error rate, and budget alerts for 24 h before calling it done.

**Rollback rehearsal (pre-prod gate, then quarterly):** on staging, (1) record live `/health` `{version, commit}` + `channel.json`; (2) deploy the new build; (3) dashboard-Rollback the api to the previous deploy AND repoint the channel at the previous immutable from `versions.json` + purge; (4) verify `/health` shows the old `{version, commit}`, widget loads the old file, `pnpm smoke` passes; (5) roll forward again. Record below. Target: detect-to-restored < 15 min, zero visitor-visible errors (fail-closed gates cover the window).

| Date | Service | From → to (version/commit) | Downtime observed | Smoke after | By |
|---|---|---|---|---|---|
| _pending_ | api + widget | — | — | — | — |

## 7. Operator burden (monthly)

Dependency PRs · spend review (all usage-billed) · access-list review (Access + members + grants) · backup/restore drill (pre-launch, then quarterly) · log/expiry-queue review · domain/cert check. Managed services still leave you owning: app security, secrets/rotation, spend caps, incident response, restores, updates.

## 30 Nov 2026 handover checkpoint

The working-tree reorganization preserves the existing Render build/start paths. The API package starts `dist/index.js`; the worker package starts `dist/worker.js`. The root `pnpm start` is the local convenience command and loads the optional workspace `.env`. Use the staging checklist for the last confirmed hosted baseline and owner-gated steps. [File map](FILEMAP.md) · [Staging checklist](STAGING_CHECKLIST.md)

P29/P30 require representative grounding, latency, and usage checks before rollout. Leave speech-service credentials and action connectors for their separate opt-in pilots. Those plans include sandbox setup, scoped secrets, service-specific quotas, and feature rollback. [Future scope](FUTURE_RAGBOT_SCOPE.md)
