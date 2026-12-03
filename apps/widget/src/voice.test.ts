// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { bytesToBase64, pickMime, VoiceRecorder, VOICE_MIMES } from "./voice.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("voice capture helpers", () => {
  it("reports unsupported when MediaRecorder is absent", () => {
    expect(pickMime()).toBeNull();
    expect(() => new VoiceRecorder()).toThrow("unsupported");
  });

  it("picks the first supported MIME from the allowlist", () => {
    vi.stubGlobal("MediaRecorder", { isTypeSupported: (m: string) => m === "audio/mp4" });
    expect(pickMime()).toBe("audio/mp4");
    expect(VOICE_MIMES).toContain("audio/webm");
  });

  it("round-trips bytes through base64", () => {
    const bytes = new Uint8Array([0, 1, 2, 250, 255]);
    const b64 = bytesToBase64(bytes);
    const back = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    expect(back).toEqual(bytes);
  });

  it("refuses to start without getUserMedia", async () => {
    vi.stubGlobal("MediaRecorder", { isTypeSupported: () => true });
    const rec = new VoiceRecorder("audio/webm");
    await expect(rec.start()).rejects.toThrow("unsupported");
  });
});
