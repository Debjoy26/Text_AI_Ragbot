# Staging Launch Checklist (P7)

**Status:** Open — owner action required. Nothing here runs without your explicit approval per §21. I cannot create accounts, generate keys, or deploy; you (or someone you authorize) do the dashboard steps, I verify from outputs you paste (never paste secret *values* — names and fingerprints only).

## 0. Prerequisites (all in hand)

- [ ] Repo green on `main`: `pnpm install --frozen-lockfile && pnpm -r lint && pnpm -r build && pnpm -r test`
- [ ] Generation $/1M for `gemini-3.5-flash-lite` read from the official pricing page and recorded in `TECHNOLOGY_AND_DEPLOYMENT_DECISION.md`
- [x] Budget ceiling: **dropped by owner decision (26 Nov 2026)** — spend is bounded by per-tenant budgets, kill switches, global LLM stop, and provider spend alerts instead.

## 1. Accounts + secrets inventory (names only — values live in secret stores)

| # | Secret | Where created | Where pasted |
|---|---|---|---|
| 1 | Supabase `DATABASE_URL` + pooler URL (session `:5432`, ap-south-1) | Supabase dashboard → new project | Render api + worker env (`SESSION_POOLER_URL`), local `.env` never |
| 2 | `GEMINI_API_KEY` (paid project, spend cap + alert set day one) | Google AI Studio / Cloud Console | Render api + worker env |
| 2b | `LLM_PROVIDER=gemini` (switches chat+ingest to live Gemini; default `fake`) + re-ingest every bot afterwards (fake and real vectors live in different spaces; old chunks fail to no-answer) | — (env var only) | Render api env |
| 3 | `SESSION_SECRET`, `MANIFEST_SECRET` (32+ random chars each) | `openssl rand -hex 32` locally | Render api env |
| 4 | Brevo SMTP/API key + verified sender domain (SPF/DKIM/DMARC) | Brevo dashboard + DNS | Later (email still sink until then) |
| 5 | Provider allowlist emails for Cloudflare Access | Cloudflare Zero Trust | Access policy |
| 6 | `SMOKE_CLIENT_TOKEN` (uuid you generate) + `SMOKE_PROVIDER_TOKEN` | You mint locally | Your shell only, for the smoke run |
| 7 | `ACCESS_TEAM_DOMAIN` + `ACCESS_AUD` (+ optional `ACCESS_ALLOWLIST` staff emails) | Cloudflare Zero Trust (Access application AUD tag) | Render api env |
| 8 | `PROVIDER_GOOGLE_ALLOWLIST` (staff Gmails, comma-separated — no custom domain needed) | You define (1–3 staff) | Render api env |
| 9 | `KEY_ENCRYPTION_KEY` (32 random bytes, hex or base64 — rotation = re-seal all tenant keys) | You mint locally (`openssl rand -hex 32`) | Render api env; never in chat/repo |

## 2. Order of operations

1. **Supabase:** new project in Mumbai (`ap-south-1`), enable pgvector, note pooler session URL. Free tier is fine for staging; Pro only if you want backups there too. **Before every hosted change, dump first:** `SESSION_POOLER_URL=<pooler> pnpm --filter @ragbot/db backup` (PowerShell: `$env:SESSION_POOLER_URL='...'; pnpm --filter @ragbot/db backup`; URL-encode `#`/`@` in passwords) prints row counts + `verify: clean`; copy the folder off-machine.
2. **Migrate staging:** **Done 26 Nov 2026** — `001–004` applied to Supabase Mumbai (`ap-south-1`, session pooler `:5432`); output `applied: 001_init.sql, 002_onboarding.sql, 003_knowledge.sql, 004_persistence.sql`. (Lesson: URL-encode DB passwords containing `#`/`@`.) **`005_indexes.sql` applied 27 Nov 2026** — output `applied: 005_indexes.sql` (skip-if-applied left 001–004 untouched). **`006_bots_pk.sql` applied** — `pnpm migrate` 27 Nov 2026 returned `applied: (none pending)`; backup manifest of the same day lists `006_bots_pk.sql` in `_migrations` (18 tables, 14 rows, verify clean). **`007_tenant_keys.sql` applied** — `pnpm migrate` 27 Nov 2026 returned `applied: 007_tenant_keys.sql`. Later migrations: `008_bot_contact.sql`, `009_bot_config.sql`, `010_global_appearance.sql`, `011_global_flags.sql` (kill-switch persistence), `012_bot_challenge.sql` (per-bot bot check), `013_voice.sql` (V1.7 per-bot voice flags + per-second usage; backup first, then run `pnpm migrate` until it reports `(none pending)`). Backup first; backup tolerates tables whose migration hasn't applied yet (records 0 rows + warns). Re-smoke + e2e PASS 27 Nov 2026 on the latest build (smoke 14/14, Playwright e2e 1 passed) - staging is green on the current code.
3. **Render (manual — Blueprint compute is paid, so staging skips it):**
   - **Static sites (free, x3):** portal + console as before, plus **widget CDN** `ragbot-widget`: build `pnpm install --frozen-lockfile && pnpm --filter @ragbot/shared build && pnpm --filter @ragbot/widget build`, publish `apps/widget/dist`. Build env: portal gets `VITE_API_BASE_URL` + `VITE_GOOGLE_CLIENT_ID` + `VITE_CDN_BASE_URL` (= the widget service URL); console gets the first two. Rewrites on the widget service (dashboard Rewrites tab): `/v1/*` -> `/*` so the snippet path `/v1/widget.js` resolves to the movable channel file; single-file purge on channel/manifest/status paths.
   - **Web service `ragbot-api` (Free; sleeps after 15 min idle — open the URL and wait ~1 min to wake before testing):** build `pnpm install --frozen-lockfile && pnpm -r build`, start `pnpm --filter @ragbot/server start`. Env: `NODE_VERSION=24`, `NODE_ENV=staging` (Render defaults this to `production`, which would activate the test-auth refusal guards before real Google/Access verification lands — `production` is reserved for the real launch), `STORE_BACKEND=pg`, `SESSION_POOLER_URL`, `GEMINI_API_KEY`, `SESSION_SECRET`, `MANIFEST_SECRET`, `GOOGLE_CLIENT_ID`, `TURNSTILE_SECRET`, `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD`, `ACCESS_ALLOWLIST`, `PROVIDER_GOOGLE_ALLOWLIST`, `KEY_ENCRYPTION_KEY`, `GEMINI_MODEL=gemini-3.5-flash-lite`, `EMBEDDING_MODEL=gemini-embedding-2`, `API_PUBLIC_BASE_URL` (the api URL itself), `ALLOWED_WEB_ORIGINS` (comma-separated: `http://localhost:5173,http://localhost:5174,http://localhost:8080` plus the portal and console `https://*.onrender.com` URLs (portal/console browser apps only — client websites need NO entry here: widget paths reflect any origin and each bot enforces its own registered origins) — browsers block anything not listed). **Staging persistence:** with `STORE_BACKEND=pg` + all migrations applied, bots/knowledge/FAQs/origins/requests rehydrate from Supabase on every boot — sleep/redeploy no longer wipes them. Verify with `GET /ready` (`"backend":"pg"`) and per-bot row counts in Supabase. Anything ingested during the old memory-mode era was never saved and needs one re-ingest.
   - **No worker on staging:** the API process already runs the expiry/notice scheduler in-process (see `start()`); the dedicated worker service is a production-scale concern.
   - Confirm `/health` on the api URL.
4. **Cloudflare:** DNS for `api/portal/console/cdn` staging subdomains, proxy on. Turnstile: only needed for bots whose provider-side `challengeRequired` is on (default off — no per-client work otherwise). When enabling for a bot: add its domains to the widget's hostnames (test keys stay local; max 10 domains per widget — append extras via the Cloudflare widgets API instead of dashboard clicks), set `TURNSTILE_SECRET` on the api, and flip the per-bot switch in console Bots → appearance. Portal Install Step 2b documents the production snippet wiring. Access: create the Access application guarding the console/API provider routes, set `ACCESS_TEAM_DOMAIN` + `ACCESS_AUD` (+ optional `ACCESS_ALLOWLIST`) on the api service — provider routes 401 until this is set (fail closed). Purge rule: single-file purge on manifest/status paths.
5. **Smoke:** **PASS 27 Nov 2026 against `https://text-ai-ragbot.onrender.com`** — all 14 steps (request → approve → origin → session → ingest → grounded chat with citations → FAQ author/approve/publish → status active → suspend → 403 → restore). `SMOKE_CLIENT_TOKEN=test-client:<uuid>:owner`, provider `test-provider`. **Re-run PASS 27 Nov 2026 on the post-Google-auth build** (same 14/14) + Playwright e2e `1 passed` (5.8s) vs staging. Manual path also verified: Google sign-in → pending request → console approve → bot active (starter through 27/12/2026).
- **Google sign-in verified live 27 Nov 2026:** portal → Google button → `201` new tenant + pending service request (e.g. `752aa7bf-5738-4cc0-a5fe-15134867081f`); repeat sign-in stable. Portal/console API clients now trim the saved base URL (trailing-space `Failed to fetch` fixed in code).
6. **Restore rehearsal:** **Done 27 Nov 2026** — backup (`18 tables, 10 rows, verify: clean`) → fresh scratch project (Singapore, migrated `001–006`) → `restore ok: 8 tables -> scratch (verify: clean)` (only non-empty tables replay; empties correctly skipped). Live DB untouched; guardrails (live-target refusal, confirm phrase `YES`) verified in practice. Scratch project to be deleted.
7. **Spend alerts:** Gemini budget alert, Supabase/Render usage alerts at 70/90%. Screenshot or confirm.

## 3. Go / no-go to production

- [ ] Smoke green on staging, restore rehearsal recorded
- [ ] Rollback rehearsal recorded (api dashboard-rollback + widget channel repoint, <15 min, smoke green after)
- [ ] Real Turnstile (only for bots with the check on) + Brevo + Access verified (not test tokens)
- [ ] Playwright e2e PASS vs staging (`tests/e2e/staging.spec.ts`, 1 passed 27 Nov 2026)
- [ ] Legal review of privacy notice/terms (incl. 2SV clause, DPDP/GDPR notes)
- [ ] Prod URL cutover: `VITE_API_BASE_URL` (+ `VITE_GOOGLE_CLIENT_ID` / `VITE_CDN_BASE_URL` if changed) set to prod values on prod statics, and the in-code SPA fallback switched from the staging api URL to the prod api URL
- [ ] Your explicit production approval (separate message)

## 30 Nov 2026 checkpoint

The last public read-only check was 29 Nov. [API health](https://text-ai-ragbot.onrender.com/health) reported `13eb9e5160c7`, and [readiness](https://text-ai-ragbot.onrender.com/ready) reported PostgreSQL ready. The [portal](https://text-ai-ragbot-portal.onrender.com/), [console](https://text-ai-ragbot-console.onrender.com/), and [widget script](https://text-ai-ragbot-widget.onrender.com/v1/widget.js) served the expected content. The hosted lifecycle results above are historical.

Before an approved release of the local text changes:

- Verify the target commit and the actual migration ledger. Confirm `008–012` from the target environment before treating them as applied.
- Confirm the configured Gemini path from the boot log and an authorized grounded request. Use an approved small corpus for evidence quality, citation, and fail-closed testing. Record the result and compare with the approved text baseline.
- Keep the hosted rollout and the proposed voice and agentic pilots separate. See local checks and pending milestones in [Roadmap and Status](ROADMAP_AND_STATUS.md).
