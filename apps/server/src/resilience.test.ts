import { describe, expect, it, vi } from "vitest";
import { Breaker } from "./resilience.js";
import { log } from "./logger.js";

describe("circuit breaker", () => {
  it("opens after threshold failures, half-opens after cooldown, closes on success", async () => {
    let now = 0;
    const breaker = new Breaker(2, 1000, () => now);
    await expect(breaker.run(async () => "ok")).resolves.toBe("ok");
    await expect(breaker.run(async () => { throw new Error("x"); })).rejects.toThrow("x");
    await expect(breaker.run(async () => { throw new Error("x"); })).rejects.toThrow("x");
    expect(breaker.current).toBe("open");
    await expect(breaker.run(async () => "never")).rejects.toThrow(/circuit open/);
    now += 1001;
    expect(breaker.current).toBe("half-open");
    await expect(breaker.run(async () => "recovered")).resolves.toBe("recovered");
    expect(breaker.current).toBe("closed");
  });

  it("re-opens when the half-open trial fails", async () => {
    let now = 0;
    const breaker = new Breaker(1, 1000, () => now);
    await expect(breaker.run(async () => { throw new Error("x"); })).rejects.toThrow();
    expect(breaker.current).toBe("open");
    now += 1001;
    await expect(breaker.run(async () => { throw new Error("y"); })).rejects.toThrow("y");
    expect(breaker.current).toBe("open");
  });
});

describe("structured logger", () => {
  it("emits timestamped JSON lines with level and message", () => {
    const spy = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      log("info", "hello", { botId: "b1" });
      const line = JSON.parse(spy.mock.calls[0][0] as string) as Record<string, unknown>;
      expect(line.level).toBe("info");
      expect(line.msg).toBe("hello");
      expect(line.botId).toBe("b1");
      expect(typeof line.ts).toBe("string");
    } finally {
      spy.mockRestore();
    }
  });
});
