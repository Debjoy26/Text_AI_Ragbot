import { afterEach, describe, expect, it, vi } from "vitest";
import { buildApp } from "../index.js";

const TID = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
const clientAuth = `Bearer test-client:${TID}:owner`;
const PROVIDER = "Bearer test-provider";

const PROFILE = {
  primaryEmail: "owner@example.com", orgName: null, industry: null, websiteUrls: ["https://example.com"],
  country: null, timezone: null, logoUrl: null, brandColor: null, billingName: null, billingEmail: null,
  billingPhone: null, billingAddress: null, taxNumber: null, contactCard: null,
  termsVersion: "v1", termsAcceptedAt: "2026-11-26T00:00:00.000Z",
};

async function provisionedBot(app: ReturnType<typeof buildApp>): Promise<string> {
  await app.inject({
    method: "POST", url: "/c/requests", headers: { authorization: clientAuth },
    payload: { profile: PROFILE, intendedUse: null, expectedTraffic: null, plannedSources: null, requestedPlan: null },
  });
  const req = [...app.stores.requests.values()].find((r) => r.tenantId === TID)!;
  const approved = await app.inject({ method: "POST", url: `/p/requests/${req.id}/approve`, headers: { authorization: PROVIDER }, payload: {} });
  const botId = (approved.json().provisioned as { botId: string }).botId as string;
  await app.inject({ method: "POST", url: `/c/bots/${botId}/origins`, headers: { authorization: clientAuth }, payload: { origin: "example.com" } });
  return botId;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("PDF attach incl. scanned OCR", () => {
  it("rejects image-only PDFs with a clear OCR message when no key is configured", async () => {
    vi.stubEnv("GEMINI_API_KEY", "");
    const app = buildApp();
    const botId = await provisionedBot(app);
    const bytes = Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.alloc(2000, 3)]);
    const res = await app.inject({
      method: "POST", url: "/c/ingest", headers: { authorization: clientAuth },
      payload: { botId, key: "scan", ingest: { source: "pdf", content: bytes.toString("base64"), contentType: null } },
    });
    expect(res.statusCode).toBe(422);
    expect(res.json().code).toBe("ocr_unavailable");
  });

  it("ingests scanned PDFs via OCR when a key is configured", async () => {
    vi.stubEnv("GEMINI_API_KEY", "test-key");
    vi.stubGlobal("fetch", vi.fn(async () =>
      new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "Refunds are available within 30 days of purchase." }] } }] }), { status: 200 }),
    ));
    const app = buildApp();
    const botId = await provisionedBot(app);
    const bytes = Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.alloc(2000, 7)]);
    const res = await app.inject({
      method: "POST", url: "/c/ingest", headers: { authorization: clientAuth },
      payload: { botId, key: "scan", ingest: { source: "pdf", content: bytes.toString("base64"), contentType: null } },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().job.status).toBe("active");
  });

  it("ingests scanned PDFs via OCR with the tenant BYOK key and no platform env", async () => {
    vi.stubEnv("GEMINI_API_KEY", "");
    vi.stubEnv("KEY_ENCRYPTION_KEY", "ab".repeat(32));
    vi.stubGlobal("fetch", vi.fn(async () =>
      new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "BYOK OCR read this scanned page. Refunds are available within 30 days of purchase with a valid receipt." }] } }] }), { status: 200 }),
    ));
    const app = buildApp();
    const botId = await provisionedBot(app);
    const set = await app.inject({
      method: "POST", url: "/c/key", headers: { authorization: clientAuth },
      payload: { mode: "byok", key: "AIzaSyTestKey1234567890abcdef" },
    });
    expect(set.statusCode).toBe(200);
    const bytes = Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.alloc(2000, 7)]);
    const res = await app.inject({
      method: "POST", url: "/c/ingest", headers: { authorization: clientAuth },
      payload: { botId, key: "scan-byok", ingest: { source: "pdf", content: bytes.toString("base64"), contentType: null } },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().job.status).toBe("active");
  });

  it("reports ocr_failed (not ocr_unavailable) when a key exists but Google rejects the call", async () => {
    vi.stubEnv("GEMINI_API_KEY", "test-key");
    vi.stubGlobal("fetch", vi.fn(async () => new Response("denied", { status: 403 })));
    const app = buildApp();
    const botId = await provisionedBot(app);
    const bytes = Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.alloc(2000, 7)]);
    const res = await app.inject({
      method: "POST", url: "/c/ingest", headers: { authorization: clientAuth },
      payload: { botId, key: "scan-badkey", ingest: { source: "pdf", content: bytes.toString("base64"), contentType: null } },
    });
    expect(res.statusCode).toBe(422);
    expect(res.json().code).toBe("ocr_failed");
  });

  it("still ingests text PDFs directly without OCR", async () => {
    const app = buildApp();
    const botId = await provisionedBot(app);
    const bytes = Buffer.from("%PDF-1.4\nOur warranty covers manufacturing defects for one year.\n");
    const res = await app.inject({
      method: "POST", url: "/c/ingest", headers: { authorization: clientAuth },
      payload: { botId, key: "warranty", ingest: { source: "pdf", content: bytes.toString("base64"), contentType: null } },
    });
    expect(res.statusCode).toBe(201);
  });
});

describe("optional crawl + auto-infer website identity", () => {
  it("crawls same-origin pages only and drafts an identity for client review", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: unknown) => {
      const u = String(url);
      if (u === "https://example.com/other") {
        return new Response("<html><body><p>Shipping is free over $50.</p></body></html>", { status: 200, headers: { "content-type": "text/html" } });
      }
      return new Response(
        '<html><body><h1>Acme Store</h1><p>We sell eco bottles with 30-day returns.</p><a href="/other">more</a><a href="https://evil.example.net/x">no</a></body></html>',
        { status: 200, headers: { "content-type": "text/html" } },
      );
    }));
    const app = buildApp();
    const botId = await provisionedBot(app);
    const crawl = await app.inject({
      method: "POST", url: "/c/crawl", headers: { authorization: clientAuth },
      payload: { botId, startUrl: "https://example.com/", maxPages: 5 },
    });
    expect(crawl.statusCode).toBe(201);
    expect(crawl.json().pages).toBeGreaterThanOrEqual(1);

    const identity = await app.inject({ method: "GET", url: `/c/website-identity?botId=${botId}`, headers: { authorization: clientAuth } });
    expect(identity.statusCode).toBe(200);
    expect(identity.json().identity.name).toBe("example.com");
    expect(identity.json().identity.sources).toBeGreaterThanOrEqual(1);
    expect(identity.json().note).toMatch(/draft/i);
  });
});
