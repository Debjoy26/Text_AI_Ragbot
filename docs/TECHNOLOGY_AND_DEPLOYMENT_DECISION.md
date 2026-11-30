# Technology and Deployment Decision (Draft)

**Status:** Accepted (stack B) | **Source:** Gate 2 verification 26 Nov 2026; official pages cited; Unverified flagged.

## Decision

**B — Supabase (Mumbai) + Render (Singapore) + Cloudflare + Brevo.** Not one platform (two + edge justified: Mumbai PG + managed backups/Auth outweigh one extra dashboard). AWS/Docker not needed (see §5).

## A–D summary (scored on §18 simplicity first)

- **A. Render one-dashboard:** predictable $7/service, native worker/cron/static, free Blueprints, Singapore-only, PG pgvector story Unverified. Runner-up.
- **B. Chosen:** Supabase Pro $25 + IPv4 $4 (session pooler IPv4 free; direct IPv6 default) + Render web $7 + worker $7 + static $0 + Cloudflare/Turnstile/Access free + Brevo free→$9. Mumbai DB + Singapore app.
- **C. Hostinger VPS KVM1 renew $11.99/mo, India DC:** self-operated PG, weekly backups only (daily price Unverified), no managed PG — rejected on operator burden (§1).
- **D. AWS ~$30–70/mo minimal Mumbai (Unverified single quote):** VPC/IAM/RDS/CF/Cognito, 2× staging bill — rejected; revisit at >1k tenants / VPC needs.
- Variant: serving manifests from Supabase Storage behind Cloudflare vs static — rejected (adds purge complexity, couples availability); keep static + Cloudflare purge.

## Verifications (26 Nov 2026)

Supabase auth-email 2/hr (confirmed — custom SMTP needed) · Blueprints free (owner claim refuted: `render.com/pricing`) · IPv6-direct/IPv4-add-on Pro+ $4 + session `:5432`/transaction `:6543` (confirmed) · pg-boss only on session/direct (confirmed) · Render free sleeps 15 min (confirmed → always-on required) · `3.5-flash-lite` GA 21 Jul 2026, no shutdown published, caps verified, **retirement + generation $ Unverified** · embeddings `emb-2 $0.20/1M std ($0.10 batch)`, `001 $0.15 ($0.075)` (`ai.google.dev/.../pricing` 27 Oct 2026) · Supabase Mumbai `ap-south-1` exists · Access 50 users free → $7/user · Turnstile unlimited free · Brevo 300/day free, $9/5k.

## Cost (1 USD = ₹90 est., GST extra)

| Line | 10 tenants | 100 tenants |
|---|---|---|
| Render web + worker | $14 (₹1,260) | $50 (₹4,500) |
| Supabase Pro + IPv4 | $29 (₹2,610) | $29–44 + PITR $100 → ~$129–144 (₹11,610–12,960) |
| Domain | ~$1 (₹84) | ~$1 |
| Storage/egress | $0–2 | $5–15 |
| Email / CDN / Access / Turnstile | $0 | $0–9 |
| Embeddings full corpus | ~$0.50 one-time | ~$5.00 ($2.50 batch); re-index = same |
| Generation | formula `msgs×(in×p_in+out×p_out)` — **price Unverified, cap first** | 10× |
| **Totals (pre-generation)** | **~$45 launch-safe / $50–75 expected (₹4,050 / ₹4,500–6,750)** | **~$200–280 (₹18,000–25,200)** |
| Worst case | Unbounded w/o caps → bounded by per-tenant budgets + global stop-LLM + spend caps + WAF/Turnstile | same |

Free tiers treated as paid where they break §1: Render-free sleep, Supabase-free no-backups/1d-logs/2-emails-hr, Gemini-free trains-on-data.

## Parity

§3A unchanged on all approaches; B preserves it (Fastify + pg-boss + same PG major/pgvector everywhere; Windows-native local, Linux hosted). Staging gaps named in README; 100-tenant SSE/PG/queue check required pre-release.

## 30 Nov 2026 cost planning update

The amounts above record the dated Gate 2 stack comparison. For P30, include the extra Gemini verification call when budgeting eligible live answers. Track cost per grounded answer along with latency and abstention. For voice, estimate transcription and synthesis separately from chat. For agentic retrieval, meter the bounded extra search and planner call. Treat connector limits and cost as a separate action pilot. Speech providers, help-desk vendor, new unit rates, and processing regions remain open. [Future scope](FUTURE_RAGBOT_SCOPE.md)
