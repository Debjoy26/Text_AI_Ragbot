/**
 * @ragbot/speech — provider-neutral speech adapters for V1 voice input.
 *
 * The server and widget program against `Transcriber` only. `FakeTranscriber`
 * is deterministic (same bytes → same transcript, zero network) so CI and
 * local dev never spend a paid call. The real adapter (V1.3, Gemini-key REST)
 * implements the same interface; swapping is a one-line wiring change.
 * Shape matches shared `TranscriptResult` structurally without importing it
 * (packages stay dependency-free; the server validates at the boundary).
 */

export interface Transcript {
  text: string;
  confidence: number | null;
}

export interface Transcriber {
  transcribe(audio: Uint8Array, mime: string, opts?: { language?: string }): Promise<Transcript>;
}

/** Deterministic canned transcripts — stable across runs, no network, no keys. */
const SAMPLES = [
  "What are your opening hours?",
  "Do you offer refunds within thirty days?",
  "Tell me about your most popular product.",
];

export class FakeTranscriber implements Transcriber {
  async transcribe(audio: Uint8Array, mime: string): Promise<Transcript> {
    if (audio.length === 0) return { text: "", confidence: null };
    let hash = 0;
    for (let i = 0; i < mime.length; i++) hash = (hash * 31 + mime.charCodeAt(i)) >>> 0;
    for (let i = 0; i < audio.length; i++) hash = (hash * 31 + audio[i]) >>> 0;
    return { text: SAMPLES[hash % SAMPLES.length], confidence: 0.99 };
  }
}

const TRANSCRIBE_PROMPT =
  "Transcribe this audio clip exactly. Return only the spoken words as plain text. If there is no intelligible speech, return an empty string.";

/** Google's error body (no secrets in it). Capped so logs stay readable. */
async function safeErrorDetail(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as { error?: { message?: string; status?: string } };
    const detail = body?.error?.message ?? body?.error?.status ?? "";
    return String(detail).slice(0, 300);
  } catch {
    return "";
  }
}

/**
 * Gemini REST transcription (no extra deps — plain fetch). Paid calls happen
 * only when the server selects this adapter for an explicit visitor clip;
 * tests and CI stub `fetchImpl`, so zero spend there. Model pin mirrors the
 * chat model (`CHAT_MODEL` in @ragbot/llm) — 2.5-series names 404 for new
 * keys, so this must track the pinned current model, not a hardcoded 2.x.
 */
export class GeminiTranscriber implements Transcriber {
  constructor(
    private readonly apiKey: string,
    private readonly model = "gemini-3.5-flash-lite",
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async transcribe(audio: Uint8Array, mime: string, opts?: { language?: string }): Promise<Transcript> {
    // Optional BCP-47 hint (e.g. "bn"): steers mixed-language clips toward the
    // right script without ever translating — transcription stays verbatim.
    const prompt = opts?.language
      ? `${TRANSCRIBE_PROMPT} The speaker uses ${opts.language}; keep every language and script as heard.`
      : TRANSCRIBE_PROMPT;
    const res = await this.fetchImpl(
      `https://generativelanguage.googleapis.com/v1beta/models/${this.model}:generateContent?key=${encodeURIComponent(this.apiKey)}`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          contents: [
            {
              parts: [
                { text: prompt },
                { inlineData: { mimeType: mime, data: Buffer.from(audio).toString("base64") } },
              ],
            },
          ],
        }),
      },
    );
    if (!res.ok) throw new Error(`transcribe failed: ${res.status} ${await safeErrorDetail(res)}`);
    const body = (await res.json()) as {
      candidates?: { content?: { parts?: { text?: string }[] } }[];
      error?: { message?: string };
    };
    if (body.error) throw new Error(`transcribe failed: ${body.error.message}`);
    const text = (body.candidates ?? [])
      .flatMap((c) => c.content?.parts ?? [])
      .map((p) => p.text ?? "")
      .join("")
      .trim();
    return { text, confidence: null };
  }
}
