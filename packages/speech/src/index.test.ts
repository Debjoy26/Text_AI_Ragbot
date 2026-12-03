import { afterEach, describe, expect, it, vi } from "vitest";
import { FakeTranscriber, GeminiTranscriber } from "./index.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("FakeTranscriber", () => {
  it("returns empty text for empty audio (Try-again path)", async () => {
    const out = await new FakeTranscriber().transcribe(new Uint8Array(0), "audio/webm");
    expect(out).toEqual({ text: "", confidence: null });
  });

  it("is deterministic: same bytes give the same transcript", async () => {
    const fx = new FakeTranscriber();
    const bytes = new Uint8Array([1, 2, 3, 4, 5]);
    const a = await fx.transcribe(bytes, "audio/webm");
    const b = await fx.transcribe(bytes, "audio/webm");
    expect(a).toEqual(b);
    expect(a.text.length).toBeGreaterThan(0);
    expect(a.confidence).toBe(0.99);
  });

  it("varies output with content (not a single canned string)", async () => {
    const fx = new FakeTranscriber();
    const texts = new Set<string>();
    for (let i = 1; i <= 12; i++) {
      texts.add((await fx.transcribe(new Uint8Array(i).fill(i), "audio/webm")).text);
    }
    expect(texts.size).toBeGreaterThan(1);
  });
});

describe("GeminiTranscriber (stubbed REST — zero spend)", () => {
  it("returns the transcript text from candidates", async () => {
    vi.stubGlobal("fetch", vi.fn(async () =>
      new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "do you offer refunds?" }] } }] }), { status: 200 }),
    ));
    const out = await new GeminiTranscriber("k").transcribe(new Uint8Array([1, 2, 3]), "audio/webm");
    expect(out).toEqual({ text: "do you offer refunds?", confidence: null });
  });

  it("throws status-only errors (never the key) on rejection", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("denied", { status: 403 })));
    await expect(new GeminiTranscriber("k").transcribe(new Uint8Array([1]), "audio/webm")).rejects.toThrow("transcribe failed: 403");
  });

  it("returns empty text when the model finds no speech", async () => {
    vi.stubGlobal("fetch", vi.fn(async () =>
      new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "  " }] } }] }), { status: 200 }),
    ));
    const out = await new GeminiTranscriber("k").transcribe(new Uint8Array([9]), "audio/webm");
    expect(out.text).toBe("");
  });

  it("forwards a language hint into the prompt without translating", async () => {
    let sentBody = "";
    vi.stubGlobal("fetch", vi.fn(async (_url: unknown, init: { body?: unknown }) => {
      sentBody = String(init.body ?? "");
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "ashakori bhalo achho?" }] } }] }), { status: 200 });
    }));
    const out = await new GeminiTranscriber("k").transcribe(new Uint8Array([1, 2]), "audio/webm", { language: "bn" });
    expect(out.text).toBe("ashakori bhalo achho?");
    expect(sentBody).toContain("bn");
    expect(sentBody).not.toContain("translat");
  });
});
