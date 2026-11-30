import { describe, expect, it } from "vitest";
import { FakeLlmProvider } from "@ragbot/llm";
import { ingestDocument, isValidOutput, KnowledgeStore, searchActive } from "./rag.js";

// 7-site matrix harness (§21): same engine, 7 unrelated website types.
// Synthetic knowledge per type; asserts tenant isolation + no raw leak + overview retrievable.
// E-commerce, university, healthcare, SaaS, corporate, news, portfolio.
const SITES = [
  { name: "ecommerce", text: "Acme Store sells eco-friendly bottles and bags. Products include water bottles. Prices start at $10. 30-day returns. Contact support@example.com." },
  { name: "university", text: "Greenfield University offers BSc Computer Science. Eligibility requires high school diploma. Fees $5000 per year. Apply via admissions@example.edu. Courses include AI and databases." },
  { name: "healthcare", text: "CityCare Hospital provides cardiology and pediatrics services. Visiting hours 9 to 5. For appointments contact care@example.org. Emergency call 911." },
  { name: "saas", text: "Flowboard SaaS helps teams plan sprints. Features include kanban boards and integrations. Setup takes 5 minutes. Pricing starts at $12 per user. Docs at help.flowboard.example." },
  { name: "corporate", text: "Initech Corp provides consulting and cloud migration services for enterprises. Contact sales@initech.example. Offices in Mumbai and Singapore." },
  { name: "news", text: "Daily Pulse covers technology and business news. Today's top story: AI regulation update. Subscribe for daily newsletter at news@example.com." },
  { name: "portfolio", text: "Debjoy Sarkar builds web apps and ML tools. Projects include RAGbot chatbot and SensiTour travel guide. Contact debjoy@example.com for collaborations." },
];

describe("7-site matrix (generic engine, no per-site hardcode)", () => {
  it("each site answers overview from its own knowledge, never leaks another tenant", async () => {
    const llm = new FakeLlmProvider();
    const embedder = { embed: (texts: string[]) => llm.embed({ texts }) };
    const store = new KnowledgeStore();
    for (const [i, s] of SITES.entries()) {
      const tenantId = `aaaaaaaa-aaaa-4aaa-8aaa-${String(i).padStart(12, "0")}`;
      await ingestDocument(store, embedder, {
        jobId: `matrix-job-${s.name}`,
        docId: `matrix-doc-${s.name}`,
        tenantId,
        botId: `bot-${s.name}`,
        key: "site",
        source: "text",
        text: `This website is about ${s.text}`,
      });
    }
    for (const [i, s] of SITES.entries()) {
      const tenantId = `aaaaaaaa-aaaa-4aaa-8aaa-${String(i).padStart(12, "0")}`;
      const query = "What is this website about?";
      const [q] = await embedder.embed([query]);
      const hits = searchActive(store, { tenantId, botId: `bot-${s.name}`, queryEmbedding: q, queryText: query, topK: 3 });
      expect(hits.length).toBeGreaterThan(0);
      for (const h of hits) {
        expect(h.jobId).toBe(`matrix-job-${s.name}`);
        expect(isValidOutput(h.text)).toBe(true);
        expect(h.text).not.toMatch(/classList|querySelector|slug:/);
      }
      // Cross-tenant: other site query must not return this site's job
      const other = SITES[(i + 1) % SITES.length];
      const otherQuery = `Tell me about ${other.name}`;
      const [oq] = await embedder.embed([otherQuery]);
      const ohits = searchActive(store, { tenantId, botId: `bot-${s.name}`, queryEmbedding: oq, queryText: otherQuery, topK: 3 });
      for (const h of ohits) expect(h.jobId).toBe(`matrix-job-${s.name}`);
    }
  });
});
