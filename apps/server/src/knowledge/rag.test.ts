import { describe, expect, it, vi } from "vitest";
import {
  assertSafeUrl,
  chunkText,
  citationsValid,
  fetchTextWithGuards,
  ingestDocument,
  KnowledgeStore,
  searchActive,
} from "./rag.js";

const TENANT_A = "11111111-1111-1111-1111-111111111111";
const TENANT_B = "22222222-2222-2222-2222-222222222222";

const fakeEmbedder = {
  embed: async (texts: string[]) =>
    texts.map((t) => {
      const v = new Array(8).fill(0);
      let h = 7;
      for (const c of t) h = (h * 31 + c.charCodeAt(0)) % 997;
      v[h % 8] = 1;
      return v;
    }),
};

describe("chunking", () => {
  it("keeps short docs whole and splits long ones with overlap", () => {
    expect(chunkText("hello")).toHaveLength(1);
    const long = `${"a".repeat(900)}\n\n${"b".repeat(900)}`;
    const chunks = chunkText(long);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((c) => c.text.length <= 1000)).toBe(true);
    expect(chunks[1].text).toContain("b");
  });
});

describe("SSRF guards", () => {
  const blocked = [
    "http://localhost/x",
    "http://localhost:3000/x",
    "http://foo.localhost/x",
    "http://x.local/x",
    "http://169.254.169.254/latest",
    "http://10.0.0.5/x",
    "http://192.168.1.1/x",
    "http://172.16.9.9/x",
    "http://127.0.0.1/x",
    "http://0.0.0.0/x",
    "http://[::1]/x",
    "ftp://example.com/x",
    "http://user:pass@example.com/x",
  ];
  for (const url of blocked) {
    it(`blocks ${url}`, () => {
      expect(() => assertSafeUrl(url)).toThrow();
    });
  }
  it("allows public https", () => {
    expect(assertSafeUrl("https://example.com/docs").hostname).toBe("example.com");
  });
  it("rejects DNS rebinding to private addresses", async () => {
    await expect(
      fetchTextWithGuards("https://example.com/x", {
        lookupIps: async () => ["10.1.2.3"],
        fetchImpl: (async () => {
          throw new Error("must not fetch");
        }) as typeof fetch,
      }),
    ).rejects.toThrow(/blocked address/);
  });
  it("rejects redirect chains to blocked hosts and enforces size caps", async () => {
    const redirectFetch = (async () =>
      new Response(null, {
        status: 302,
        headers: { location: "http://169.254.169.254/x" },
      })) as typeof fetch;
    await expect(
      fetchTextWithGuards("https://example.com/x", { fetchImpl: redirectFetch }),
    ).rejects.toThrow(/blocked/);
    const bigFetch = (async () =>
      new Response("x".repeat(100), { status: 200 })) as typeof fetch;
    await expect(
      fetchTextWithGuards("https://example.com/x", { fetchImpl: bigFetch, maxBytes: 10 }),
    ).rejects.toThrow(/too large/);
  });
});

describe("fetch resilience (timeout + backoff)", () => {
  it("retries transient failures with exponential backoff, then succeeds", async () => {
    const sleeps: number[] = [];
    let calls = 0;
    const flaky = (async () => {
      calls++;
      if (calls < 3) throw new Error("socket hang up");
      return new Response("recovered", { status: 200 });
    }) as typeof fetch;
    const out = await fetchTextWithGuards("https://example.com/x", {
      fetchImpl: flaky,
      retries: 3,
      baseDelayMs: 10,
      sleep: async (ms) => { sleeps.push(ms); },
    });
    expect(out.text).toBe("recovered");
    expect(calls).toBe(3);
    expect(sleeps).toEqual([10, 20]);
  });

  it("aborts hung requests instead of waiting forever", async () => {
    const hanging = ((_url: string, init?: { signal?: AbortSignal }) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
      })) as unknown as typeof fetch;
    await expect(
      fetchTextWithGuards("https://example.com/x", {
        fetchImpl: hanging,
        timeoutMs: 20,
        retries: 0,
      }),
    ).rejects.toThrow();
  });
});

describe("atomic activation + tenant isolation", () => {
  it("carries optional page titles and section headings into each stored chunk", async () => {
    const store = new KnowledgeStore();
    const embed = vi.fn(fakeEmbedder.embed);
    await ingestDocument(store, { embed }, {
      jobId: "structured-job", docId: "structured-doc", tenantId: TENANT_A, botId: "bot",
      key: "page", source: "url",
      text: `<title>Help &amp; support</title><script>"<h2>Hidden content</h2>"</script>
        <h2><span>Returns</span></h2><p>${"Returns are accepted within 30 days. ".repeat(45)}</p>
        <h2>Delivery</h2><p>3 days.</p>`,
    });
    const texts = store.docs.get("structured-doc")?.chunks.map(({ text }) => text) ?? [];
    expect(texts.slice(0, -1).length).toBeGreaterThan(1);
    expect(texts.slice(0, -1).every((text) => text.startsWith("Help & support — Returns\n") && text.length <= 1000)).toBe(true);
    expect(texts.at(-1)).toBe("Help & support — Delivery\n3 days.");
    expect(texts.join(" ")).not.toContain("Hidden content");
    expect(embed).toHaveBeenCalledWith(texts);
  });

  it("recovers an exact identifier outside the vector top three and keeps semantic matches for paraphrases", async () => {
    const store = new KnowledgeStore();
    const add = (jobId: string, text: string, embedding: number[], tenantId = TENANT_A, botId = "bot") =>
      ingestDocument(store, { embed: async () => [embedding] }, {
        jobId, docId: jobId, tenantId, botId, key: jobId, source: "text", text,
      });
    await add("exact", "For E-104, restore the network connection.", [0, 1]);
    await add("similar-1", "For E-105, restart the device.", [1, 0]);
    await add("similar-2", "For E-106, inspect the cable.", [1, 0]);
    await add("similar-3", "For E-107, reboot the router.", [1, 0]);
    await add("other-tenant", "E-104 indicates a different network fault.", [1, 0], TENANT_B);
    await add("other-bot", "E-104 has a different answer on this site.", [1, 0], TENANT_A, "other");
    const scope = { tenantId: TENANT_A, botId: "bot", topK: 3 };
    expect(searchActive(store, { ...scope, queryEmbedding: [1, 0] }).map(({ jobId }) => jobId)).not.toContain("exact");
    const hybrid = searchActive(store, { ...scope, queryEmbedding: [1, 0], queryText: "What does E–104 mean?" });
    expect(hybrid[0]?.jobId).toBe("exact");
    expect(hybrid.map(({ jobId }) => jobId)).not.toContain("other-tenant");
    expect(hybrid.map(({ jobId }) => jobId)).not.toContain("other-bot");
    expect(searchActive(store, { ...scope, queryEmbedding: [0, 1], queryText: "How can I get back online?" })[0]?.jobId).toBe("exact");
    expect(searchActive(store, { ...scope, queryEmbedding: [0, 0], queryText: "What is a violin?" })).toEqual([]);
  });

  it("failed ingest never replaces the active set", async () => {
    const store = new KnowledgeStore();
    const ok = await ingestDocument(store, fakeEmbedder, {
      jobId: "j1",
      docId: "d1",
      tenantId: TENANT_A,
      botId: "bot1",
      key: "k",
      source: "text",
      text: "first version content here",
    });
    expect(ok.status).toBe("active");
    const failing = {
      embed: async () => {
        throw new Error("provider down");
      },
    };
    const bad = await ingestDocument(store, failing, {
      jobId: "j2",
      docId: "d2",
      tenantId: TENANT_A,
      botId: "bot1",
      key: "k",
      source: "text",
      text: "second version content here",
    });
    expect(bad.status).toBe("failed");
    const [qv] = await fakeEmbedder.embed(["first version content here"]);
    const hits = searchActive(store, {
      tenantId: TENANT_A,
      botId: "bot1",
      queryEmbedding: qv,
    });
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0].jobId).toBe("j1");
    expect(citationsValid(store, TENANT_A, "bot1", hits)).toBe(true);
  });

  it("replacement supersedes atomically and bumps version", async () => {
    const store = new KnowledgeStore();
    await ingestDocument(store, fakeEmbedder, {
      jobId: "j1",
      docId: "d1",
      tenantId: TENANT_A,
      botId: "bot1",
      key: "k",
      source: "text",
      text: "version one",
    });
    await ingestDocument(store, fakeEmbedder, {
      jobId: "j2",
      docId: "d2",
      tenantId: TENANT_A,
      botId: "bot1",
      key: "k",
      source: "text",
      text: "version two replaces one",
    });
    expect(store.docs.get("d1")?.status).toBe("superseded");
    expect(store.docs.get("d2")?.version).toBe(2);
    const stale = [{ jobId: "j1", chunkIndex: 0, text: "x", score: 1 }];
    expect(citationsValid(store, TENANT_A, "bot1", stale)).toBe(false);
  });

  it("search never crosses tenants or bots", async () => {
    const store = new KnowledgeStore();    await ingestDocument(store, fakeEmbedder, {
      jobId: "ja",
      docId: "da",
      tenantId: TENANT_A,
      botId: "botA",
      key: "k",
      source: "text",
      text: "tenant A secret recipe text",
    });
    await ingestDocument(store, fakeEmbedder, {
      jobId: "jb",
      docId: "db",
      tenantId: TENANT_B,
      botId: "botB",
      key: "k",
      source: "text",
      text: "tenant B secret recipe text",
    });
    const [q] = await fakeEmbedder.embed(["tenant B secret recipe text"]);
    const bHits = searchActive(store, { tenantId: TENANT_B, botId: "botB", queryEmbedding: q, topK: 10 });
    expect(bHits.length).toBeGreaterThan(0);
    for (const h of bHits) {
      expect(h.jobId).not.toBe("ja");
      expect(h.jobId).toBe("jb");
    }
    expect(
      searchActive(store, { tenantId: TENANT_A, botId: "other-bot", queryEmbedding: q }),
    ).toHaveLength(0);
    expect(vi.fn().mock.calls.length).toBe(0);
  });
});
