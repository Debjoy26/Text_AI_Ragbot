import { describe, expect, it } from "vitest";
import { cleanIngestText, isValidOutput } from "./rag.js";
import { buildApp } from "../index.js";
import { ingestDocument } from "./rag.js";
import { FakeLlmProvider } from "@ragbot/llm";

const TID = "99999999-9999-9999-9999-999999999999";
const clientAuth = (t: string) => `Bearer test-client:${t}:owner`;
const PROVIDER = "Bearer test-provider";

describe("P1 raw leak prevention (§20: domain-agnostic extraction)", () => {
  it("strips script/style generically before embedding (no raw leak)", async () => {
    const html = `<html><head><style>.hidden{color:red}</style></head><body><script>const x = row.dataset.tags; row.classList.toggle('hidden');</script><h1>Acme Store — Eco Products</h1><p>We sell eco-friendly bottles and bags. Returns within 30 days.</p></body></html>`;
    const cleaned = cleanIngestText(html, "text/html");
    expect(cleaned).not.toContain("classList");
    expect(cleaned).not.toContain("row.dataset");
    expect(cleaned).not.toContain(".hidden{");
    expect(cleaned).toContain("Acme Store");
    expect(cleaned).toContain("30 days");
    expect(isValidOutput(cleaned)).toBe(true);
  });

  it("generic JSON dump is humanized, not leaked as raw keys", async () => {
    const dump = `{ slug: "warehouse", title: "Warehouse Intelligence Platform", desc: "Inventory prediction platform.", impact: "Forecasting + spatial view.", live:"", source:"" }, { slug: "yolo", title: "YOLO Object Detection", desc: "Real-time detection.", what: "Detects objects via OpenCV." }`;
    const cleaned = cleanIngestText(dump, null);
    expect(cleaned).not.toContain("slug:");
    expect(cleaned).toContain("Inventory prediction");
    expect(isValidOutput(cleaned)).toBe(true);
  });

  it("no valid output leaks code for casual queries", async () => {
    const app = buildApp();
    // Provision tenant/bot
    await app.inject({
      method: "POST", url: "/c/requests", headers: { authorization: clientAuth(TID) },
      payload: { profile: { primaryEmail: "owner@example.com", orgName: null, industry: null, websiteUrls: ["https://example.com"], country: null, timezone: null, logoUrl: null, brandColor: null, billingName: null, billingEmail: null, billingPhone: null, billingAddress: null, taxNumber: null, contactCard: null, termsVersion: "v1", termsAcceptedAt: new Date().toISOString() }, intendedUse: null, expectedTraffic: null, plannedSources: null, requestedPlan: null },
    });
    const req = [...app.stores.requests.values()].find((r) => r.tenantId === TID)!;
    const approved = await app.inject({ method: "POST", url: `/p/requests/${req.id}/approve`, headers: { authorization: PROVIDER }, payload: {} });
    const { botId, publicWidgetId } = approved.json().provisioned as { botId: string; publicWidgetId: string };
    await app.inject({ method: "POST", url: `/c/bots/${botId}/origins`, headers: { authorization: clientAuth(TID) }, payload: { origin: "example.com" } });
    // Ingest raw HTML + JSON-like portfolio dump via direct store (bypasses /c/ingest cleaning? but ingestDocument now cleans)
    const llm = new FakeLlmProvider();
    const embedder = { embed: (texts: string[]) => llm.embed({ texts }) };
    await ingestDocument(app.knowledge, embedder, {
      jobId: "leak-job-1", docId: "leak-doc-1", tenantId: TID, botId, key: "page", source: "text",
      text: `<script>function applyFilter(){ row.classList.toggle('hidden'); visibleCountEl.textContent = String(visible); }</script><div>Acme Store sells eco bottles.</div> { slug: "warehouse", title: "Warehouse Intelligence Platform", desc: "Inventory prediction." }`,
    });
    const session = await app.inject({ method: "POST", url: "/v/session", payload: { publicWidgetId, origin: "example.com", challenge: "test-turnstile-pass" } });
    const token = session.json().sessionToken as string;
    const queries = [
      { q: "how are you?", key: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" },
      { q: "What's up?", key: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb" },
      { q: "What is this website about?", key: "cccccccc-cccc-4ccc-8ccc-cccccccccccc" },
      { q: "Tell me about this website.", key: "dddddddd-dddd-4ddd-8ddd-dddddddddddd" },
    ];
    for (const { q, key } of queries) {
      const res = await app.inject({ method: "POST", url: "/v/chat", headers: { origin: "https://example.com" }, payload: { sessionToken: token, message: q, idempotencyKey: key } });
      const reply: string = res.json().reply as string;
      expect(reply).not.toContain("classList");
      expect(reply).not.toContain("row.dataset");
      expect(reply).not.toContain("visibleCountEl");
      expect(reply).not.toContain("slug:");
      expect(reply).not.toContain(".hidden{");
      expect(isValidOutput(reply)).toBe(true);
      // ChatGPT-like natural for casual: how are you should be friendly, not raw knowledge
      if (/how are you|what's up/i.test(q)) {
        expect(reply).toMatch(/doing well|assistant for this site/i);
      }
    }
  });

  it("low-quality code chunks are dropped at ingest, not searchable", async () => {
    const { KnowledgeStore } = await import("./rag.js");
    const store = new KnowledgeStore();
    const llm = new FakeLlmProvider();
    const embedder = { embed: (texts: string[]) => llm.embed({ texts }) };
    await ingestDocument(store, embedder, {
      jobId: "lq-job", docId: "lq-doc", tenantId: TID, botId: "bot-lq", key: "k", source: "text",
      text: `const x = row.dataset.tags; row.classList.toggle('hidden'); visibleCountEl.textContent = "00";`,
    });
    // Ingest should have filtered -> empty or no active doc
    const active = store.activeDocs(TID, "bot-lq");
    expect(active.length === 0 || active[0].chunks.every((c) => !/classList/.test(c.text))).toBe(true);
  });
});
