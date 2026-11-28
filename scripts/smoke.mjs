#!/usr/bin/env node
// Staging smoke test: sign-in → ingest → chat → FAQ hit → suspended-bot check.
// Usage: SMOKE_BASE_URL=https://api.staging.example SMOKE_CLIENT_TOKEN=... SMOKE_PROVIDER_TOKEN=... pnpm smoke
// PowerShell: $env:SMOKE_BASE_URL='...'; $env:SMOKE_CLIENT_TOKEN='...'; $env:SMOKE_PROVIDER_TOKEN='...'; pnpm smoke
// Never runs against production without explicit owner approval.

import { randomUUID } from "node:crypto";

const BASE = process.env.SMOKE_BASE_URL;
const CLIENT = process.env.SMOKE_CLIENT_TOKEN;
const PROVIDER = process.env.SMOKE_PROVIDER_TOKEN;
const ORIGIN = process.env.SMOKE_ORIGIN ?? "example.com";

if (!BASE || !CLIENT || !PROVIDER) {
  console.error("Set SMOKE_BASE_URL, SMOKE_CLIENT_TOKEN, SMOKE_PROVIDER_TOKEN.");
  process.exit(1);
}

let step = 0;
async function call(label, path, { method = "GET", auth, body } = {}) {
  step += 1;
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      ...(auth ? { authorization: `Bearer ${auth}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    console.error(`[${step}] FAIL ${label}: HTTP ${res.status} ${JSON.stringify(data).slice(0, 300)}`);
    process.exit(1);
  }
  console.log(`[${step}] ok ${label}`);
  return data;
}

const health = await call("health", "/health");
if (health.model !== "gemini-3.5-flash-lite") {
  console.error(`unexpected model: ${health.model}`);
  process.exit(1);
}

const NULLS = {
  orgName: null, industry: null, websiteUrls: ["https://example.com"], country: null, timezone: null,
  logoUrl: null, brandColor: null, billingName: null, billingEmail: null, billingPhone: null,
  billingAddress: null, taxNumber: null, contactCard: null,
};
const created = await call("service request", "/c/requests", {
  method: "POST",
  auth: CLIENT,
  body: {
    profile: { ...NULLS, primaryEmail: "smoke@example.com", termsVersion: "v1", termsAcceptedAt: new Date().toISOString() },
    intendedUse: "smoke", expectedTraffic: null, plannedSources: null, requestedPlan: null,
  },
});
const approved = await call("provider approve", `/p/requests/${created.requestId}/approve`, {
  method: "POST",
  auth: PROVIDER,
  body: {},
});
const { botId, publicWidgetId } = approved.provisioned;
await call("add origin", `/c/bots/${botId}/origins`, {
  method: "POST",
  auth: CLIENT,
  body: { origin: ORIGIN },
});
const session = await call("visitor session", "/v/session", {
  method: "POST",
  body: { publicWidgetId, origin: ORIGIN, challenge: "test-turnstile-pass" },
});
await call("ingest", "/c/ingest", {
  method: "POST",
  auth: CLIENT,
  body: {
    botId,
    key: "smoke-policy",
    ingest: { source: "text", content: "Smoke policy: returns within 30 days.", contentType: null },
  },
});
const chat = await call("grounded chat", "/v/chat", {
  method: "POST",
  body: { sessionToken: session.sessionToken, message: "what is the smoke policy", idempotencyKey: randomUUID() },
});
if (!chat.reply.includes("30 days") || !chat.citations.length) {
  console.error(`chat not grounded: ${JSON.stringify(chat).slice(0, 300)}`);
  process.exit(1);
}
const faq = await call("author faq", "/c/faqs", {
  method: "POST",
  auth: CLIENT,
  body: { botId, faq: { q: "Smoke question?", a: "Smoke answer.", contact: null } },
});
await call("approve faq", `/c/faqs/${faq.faq.id}/approve`, {
  method: "POST",
  auth: CLIENT,
  body: { disclosureConfirmed: true },
});
await call("publish manifest", "/c/manifests/publish", {
  method: "POST",
  auth: CLIENT,
  body: { botId },
});
const status = await call("status active", `/m/${botId}/status`);
if (status.status !== "active") {
  console.error("expected active status");
  process.exit(1);
}
await call("provider suspend", `/p/subscriptions/${botId}`, {
  method: "PUT",
  auth: PROVIDER,
  body: { status: "suspended", reason: "smoke test", confirm: true },
});
const blocked = await fetch(`${BASE}/v/chat`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ sessionToken: session.sessionToken, message: "hi", idempotencyKey: randomUUID() }),
});
if (blocked.status !== 403) {
  console.error(`expected 403 after suspend, got ${blocked.status}`);
  process.exit(1);
}
console.log(`[${++step}] ok suspended bot stops chat`);
await call("provider restore", `/p/subscriptions/${botId}`, {
  method: "PUT",
  auth: PROVIDER,
  body: { status: "active", reason: "smoke done", confirm: true },
});
console.log(`SMOKE PASS against ${BASE}`);
