import { describe, expect, it } from "vitest";
import { buildApp } from "../index.js";
import { auditEvents } from "../runtime/tenant.js";

const TID = "cccccccc-cccc-cccc-cccc-cccccccccccc";
const clientAuth = `Bearer test-client:${TID}:owner`;
const PROVIDER = "Bearer test-provider";
const PROFILE = {
  primaryEmail: "owner@example.com", orgName: null, industry: null, websiteUrls: ["https://example.com"],
  country: null, timezone: null, logoUrl: null, brandColor: null, billingName: null, billingEmail: null,
  billingPhone: null, billingAddress: null, taxNumber: null, contactCard: null,
  termsVersion: "v1", termsAcceptedAt: "2026-11-26T00:00:00.000Z",
};

async function provisionedBot(app: ReturnType<typeof buildApp>) {
  await app.inject({
    method: "POST", url: "/c/requests", headers: { authorization: clientAuth },
    payload: { profile: PROFILE, intendedUse: null, expectedTraffic: null, plannedSources: null, requestedPlan: null },
  });
  const req = [...app.stores.requests.values()].find((r) => r.tenantId === TID && r.status === "pending")!;
  const approved = await app.inject({ method: "POST", url: `/p/requests/${req.id}/approve`, headers: { authorization: PROVIDER }, payload: {} });
  return (approved.json().provisioned as { botId: string; publicWidgetId: string }).botId;
}

describe("provider-owned per-bot appearance", () => {
  it("reads defaults, writes per-bot config, client sees the merged result read-only", async () => {
    const app = buildApp();
    const botId = await provisionedBot(app);

    const before = await app.inject({ method: "GET", url: `/p/bots/${botId}/config`, headers: { authorization: PROVIDER } });
    expect(before.statusCode).toBe(200);
    expect(before.json().config.displayName).toBeNull();
    expect(before.json().config.challengeRequired).toBeNull();

    const bad = await app.inject({
      method: "POST", url: `/p/bots/${botId}/config`, headers: { authorization: PROVIDER },
      payload: { config: { placement: "top-center" } },
    });
    expect(bad.statusCode).toBe(400);

    const saved = await app.inject({
      method: "POST", url: `/p/bots/${botId}/config`, headers: { authorization: PROVIDER },
      payload: { config: { displayName: "Acme Help", welcomeMessage: "Hi! How can I help?", brandColor: "#1d4ed8", placement: "bottom-left", challengeRequired: true } },
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.json().config.displayName).toBe("Acme Help");
    expect(saved.json().config.placement).toBe("bottom-left");
    expect(saved.json().config.challengeRequired).toBe(true);

    const missing = await app.inject({ method: "GET", url: "/p/bots/nope/config", headers: { authorization: PROVIDER } });
    expect(missing.statusCode).toBe(404);

    // Client portal reads the merged effective config (provider-set values visible).
    const clientView = await app.inject({ method: "GET", url: `/c/config?botId=${botId}`, headers: { authorization: clientAuth } });
    expect(clientView.statusCode).toBe(200);
    expect(clientView.json().config.displayName).toBe("Acme Help");
  });

  it("exposes the voice flag in the public widget config (mic gating)", async () => {
    const app = buildApp();
    const botId = await provisionedBot(app);
    const off = await app.inject({ method: "GET", url: `/m/${botId}/config` });
    expect(off.statusCode).toBe(200);
    expect(off.json().config.voiceInput).toBe(false);

    await app.inject({ method: "POST", url: `/p/bots/${botId}/voice`, headers: { authorization: PROVIDER }, payload: { allowed: true } });
    await app.inject({ method: "POST", url: `/c/bots/${botId}/voice`, headers: { authorization: clientAuth }, payload: { input: true } });
    const on = await app.inject({ method: "GET", url: `/m/${botId}/config` });
    expect(on.json().config.voiceInput).toBe(true);

    const missing = await app.inject({ method: "GET", url: "/m/nope/config" });
    expect(missing.statusCode).toBe(404);
  });

  it("scopes analytics per bot — sibling bots never inflate each other's counts", async () => {
    const app = buildApp();
    const botA = await provisionedBot(app);
    const botB = await provisionedBot(app);

    // Real ingest writes a bot-scoped audit entity (write-path proof).
    const ing = await app.inject({
      method: "POST", url: "/c/ingest", headers: { authorization: clientAuth },
      payload: { botId: botA, key: "doc", ingest: { source: "text", content: "Acme returns items within 30 days with a receipt.", contentType: null } },
    });
    expect(ing.statusCode).toBe(201);
    const lastIngest = [...auditEvents].reverse().find((e) => e.action.startsWith("ingest."));
    expect(lastIngest?.entity).toBe(`bot:${botA}`);

    // Seed mixed traffic for both bots, then assert the endpoints split it.
    const seed = (botId: string, action: string, n: number) => {
      for (let i = 0; i < n; i++) {
        auditEvents.push({ at: new Date().toISOString(), actor: "visitor", action, entity: `bot:${botId}`, tenantId: TID });
      }
    };
    const beforeA = (await app.inject({ method: "GET", url: `/c/analytics?botId=${botA}`, headers: { authorization: clientAuth } })).json().analytics;
    seed(botA, "chat.answer", 3);
    seed(botB, "chat.answer", 5);
    seed(botB, "chat.handoff", 1);
    const afterA = (await app.inject({ method: "GET", url: `/c/analytics?botId=${botA}`, headers: { authorization: clientAuth } })).json().analytics;
    expect(afterA.totalChats - beforeA.totalChats).toBe(3);
    expect(afterA.handoffs - beforeA.handoffs).toBe(0);
    const afterB = (await app.inject({ method: "GET", url: `/c/analytics?botId=${botB}`, headers: { authorization: clientAuth } })).json().analytics;
    expect(afterB.totalChats - beforeA.totalChats).toBe(5);
    expect(afterB.handoffs - beforeA.handoffs).toBe(1);

    // Provider analytics honors the same bot boundary (no conversation fallback).
    const provB = (await app.inject({ method: "GET", url: `/p/analytics?tenantId=${TID}&botId=${botB}`, headers: { authorization: PROVIDER } })).json().analytics;
    expect(provB.totalChats).toBeGreaterThanOrEqual(5);
    const provA = (await app.inject({ method: "GET", url: `/p/analytics?tenantId=${TID}&botId=${botA}`, headers: { authorization: PROVIDER } })).json().analytics;
    expect(provA.totalChats).toBeLessThan(provB.totalChats);
  });
});
