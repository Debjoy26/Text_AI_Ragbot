# Deployment and Operations (Draft)

**Status:** Proposed | **Source:** v3 §18. Accounts target 6–7 (Accepted).

## 1. Accounts/dashboards you operate

GitHub · Supabase · Render · Cloudflare · Google (Gemini key + sign-in) · Brevo · registrar (Cloudflare if covered). Uptime ping on host or free monitor. No other dashboards at MVP.

## 2. Environments & hostnames

local / staging / prod — separate DB, bucket, auth, secrets, Gemini key each; no real customer data outside prod. `cdn.<domain>` (widget/manifest), `api.<domain>` (visitor API + SSE), `portal.<domain>`, `console.<domain>` (behind Access). `render.yaml` + scripted setup in repo (no paid IaC needed — Blueprints free).

## 3. CI/CD

GitHub Actions: lint + `tsc --noEmit` + Vitest + Playwright + secret scan + dependency audit → auto-deploy staging; **manual approval → prod; migrations = separate reviewed step after backup.** `--frozen-lockfile`, pinned `.nvmrc`/engines, commit `render.yaml` + SQL.

## 4. Data safety

Supabase daily backups 7d (Pro) + pre-launch **restore rehearsal**; PITR $100/mo added by ~100 tenants; bucket versioning; uptime checks on API + manifest/status; spend alerts on Gemini + Supabase + Render + Brevo; secrets in managers; MFA everywhere.

## 4b. Runtime guards (P7, implemented)

- Pool: `SESSION_POOLER_URL` required in pg mode; boot refuses `:6543` transaction pooler; `max 10`, 30 s idle / 10 s connect timeouts; SIGTERM/SIGINT drain pool + server before exit.
- Proxy: `trustProxy` covers the single managed-proxy hop; per-IP limits key on the real client IP.
- CORS allowlist via `ALLOWED_WEB_ORIGINS`; ingest body cap 21 MB; worker is the same image's second process (`start:worker`).

## 5. Runbook (one page)

- **Revoke bot:** console → suspend/revoke + reason + confirm → worker publishes tombstone → purge CDN (`/m/<id>/*` + status) → verify 403 + service-unavailable → email client.
- **Roll back widget:** repoint channel `/v1/widget.js` → prior immutable version → purge → verify snippet.
- **Restore DB:** pick backup → restore to new project → verify RLS/counts/vector dim → swap pooler strings → smoke test.
- **Rotate Gemini key:** create new per-env key → dual-run → switch secret → revoke old → verify chat + ingest.
- **Email DNS:** add SPF/DKIM/DMARC at registrar/Cloudflare → verify in Brevo → send test → check deliverability.
- **Abuse report:** triage (who) → throttle/kill-switch if harmful → preserve logs → notify client → suspend if unremedied → record audit.

## 6. Operator burden (monthly)

Dependency PRs · spend review (all usage-billed) · access-list review (Access + members + grants) · backup/restore drill (pre-launch, then quarterly) · log/expiry-queue review · domain/cert check. Managed services still leave you owning: app security, secrets/rotation, spend caps, incident response, restores, updates.
