import { describe, expect, it } from "vitest";
import { buildApp } from "../index.js";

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
  const req = [...app.stores.requests.values()].find((r) => r.tenantId === TID)!;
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
});
