import type { FastifyInstance } from "fastify";
import {
  isVoiceEffective,
  TranscribeRequest,
  TranscriptResult,
  VoiceBotSettings,
  VoiceClientUpdate,
  VoiceProviderUpdate,
  VOICE_MAX_AUDIO_BYTES,
} from "@ragbot/shared";
import { GeminiTranscriber, type Transcriber } from "@ragbot/speech";
import { assertTenantKeyUsable, resolveGeminiKey } from "../auth/apikeys.js";
import { authenticateClient, authenticateProvider } from "../auth/auth.js";
import { originMatches, RateLimiter, verifySessionToken } from "../auth/session.js";
import { loadEnv } from "../env.js";
import { IdempotencyCache } from "../runtime/idempotency.js";
import { audit, auditEvents, requireTenant, type RequestContext } from "../runtime/tenant.js";

export interface VoiceDeps {
  /** Override the transcriber (tests inject fakes; production resolves live). */
  transcriber?: Transcriber;
  /**
   * Override the eligibility check (tests). Production reads the per-bot
   * settings row: provider `allowed` AND client `input`, else closed.
   */
  voiceEnabled?: (botId: string) => boolean;
}

/** Interim per-clip budget charge until V1.7 meters input-seconds + a voice counters table. */
export const TRANSCRIBE_BUDGET_TOKENS = 2000;

/** V1 voice input (M2): session-bound, eligibility-gated, budget-first transcription. */
export function registerVoice(app: FastifyInstance, deps: VoiceDeps = {}): void {
  const voiceLimit = new RateLimiter(30, 60_000);
  const voiceIdem = new IdempotencyCache<{ text: string; confidence: number | null }>();
  const env = loadEnv();

  // Base64 inflates ~33%; cap the body above the contract max plus slack.
  app.post(
    "/v/voice/transcribe",
    { bodyLimit: Math.ceil((VOICE_MAX_AUDIO_BYTES * 4) / 3) + 1024 * 1024 },
    async (req, reply) => {
      const ip = req.ip;
      const limited = voiceLimit.allow(`voice:${ip}`);
      if (!limited.ok) {
        reply.header("retry-after", Math.ceil(limited.retryAfterMs / 1000));
        return reply.status(429).send({ code: "rate_limited", message: "slow down" });
      }
      const parsed = TranscribeRequest.safeParse(req.body);
      if (!parsed.success) {
        return reply.status(400).send({ code: "bad_request", message: "invalid transcribe body" });
      }
      let claims: { botId: string; origin: string };
      try {
        claims = verifySessionToken(env.SESSION_SECRET, parsed.data.sessionToken);
      } catch {
        return reply.status(401).send({ code: "unauthorized", message: "invalid session" });
      }
      // The widget only knows the public widget ID; resolve either form to the
      // internal bot and require it to equal the verified session bot.
      const claimed =
        app.stores.bots.get(parsed.data.botId) ??
        [...app.stores.bots.values()].find((b) => b.publicWidgetId === parsed.data.botId);
      if (!claimed || claimed.botId !== claims.botId) {
        return reply.status(403).send({ code: "forbidden", message: "session bound to another bot" });
      }
      const origin = req.headers.origin ?? req.headers.referer;
      if (!originMatches(typeof origin === "string" ? origin : undefined, claims.origin)) {
        return reply.status(403).send({ code: "forbidden", message: "origin mismatch" });
      }
      if (app.stores.flags.llmStopped) {
        return reply.status(403).send({ code: "service-unavailable", message: "service paused by provider" });
      }
      const sub = app.stores.subscriptions.get(claims.botId);
      if (!sub || sub.status !== "active") {
        return reply.status(403).send({ code: "service-unavailable", message: "bot is not active" });
      }
      const ctx: RequestContext = { tenantId: sub.tenantId as string, actor: "visitor", role: "visitor" };
      const tenantId = requireTenant(ctx);
      try {
        assertTenantKeyUsable(tenantId, app.stores);
      } catch {
        return reply.status(503).send({ code: "key_misconfigured", message: "tenant key missing or invalid — contact provider" });
      }
      const enabled =
        deps.voiceEnabled ?? ((botId: string) => isVoiceEffective(app.stores.voiceSettings.get(botId)));
      if (!enabled(claims.botId)) {
        return reply.status(403).send({ code: "forbidden", message: "voice input not enabled for this bot" });
      }
      let bytes: Buffer;
      try {
        bytes = Buffer.from(parsed.data.audioBase64, "base64");
      } catch {
        return reply.status(400).send({ code: "bad_request", message: "invalid audio bytes" });
      }
      if (bytes.length === 0 || bytes.length > VOICE_MAX_AUDIO_BYTES) {
        return reply.status(413).send({ code: "too_large", message: "clip exceeds 20 s / 2 MiB" });
      }
      // Retry-safe: same idempotency key replays the stored transcript without
      // touching budget or the provider twice (double-tap, network retry).
      const voiceKey = JSON.stringify([tenantId, claims.botId, parsed.data.sessionToken, parsed.data.idempotencyKey]);
      const cached = voiceIdem.get(voiceKey);
      if (cached) {
        audit(ctx, "voice.replay", `bot:${claims.botId}`, `${parsed.data.idempotencyKey}`);
        return cached;
      }
      // Budget BEFORE the paid call — a 429 here means no provider spend.
      const reserve = await app.backend.consumeBudget(tenantId, claims.botId, sub, {
        messages: 0,
        tokensIn: TRANSCRIBE_BUDGET_TOKENS,
        tokensOut: 0,
      });
      if (!reserve.ok) {
        return reply.status(429).send({ code: "quota_exhausted", message: "tenant budget exhausted" });
      }
      const transcriber =
        deps.transcriber ??
        (() => {
          const { key } = resolveGeminiKey(tenantId, app.stores);
          if (!key) {
            // Never fall back to the fake in production: a canned transcript
            // presented as the visitor's words would poison the whole turn.
            throw Object.assign(new Error("tenant key missing or invalid — contact provider"), { statusCode: 503 });
          }
          return new GeminiTranscriber(key);
        })();
      let out: { text: string; confidence: number | null };
      try {
        out = await transcriber.transcribe(new Uint8Array(bytes), parsed.data.mime, { language: parsed.data.language });
      } catch (err) {
        console.error("transcribe failed:", err instanceof Error ? err.message : err);
        return reply.status(502).send({ code: "transcribe_failed", message: "transcription failed — try again or type instead" });
      }
      const checked = TranscriptResult.safeParse(out);
      if (!checked.success) {
        return reply.status(502).send({ code: "transcribe_failed", message: "transcription failed — try again or type instead" });
      }
      audit(ctx, "voice.transcribe", `bot:${claims.botId}`, `${bytes.length}b`);
      voiceIdem.set(voiceKey, checked.data);
      // Per-second metering: client-reported duration clamped to the cap,
      // else a conservative byte-based estimate (~16 KB/s opus-class audio).
      const seconds = parsed.data.durationMs == null
        ? Math.max(1, Math.ceil(bytes.length / 16000))
        : Math.max(1, Math.min(21, Math.ceil(parsed.data.durationMs / 1000)));
      void app.backend.mirrorVoiceUsage(tenantId, claims.botId, seconds).catch(() => {});
      return checked.data;
    },
  );
}

const DEFAULT_VOICE_SETTINGS: VoiceBotSettings = { allowed: false, input: false, language: null };

function voiceView(app: FastifyInstance, botId: string) {
  const row = app.stores.voiceSettings.get(botId);
  const settings: VoiceBotSettings = row ?? DEFAULT_VOICE_SETTINGS;
  const transcribes = auditEventsCount(botId);
  return { settings, effective: isVoiceEffective(row), usage: { transcribes } };
}

function auditEventsCount(botId: string): number {
  // Memory-window usage (V1.7 persists per-second counters). Cheap, exact,
  // and already bot-scoped via the write-time entity.
  return auditEvents.filter((e) => e.entity === `bot:${botId}` && e.action === "voice.transcribe").length;
}

/**
 * V1.6 flags: provider `allowed` (eligibility + kill switch) and client
 * `input`/`language` (opt-in). Effective only when both are on. Memory-backed
 * until V1.7 mirrors to PG — absence means closed (fail safe on reboot).
 */
export function registerVoiceSettings(app: FastifyInstance): void {
  // Provider: read + flip eligibility (allowed=false kills instantly).
  app.get("/p/bots/:botId/voice", async (req, reply) => {
    try {
      await authenticateProvider(req.headers.authorization, req.headers["cf-access-jwt-assertion"]);
      const { botId } = req.params as { botId: string };
      if (!app.stores.bots.has(botId)) return reply.status(404).send({ code: "not_found", message: "no such bot" });
      return voiceView(app, botId);
    } catch {
      return reply.status(401).send({ code: "unauthorized", message: "unauthorized" });
    }
  });

  app.post("/p/bots/:botId/voice", async (req, reply) => {
    try {
      const ctx = await authenticateProvider(req.headers.authorization, req.headers["cf-access-jwt-assertion"]);
      const { botId } = req.params as { botId: string };
      const bot = app.stores.bots.get(botId);
      if (!bot) return reply.status(404).send({ code: "not_found", message: "no such bot" });
      const parsed = VoiceProviderUpdate.safeParse(req.body);
      if (!parsed.success) return reply.status(400).send({ code: "bad_request", message: "allowed required" });
      const prev = app.stores.voiceSettings.get(botId);
      const row = {
        allowed: parsed.data.allowed,
        input: prev?.input ?? false,
        language: prev?.language ?? null,
        updatedAt: new Date().toISOString(),
      };
      app.stores.voiceSettings.set(botId, row);
      try {
        await app.backend.mirrorVoiceSettings(bot.tenantId, botId, row);
      } catch (err) {
        console.error("mirrorVoiceSettings failed:", err);
        return reply.status(500).send({ code: "persist_failed", message: "voice flag saved in memory but not in the database — retry, and check the database before relying on it" });
      }
      audit({ tenantId: bot.tenantId, actor: ctx.actor, role: "provider" }, parsed.data.allowed ? "voice.allow" : "voice.block", `bot:${botId}`);
      return voiceView(app, botId);
    } catch {
      return reply.status(401).send({ code: "unauthorized", message: "unauthorized" });
    }
  });

  // Client: read effective status; owner-only opt-in + language hint.
  app.get("/c/bots/:botId/voice", async (req, reply) => {
    try {
      const ctx = await authenticateClient(req.headers.authorization, (s) => app.stores.googleLinks.get(s));
      const { botId } = req.params as { botId: string };
      const bot = app.stores.bots.get(botId);
      if (!bot || bot.tenantId !== ctx.tenantId) {
        return reply.status(403).send({ code: "forbidden", message: "cross-tenant blocked" });
      }
      return voiceView(app, botId);
    } catch {
      return reply.status(401).send({ code: "unauthorized", message: "unauthorized" });
    }
  });

  app.post("/c/bots/:botId/voice", async (req, reply) => {
    try {
      const ctx = await authenticateClient(req.headers.authorization, (s) => app.stores.googleLinks.get(s));
      if (ctx.clientRole !== "owner") {
        return reply.status(403).send({ code: "forbidden", message: "owner only" });
      }
      const { botId } = req.params as { botId: string };
      const bot = app.stores.bots.get(botId);
      if (!bot || bot.tenantId !== ctx.tenantId) {
        return reply.status(403).send({ code: "forbidden", message: "cross-tenant blocked" });
      }
      const parsed = VoiceClientUpdate.safeParse(req.body);
      if (!parsed.success) return reply.status(400).send({ code: "bad_request", message: "input required" });
      const prev = app.stores.voiceSettings.get(botId);
      const row = {
        allowed: prev?.allowed ?? false,
        input: parsed.data.input,
        language: parsed.data.language ?? prev?.language ?? null,
        updatedAt: new Date().toISOString(),
      };
      app.stores.voiceSettings.set(botId, row);
      try {
        await app.backend.mirrorVoiceSettings(ctx.tenantId as string, botId, row);
      } catch (err) {
        console.error("mirrorVoiceSettings failed:", err);
        return reply.status(500).send({ code: "persist_failed", message: "voice flag saved in memory but not in the database — retry, and check the database before relying on it" });
      }
      audit(ctx, "voice.input", `bot:${botId}`, parsed.data.input ? "on" : "off");
      return voiceView(app, botId);
    } catch {
      return reply.status(401).send({ code: "unauthorized", message: "unauthorized" });
    }
  });
}
