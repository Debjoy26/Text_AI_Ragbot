import { describe, expect, it } from "vitest";
import { EMBEDDING_DIMENSIONS, FakeLlmProvider } from "./index.js";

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
});
