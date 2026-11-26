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
});
