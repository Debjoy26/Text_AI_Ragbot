import { describe, expect, it } from "vitest";
import { buildApp } from "./index.js";

describe("server P0", () => {
  it("serves health with pinned chat model", async () => {
    const app = buildApp();
    const res = await app.inject({ method: "GET", url: "/health" });
    expect(res.statusCode).toBe(200);
    expect(res.json().model).toBe("gemini-3.5-flash-lite");
    expect(typeof res.json().version).toBe("string");
    expect(typeof res.json().commit).toBe("string");
  });

  it("rejects chat without a valid session (no LLM call)", async () => {
    const app = buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/v/chat",
      payload: {
        sessionToken: "bogus",
        message: "x".repeat(4001),
        idempotencyKey: "550e8400-e29b-41d4-a716-446655440000",
      },
    });
    expect([400, 401]).toContain(res.statusCode);
  });

  it("reports readiness (memory backend is always ready)", async () => {
    const app = buildApp();
    const res = await app.inject({ method: "GET", url: "/ready" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ ready: true, backend: "memory" });
  });
});
