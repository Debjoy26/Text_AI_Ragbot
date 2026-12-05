import { Manifest, StatusToken } from "@ragbot/shared";

/**
 * Widget HTTP client: public manifest + status (CDN), session + chat (API).
 * No secrets, no credentials; the public widget ID is not authentication.
 */
export interface WidgetConfig {
  cdnBase: string;
  apiBase: string;
  botId: string;
}

export async function fetchManifest(cfg: WidgetConfig): Promise<Manifest> {
  const res = await fetch(`${cfg.cdnBase}/m/${cfg.botId}/manifest`);
  if (!res.ok) throw new Error(`manifest ${res.status}`);
  return Manifest.parse(await res.json());
}

export async function fetchStatus(cfg: WidgetConfig): Promise<StatusToken> {
  const res = await fetch(`${cfg.cdnBase}/m/${cfg.botId}/status`);
  if (!res.ok) throw new Error(`status ${res.status}`);
  return StatusToken.parse(await res.json());
}

export async function fetchWebsiteConfig(cfg: WidgetConfig): Promise<{ displayName: string | null; welcomeMessage: string | null; brandColor: string | null; placement: string | null; startersEnabled: boolean | null; visibility: boolean | null; voiceInput: boolean | null }> {
  const fallback = { displayName: null, welcomeMessage: null, brandColor: null, placement: null, startersEnabled: null, visibility: null, voiceInput: null };
  try {
    const res = await fetch(`${cfg.cdnBase}/m/${cfg.botId}/config`);
    if (!res.ok) return fallback;
    const body = (await res.json()) as { config?: { displayName: string | null; welcomeMessage: string | null; brandColor: string | null; placement: string | null; startersEnabled: boolean | null; visibility: boolean | null; voiceInput?: boolean | null } };
    const c = body.config ?? fallback;
    return { ...fallback, ...c, voiceInput: typeof c.voiceInput === "boolean" ? c.voiceInput : null };
  } catch {
    return fallback;
  }
}

export async function fetchWatermark(cfg: WidgetConfig): Promise<{ text: string; link: string | null } | null> {
  try {
    const res = await fetch(`${cfg.cdnBase}/m/${cfg.botId}/watermark`);
    if (!res.ok) return null;
    const body = (await res.json()) as { watermark?: { text: string; link: string | null } | null };
    return body.watermark ?? null;
  } catch {
    return null;
  }
}

export async function createSession(
  cfg: WidgetConfig,
  args: { publicWidgetId: string; origin: string; challenge?: string },
): Promise<string> {
  const res = await fetch(`${cfg.apiBase}/v/session`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(args),
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { code?: string };
    throw new Error(body.code ?? `session ${res.status}`);
  }
  const body = (await res.json()) as { sessionToken?: unknown };
  if (typeof body.sessionToken !== "string") throw new Error("no session token");
  return body.sessionToken;
}

export interface TranscriptResult {
  text: string;
  confidence: number | null;
}

export async function postTranscribe(
  cfg: WidgetConfig,
  args: { sessionToken: string; botId: string; mime: string; audioBase64: string; language?: string; durationMs?: number },
): Promise<TranscriptResult> {
  const res = await fetch(`${cfg.apiBase}/v/voice/transcribe`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...args, idempotencyKey: crypto.randomUUID() }),
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { code?: string };
    throw new Error(body.code ?? `transcribe ${res.status}`);
  }
  const body = (await res.json()) as { text?: unknown; confidence?: unknown };
  return {
    text: typeof body.text === "string" ? body.text : "",
    confidence: typeof body.confidence === "number" ? body.confidence : null,
  };
}

export interface ChatResult {
  reply: string;
  citations: string[];
  suggestions: string[];
}

export async function postChat(
  cfg: WidgetConfig,
  args: { sessionToken: string; message: string },
): Promise<ChatResult> {
  const res = await fetch(`${cfg.apiBase}/v/chat`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      sessionToken: args.sessionToken,
      message: args.message,
      idempotencyKey: crypto.randomUUID(),
    }),
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { code?: string };
    throw new Error(body.code ?? `chat ${res.status}`);
  }
  const body = (await res.json()) as { reply?: unknown; citations?: unknown; suggestions?: unknown };
  return {
    reply: typeof body.reply === "string" ? body.reply : "",
    citations: Array.isArray(body.citations) ? (body.citations as string[]) : [],
    suggestions: Array.isArray(body.suggestions) ? (body.suggestions as string[]).slice(0, 4) : [],
  };
}
