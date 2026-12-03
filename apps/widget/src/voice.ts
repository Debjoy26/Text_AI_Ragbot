/**
 * V1.5 voice input: browser-native capture only (MediaRecorder + getUserMedia).
 * No dependencies, no keys. Transcription happens server-side; this module
 * only records bounded clips and reports typed failure codes the bundle maps
 * to visitor-safe notices. Auto-submit never happens here — the transcript
 * always lands in the editable composer first (M2).
 */

export const VOICE_MIMES = ["audio/webm", "audio/mp4", "audio/ogg", "audio/wav"] as const;
export const VOICE_MAX_MS = 20_000;
export const VOICE_MAX_BYTES = 2 * 1024 * 1024;

export type VoiceFailure = "unsupported" | "mic-denied" | "mic-unavailable" | "mic-error" | "too-long";

/** First browser-supported MIME from the server allowlist, or null. */
export function pickMime(): string | null {
  const MR = (globalThis as unknown as { MediaRecorder?: { isTypeSupported?: (mime: string) => boolean } }).MediaRecorder;
  if (typeof MR === "undefined" || typeof MR.isTypeSupported !== "function") return null;
  for (const mime of VOICE_MIMES) {
    try {
      if (MR.isTypeSupported(mime)) return mime;
    } catch {
      /* try next */
    }
  }
  return null;
}

function failureFor(err: unknown): VoiceFailure {
  const name = err instanceof DOMException ? err.name : err instanceof Error ? err.message : "";
  if (/NotAllowed|SecurityError|Permission/i.test(name)) return "mic-denied";
  if (/NotFound|NotReadable|Overconstrained|DevicesNotFound/i.test(name)) return "mic-unavailable";
  return "mic-error";
}

export interface VoiceClip {
  bytes: Uint8Array;
  mime: string;
}

/**
 * One-shot recorder: start() acquires the mic, stop() resolves the clip,
 * cancel() discards everything. Auto-stops at VOICE_MAX_MS. The stream is
 * always released — no background capture survives stop/cancel/close.
 */
export class VoiceRecorder {
  private stream: MediaStream | null = null;
  private recorder: MediaRecorder | null = null;
  private chunks: Blob[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;
  readonly mime: string;

  constructor(mime?: string) {
    const picked = mime ?? pickMime();
    if (!picked) throw new Error("unsupported");
    this.mime = picked;
  }

  async start(maxMs = VOICE_MAX_MS, onAutoStop?: () => void): Promise<void> {
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      throw new Error("unsupported");
    }
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (err) {
      throw new Error(failureFor(err));
    }
    this.stream = stream;
    const chunks: Blob[] = [];
    this.chunks = chunks;
    let rec: MediaRecorder;
    try {
      rec = new MediaRecorder(stream, { mimeType: this.mime });
    } catch {
      this.release();
      throw new Error("unsupported");
    }
    this.recorder = rec;
    rec.ondataavailable = (e: BlobEvent) => {
      if (e.data && e.data.size > 0) chunks.push(e.data);
    };
    const done = new Promise<void>((resolve, reject) => {
      rec.onerror = () => reject(new Error("mic-error"));
      rec.onstop = () => resolve();
    });
    rec.start(250);
    this.stopped = false;
    this.timer = setTimeout(() => {
      // Clip cap reached: hand control back to the bundle, which runs the
      // same stop→transcribe path as a manual stop (no silent discard).
      try {
        onAutoStop?.();
      } catch {
        /* bundle owns errors */
      }
    }, maxMs);
    await Promise.resolve();
    void done.catch(() => {});
  }

  async stop(): Promise<VoiceClip> {
    if (this.stopped) throw new Error("mic-error");
    this.stopped = true;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    const rec = this.recorder;
    const chunks = this.chunks;
    const mime = this.mime;
    const finished = new Promise<void>((resolve) => {
      if (!rec || rec.state === "inactive") return resolve();
      rec.onstop = () => resolve();
      try {
        rec.stop();
      } catch {
        resolve();
      }
      setTimeout(resolve, 500);
    });
    await finished;
    this.recorder = null;
    this.chunks = [];
    const blob = new Blob(chunks, { type: mime });
    const bytes = new Uint8Array(await blob.arrayBuffer());
    this.release();
    if (bytes.length === 0) throw new Error("empty-clip");
    if (bytes.length > VOICE_MAX_BYTES) throw new Error("too-long");
    return { bytes, mime };
  }

  cancel(): void {
    this.stopped = true;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    try {
      this.recorder?.stop();
    } catch {
      /* discard */
    }
    this.recorder = null;
    this.chunks = [];
    this.release();
  }

  private release(): void {
    try {
      this.stream?.getTracks().forEach((t) => t.stop());
    } catch {
      /* already stopped */
    }
    this.stream = null;
  }
}

/** Uint8Array → base64 without Node Buffer (chunked to avoid call-stack blowup). */
export function bytesToBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(s);
}
