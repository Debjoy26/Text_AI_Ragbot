import { describe, expect, it } from "vitest";
import { EMBEDDING_DIMENSIONS, FakeLlmProvider, FakeOcrProvider, GeminiLlmProvider, GeminiOcrProvider, extractKeyTopics } from "./index.js";

describe("fake llm provider", () => {
  it("embeds at pinned dimensions deterministically", async () => {
    const llm = new FakeLlmProvider();
    const [a, b] = await llm.embed({ texts: ["hello", "hello"] });
    expect(a).toHaveLength(EMBEDDING_DIMENSIONS);
    expect(a).toEqual(b);
  });

  it("refuses model-final history", async () => {
    const llm = new FakeLlmProvider();
    await expect(
      llm.generate({ history: [{ role: "assistant", content: "x" }] }),
    ).rejects.toThrow(/user turn/);
  });

  it("moderates test pattern", async () => {
    const llm = new FakeLlmProvider();
    expect((await llm.moderate("please blockme")).blocked).toBe(true);
    expect((await llm.moderate("hello")).blocked).toBe(false);
  });

  it("extracts topics from the site's own words, not a fixed list", () => {
    const shopText = "Acme Store sells eco-friendly bottles and bags. Products include water bottles. Prices start at $10. Services: fast delivery.";
    const shop = extractKeyTopics(shopText, 4);
    expect(shop.length).toBeGreaterThan(0);
    // Every topic must actually occur in the site's own text (grounded, never invented)
    for (const t of shop) expect(shopText.toLowerCase()).toContain(t.toLowerCase());
    // Repeated words win purely on frequency
    expect(shop).toContain("Bottles");
    const uni = extractKeyTopics("Greenfield University offers BSc Computer Science. Eligibility requires a diploma. Fees $5000 per year.", 4);
    expect(uni).toContain("Eligibility");
    // No site-specific hardcoding: unknown domains yield their own words
    const misc = extractKeyTopics("Harbor Marina rents kayaks and paddleboards by the hour. Life jackets included.", 4);
    expect(misc.length).toBeGreaterThan(0);
    expect(misc).toContain("Kayaks");
  });

  it("live Gemini provider maps roles, system instructions, and batches embeddings", async () => {
    const seen: { url: string; body: unknown }[] = [];
    const fetchImpl = (async (url: unknown, init?: { body?: string }) => {
      const u = String(url);
      const body = init?.body ? (JSON.parse(init.body as string) as Record<string, unknown>) : {};
      seen.push({ url: u, body });
      if (u.includes("batchEmbedContents")) {
        const reqs = (body.requests as unknown[]).length;
        return new Response(
          JSON.stringify({ embeddings: Array.from({ length: reqs }, () => ({ values: [0.1, 0.2, 0.3] })) }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "live answer" }] } }] }), { status: 200 });
    }) as unknown as typeof fetch;
    const llm = new GeminiLlmProvider("k", { chatModel: "m-chat", embeddingModel: "m-emb", fetchImpl });

    const out = await llm.generate({
      history: [
        { role: "system", content: "Be helpful." },
        { role: "user", content: "hi" },
        { role: "assistant", content: "hello" },
        { role: "user", content: "thanks" },
      ],
    });
    expect(out).toBe("live answer");
    const genCall = seen.find((s) => s.url.includes(":generateContent"))!;
    expect(genCall.url).toContain("m-chat:generateContent");
    const genBody = genCall.body as { systemInstruction: { parts: { text: string }[] }; contents: { role: string }[] };
    expect(genBody.systemInstruction.parts[0].text).toBe("Be helpful.");
    expect(genBody.contents.map((c) => c.role)).toEqual(["user", "model", "user"]);

    const vecs = await llm.embed({ texts: ["a", "b"], taskType: "RETRIEVAL_DOCUMENT" });
    expect(vecs).toEqual([[0.1, 0.2, 0.3], [0.1, 0.2, 0.3]]);
    const embCall = seen.find((s) => s.url.includes("batchEmbedContents"))!;
    expect(embCall.url).toContain("m-emb:batchEmbedContents");
    const embBody = embCall.body as { requests: { taskType: string; model: string; content: unknown }[] };
    expect(embBody.requests).toHaveLength(2);
    expect(embBody.requests[0].taskType).toBe("RETRIEVAL_DOCUMENT");
    expect(embBody.requests[0].model).toBe("models/m-emb");

    expect((await llm.moderate("please blockme")).blocked).toBe(true);
    expect((await llm.moderate("hello")).blocked).toBe(false);
    await expect(llm.generate({ history: [{ role: "assistant", content: "x" }] })).rejects.toThrow(/user turn/);
  });

  it("formats the pinned Gemini Embedding 2 requests for queries and documents", async () => {
    const batches: unknown[] = [];
    const values = Array<number>(EMBEDDING_DIMENSIONS).fill(0.1);
    const fetchImpl: typeof fetch = async (_url, init) => {
      batches.push(JSON.parse(String(init?.body)) as unknown);
      return Response.json({ embeddings: [{ values }] });
    };
    const llm = new GeminiLlmProvider("k", { fetchImpl });

    await expect(llm.embed({ texts: ["How long do returns take?"], taskType: "RETRIEVAL_QUERY" })).resolves.toEqual([values]);
    await expect(llm.embed({ texts: ["Returns are accepted within 30 days."], taskType: "RETRIEVAL_DOCUMENT" })).resolves.toEqual([values]);

    expect(batches).toEqual([
      {
        requests: [{
          model: "models/gemini-embedding-2",
          content: { parts: [{ text: "task: question answering | query: How long do returns take?" }] },
          outputDimensionality: EMBEDDING_DIMENSIONS,
        }],
      },
      {
        requests: [{
          model: "models/gemini-embedding-2",
          content: { parts: [{ text: "title: none | text: Returns are accepted within 30 days." }] },
          outputDimensionality: EMBEDDING_DIMENSIONS,
        }],
      },
    ]);
  });

  it("live Gemini provider surfaces HTTP and API errors instead of hallucinating", async () => {
    const httpFail = (async () => new Response("nope", { status: 500 })) as unknown as typeof fetch;
    await expect(new GeminiLlmProvider("k", { fetchImpl: httpFail }).generate({ history: [{ role: "user", content: "hi" }] })).rejects.toThrow(/generate failed: 500/);
    await expect(new GeminiLlmProvider("k", { fetchImpl: httpFail }).embed({ texts: ["hi"] })).rejects.toThrow(/embed failed: 500/);
    const emptyOk = (async () => new Response(JSON.stringify({ candidates: [{}] }), { status: 200 })) as unknown as typeof fetch;
    await expect(new GeminiLlmProvider("k", { fetchImpl: emptyOk }).generate({ history: [{ role: "user", content: "hi" }] })).rejects.toThrow(/empty generation/);
    const shortOk = (async () => new Response(JSON.stringify({ embeddings: [{ values: [0.1] }] }), { status: 200 })) as unknown as typeof fetch;
    await expect(new GeminiLlmProvider("k", { fetchImpl: shortOk }).embed({ texts: ["a", "b"] })).rejects.toThrow(/wrong count/);
  });

  it("fake OCR reports empty (local has no engine) and Gemini OCR parses REST text", async () => {
    expect(await new FakeOcrProvider().extractText()).toBe("");
    const seen: unknown[][] = [];
    const fetchImpl = (async (url: unknown) => {
      seen.push([url]);
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "scanned hello" }] } }] }), { status: 200 });
    }) as unknown as typeof fetch;
    const out = await new GeminiOcrProvider("k", "m", fetchImpl).extractText(new Uint8Array([1, 2, 3]));
    expect(out).toBe("scanned hello");
    expect(String(seen[0]?.[0])).toContain("m:generateContent");
  });

  it("structures overview answers and never leaks UI noise or prompt instructions", async () => {
    const llm = new FakeLlmProvider();
    const out = await llm.generate({
      history: [
        {
          role: "system",
          content: [
            "Rules:",
            "- Use ONLY the Approved knowledge below.",
            "Guidance: identify visitor intent before answering.",
            "Approved knowledge:",
            "- Debjoy Sarkar — Software Developer · AI/ML & Full-Stack Portfolio 01 Projects 02 Experience 03 Stack 00 entries clear ✕ no projects match that filter — try clearing it Colophon Let's make something good. copied",
          ].join("\n"),
        },
        { role: "user", content: "can you tell me about this website?" },
      ],
    });
    expect(out).toContain("On this site you can explore:");
    expect(out).toContain("Projects");
    expect(out).not.toMatch(/\d{2}\s+entries/);
    expect(out).not.toMatch(/match that filter/i);
    expect(out).not.toContain("Guidance:");
    expect(out).not.toMatch(/colophon/i);
  });

  it("treats reactions as chat, not knowledge dumps, and tolerates bare typos", async () => {
    const llm = new FakeLlmProvider();
    const sys = (k: string) => ({
      role: "system" as const,
      content: ["Rules:", "Approved knowledge:", `- ${k}`].join("\n"),
    });
    for (const q of ["niceee", "good", "ok got it", "awesome"]) {
      const out = await llm.generate({ history: [sys("Debjoy Sarkar — Software Developer portfolio."), { role: "user", content: q }] });
      expect(out).toMatch(/glad|great|awesome/i);
      expect(out).not.toContain("overview");
    }
    for (const q of ["thnak", "thnak you", "tnx"]) {
      const out = await llm.generate({ history: [sys("Debjoy Sarkar — Software Developer portfolio."), { role: "user", content: q }] });
      expect(out).toMatch(/welcome|anytime/i);
    }
  });

  it("never mistakes a question containing 'you' + 'the' for thanks", async () => {
    const llm = new FakeLlmProvider();
    const sys = (k: string) => ({
      role: "system" as const,
      content: ["Rules:", "Approved knowledge:", `- ${k}`].join("\n"),
    });
    // Regression: "the" is one edit from "thx" — must not trigger the thanks path.
    for (const q of [
      "can you tell me about the existing projects?",
      "can you explain the refund policy?",
      "what do you know about the team?",
    ]) {
      const out = await llm.generate({
        history: [sys("Acme Store sells eco-friendly bottles. Our refund policy allows returns within 30 days."), { role: "user", content: q }],
      });
      expect(out).not.toMatch(/You're welcome|Anytime|welcome!|Happy to help/);
    }
    // Genuine thanks still works — exact and typo'd.
    for (const q of ["thanks", "thank you so much", "thnak you", "thx"]) {
      const out = await llm.generate({ history: [sys("Acme Store sells eco-friendly bottles."), { role: "user", content: q }] });
      expect(out).toMatch(/welcome|anytime/i);
    }
  });

  it("collapses near-duplicate nav strips (≥85% word overlap), not just containment", async () => {
    const llm = new FakeLlmProvider();
    const a = "Debjoy Sarkar Software Developer portfolio Projects Experience Stack Contact about selected work and background details here";
    const b = "Debjoy Sarkar Software Developer portfolio Projects Experience Stack Contact about selected work and history details today";
    const out = await llm.generate({
      history: [
        { role: "system", content: ["Rules:", "Approved knowledge:", `- ${a}`, `- ${b}`].join("\n") },
        { role: "user", content: "Tell me more about Stack?" },
      ],
    });
    // Near-duplicates collapse to one nav-strip snippet → honest shallow reply, not a dump.
    expect(out).toContain("don't have detailed information about Stack");
    expect(out).not.toContain("Here's a quick overview");
    const times = out.split("Debjoy Sarkar").length - 1;
    expect(times).toBe(0);
  });

  it("treats a typo'd overview ask as an overview, not a dump", async () => {
    const llm = new FakeLlmProvider();
    const out = await llm.generate({
      history: [
        { role: "system", content: ["Rules:", "Approved knowledge:", "- Debjoy Sarkar — Software Developer portfolio. Stack covers React."].join("\n") },
        { role: "user", content: "tell me about this websit" },
      ],
    });
    expect(out).toContain("On this site you can explore:");
  });

  it("collapses the same nav strip repeated across chunks instead of pasting it twice", async () => {
    const llm = new FakeLlmProvider();
    const blob = "Debjoy Sarkar — Software Developer portfolio nav text here. Visit for more.";
    const out = await llm.generate({
      history: [
        { role: "system", content: ["Rules:", "Approved knowledge:", `- ${blob}`, "- Debjoy Sarkar — Software Developer portfolio nav text here."].join("\n") },
        { role: "user", content: "Tell me more about Stack?" },
      ],
    });
    // Single surviving snippet → short-answer path, not the multi-bullet dump.
    expect(out).toMatch(/Want me to go deeper|Want more detail|Happy to dig deeper/);
    expect(out).not.toContain("Here's a quick overview");
    const times = out.split("Debjoy Sarkar").length - 1;
    expect(times).toBeLessThanOrEqual(1);
  });

  it("answers an honest middle when the only hit is the nav strip, not a flat dump", async () => {
    const llm = new FakeLlmProvider();
    const blob = "Debjoy Sarkar — Software Developer portfolio nav text here. Stack, Projects, Experience, Software, Contact.";
    const out = await llm.generate({
      history: [
        { role: "system", content: ["Rules:", "Approved knowledge:", `- ${blob}`].join("\n") },
        { role: "user", content: "Tell me more about Projects?" },
      ],
    });
    expect(out).toContain("don't have detailed information about Projects");
    expect(out).toContain("On this site you can explore:");
    expect(out).not.toContain("Here's a quick overview");
  });

  it("still answers directly when the single hit is specific, not a strip", async () => {
    const llm = new FakeLlmProvider();
    const out = await llm.generate({
      history: [
        { role: "system", content: ["Rules:", "Approved knowledge:", "- Our refund policy allows returns within 30 days."].join("\n") },
        { role: "user", content: "What is the refund policy?" },
      ],
    });
    expect(out).toContain("30 days");
    expect(out).not.toContain("don't have detailed information");
  });

  it("does not repeat the blob as trailing detail on short overviews", async () => {
    const llm = new FakeLlmProvider();
    const out = await llm.generate({
      history: [
        { role: "system", content: ["Rules:", "Approved knowledge:", "- Debjoy Sarkar — Software Developer. Stack covers React."].join("\n") },
        { role: "user", content: "what is this website about" },
      ],
    });
    expect(out).toContain("On this site you can explore:");
    const times = out.split("Debjoy Sarkar").length - 1;
    expect(times).toBe(1);
  });

  it("hears stretched greetings and never leaks auto-generated provenance", async () => {
    const llm = new FakeLlmProvider();
    for (const q of ["heiii", "helloooo", "hiii"]) {
      const out = await llm.generate({ history: [{ role: "user", content: q }] });
      expect(out).toMatch(/How can I help|What can I|Ask me anything|Great to see|what's on your mind/);
    }
    const sys = (k: string) => ({
      role: "system" as const,
      content: ["Rules:", "Approved knowledge:", `- ${k}`].join("\n"),
    });
    const dump = "Website overview (auto-generated from 2 knowledge sources): Debjoy Sarkar — Software Developer portfolio. Stack covers React.";
    const out = await llm.generate({
      history: [sys(dump), { role: "user", content: "telll me in brief about this website" }],
    });
    expect(out).toContain("On this site you can explore:");
    expect(out).not.toContain("auto-generated");
  });
});
