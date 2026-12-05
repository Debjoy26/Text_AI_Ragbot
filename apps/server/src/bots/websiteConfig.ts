import type { FastifyInstance } from "fastify";
import { isVoiceEffective, WebsiteConfig, WebsiteConfigUpdate } from "@ragbot/shared";
import { authenticateClient, authenticateProvider } from "../auth/auth.js";
import { audit, auditEvents } from "../runtime/tenant.js";
import type { Stores } from "./store.js";

const DEFAULTS: Required<WebsiteConfig> = {
  displayName: null,
  welcomeMessage: null,
  brandColor: null,
  tone: null,
  instructions: null,
  placement: null,
  startersEnabled: null,
  visibility: null,
  challengeRequired: null,
};

function mergeConfigs(...cfgs: (WebsiteConfig | null | undefined)[]): WebsiteConfig {
  const out: WebsiteConfig = { ...DEFAULTS };
  for (const cfg of cfgs) {
    if (!cfg) continue;
    for (const [k, v] of Object.entries(cfg)) {
      if (v !== null && v !== undefined) (out as Record<string, unknown>)[k] = v;
    }
  }
  return out;
}

export function getWebsiteConfig(stores: Stores, botId: string): WebsiteConfig {
  // Effective config: built-in defaults <- provider global defaults <- per-bot config.
  return mergeConfigs(DEFAULTS, stores.globalAppearance, stores.websiteConfigs.get(botId));
}

export function registerWebsiteConfig(app: FastifyInstance, stores: Stores): void {
  // Client: get own bot config (owner/member can read, owner can write) — gated by provider per bot
  app.get("/c/config", async (req, reply) => {
    try {
      const ctx = await authenticateClient(req.headers.authorization, (s) => stores.googleLinks.get(s));
      const botId = (req.query as { botId?: string }).botId;
      if (!botId || typeof botId !== "string") return reply.status(400).send({ code: "bad_request", message: "botId required" });
      const bot = stores.bots.get(botId);
      if (!bot || bot.tenantId !== ctx.tenantId) return reply.status(403).send({ code: "forbidden", message: "cross-tenant blocked" });
      const allowed = stores.brandingAllowed.has(botId);
      return { config: getWebsiteConfig(stores, botId), brandingAllowed: allowed };
    } catch {
      return reply.status(401).send({ code: "unauthorized", message: "unauthorized" });
    }
  });

  app.put("/c/config", async (req, reply) => {
    try {
      const ctx = await authenticateClient(req.headers.authorization, (s) => stores.googleLinks.get(s));
      if (ctx.clientRole !== "owner") return reply.status(403).send({ code: "forbidden", message: "owner only" });
      const body = req.body as { botId?: unknown; config?: unknown };
      if (typeof body.botId !== "string" || !body.botId) return reply.status(400).send({ code: "bad_request", message: "botId required" });
      const bot = stores.bots.get(body.botId);
      if (!bot || bot.tenantId !== ctx.tenantId) return reply.status(403).send({ code: "forbidden", message: "cross-tenant blocked" });
      if (!stores.brandingAllowed.has(body.botId)) {
        return reply.status(403).send({ code: "forbidden", message: "advanced branding not enabled by provider for this bot" });
      }
      const parsed = WebsiteConfigUpdate.safeParse(body.config);
      if (!parsed.success) return reply.status(400).send({ code: "bad_request", message: "invalid config" });
      const existing = stores.websiteConfigs.get(body.botId) ?? { ...DEFAULTS };
      const merged: WebsiteConfig = { ...existing, ...parsed.data } as WebsiteConfig;
      stores.websiteConfigs.set(body.botId, merged);
      audit(ctx, "config.update", `bot:${body.botId}`);
      void app.backend.mirrorWebsiteConfig(ctx.tenantId as string, body.botId, merged as unknown as Record<string, unknown>).catch(() => {});
      return { config: getWebsiteConfig(stores, body.botId) };
    } catch (err) {
      const status = typeof err === "object" && err !== null && "statusCode" in err ? Number((err as { statusCode: unknown }).statusCode) || 500 : 500;
      return reply.status(status).send({ code: "error", message: "error" });
    }
  });

  // Provider: allow/disallow advanced branding per bot
  app.post("/p/bots/:botId/branding", async (req, reply) => {
    try {
      await authenticateProvider(req.headers.authorization, req.headers["cf-access-jwt-assertion"]);
      const botId = (req.params as { botId: string }).botId;
      const bot = stores.bots.get(botId);
      if (!bot) return reply.status(404).send({ code: "not_found", message: "no such bot" });
      const body = req.body as { enabled?: unknown };
      if (typeof body.enabled !== "boolean") return reply.status(400).send({ code: "bad_request", message: "enabled boolean required" });
      if (body.enabled) stores.brandingAllowed.add(botId);
      else stores.brandingAllowed.delete(botId);
      audit({ tenantId: bot.tenantId, actor: "provider", role: "provider" } as never, "branding.allow", `bot:${botId}`, String(body.enabled));
      void app.backend.mirrorBranding(bot.tenantId, botId, body.enabled).catch(() => {});
      return { botId, brandingAllowed: body.enabled };
    } catch (err) {
      const status = typeof err === "object" && err !== null && "statusCode" in err ? Number((err as { statusCode: unknown }).statusCode) || 500 : 500;
      return reply.status(status).send({ code: "error", message: "error" });
    }
  });

  // Provider: read/write a bot's website config directly (no client grant needed).
  // Branding and watermark are provider-owned: the client portal shows them
  // read-only. Writes land in the per-bot layer, overriding global defaults.
  app.get("/p/bots/:botId/config", async (req, reply) => {
    try {
      await authenticateProvider(req.headers.authorization, req.headers["cf-access-jwt-assertion"]);
      const botId = (req.params as { botId: string }).botId;
      const bot = stores.bots.get(botId);
      if (!bot) return reply.status(404).send({ code: "not_found", message: "no such bot" });
      return { botId, config: getWebsiteConfig(stores, botId) };
    } catch (err) {
      const status = typeof err === "object" && err !== null && "statusCode" in err ? Number((err as { statusCode: unknown }).statusCode) || 500 : 500;
      return reply.status(status).send({ code: "error", message: "error" });
    }
  });

  app.post("/p/bots/:botId/config", async (req, reply) => {
    try {
      const ctx = await authenticateProvider(req.headers.authorization, req.headers["cf-access-jwt-assertion"]);
      const botId = (req.params as { botId: string }).botId;
      const bot = stores.bots.get(botId);
      if (!bot) return reply.status(404).send({ code: "not_found", message: "no such bot" });
      const parsed = WebsiteConfigUpdate.safeParse((req.body as { config?: unknown }).config);
      if (!parsed.success) return reply.status(400).send({ code: "bad_request", message: "invalid config" });
      const existing = stores.websiteConfigs.get(botId) ?? { ...DEFAULTS };
      const merged: WebsiteConfig = { ...existing, ...parsed.data } as WebsiteConfig;
      stores.websiteConfigs.set(botId, merged);
      audit(ctx as never, "config.update", `bot:${botId}`, "provider-set");
      void app.backend.mirrorWebsiteConfig(bot.tenantId, botId, merged as unknown as Record<string, unknown>).catch(() => {});
      return { botId, config: getWebsiteConfig(stores, botId) };
    } catch (err) {
      const status = typeof err === "object" && err !== null && "statusCode" in err ? Number((err as { statusCode: unknown }).statusCode) || 500 : 500;
      return reply.status(status).send({ code: "error", message: "error" });
    }
  });

  app.get("/p/bots/:botId/branding", async (req, reply) => {
    try {
      await authenticateProvider(req.headers.authorization, req.headers["cf-access-jwt-assertion"]);
      const botId = (req.params as { botId: string }).botId;
      const bot = stores.bots.get(botId);
      if (!bot) return reply.status(404).send({ code: "not_found", message: "no such bot" });
      return { botId, brandingAllowed: stores.brandingAllowed.has(botId) };
    } catch (err) {
      const status = typeof err === "object" && err !== null && "statusCode" in err ? Number((err as { statusCode: unknown }).statusCode) || 500 : 500;
      return reply.status(status).send({ code: "error", message: "error" });
    }
  });

  // Watermark branding — default on for every bot, provider decides content, can turn off per bot on client request
  app.get("/p/watermark", async (req, reply) => {
    try {
      await authenticateProvider(req.headers.authorization, req.headers["cf-access-jwt-assertion"]);
      return { watermark: stores.watermark };
    } catch (err) {
      const status = typeof err === "object" && err !== null && "statusCode" in err ? Number((err as { statusCode: unknown }).statusCode) || 500 : 500;
      return reply.status(status).send({ code: "error", message: "error" });
    }
  });

  app.post("/p/watermark", async (req, reply) => {
    try {
      const ctx = await authenticateProvider(req.headers.authorization, req.headers["cf-access-jwt-assertion"]);
      const body = req.body as { text?: unknown; link?: unknown };
      if (typeof body.text !== "string" || !body.text.trim() || body.text.trim().length > 80) {
        return reply.status(400).send({ code: "bad_request", message: "text required (1-80 chars)" });
      }
      const link = body.link === null || body.link === undefined || body.link === "" ? null : String(body.link);
      if (link && link.length > 500) return reply.status(400).send({ code: "bad_request", message: "link too long" });
      stores.watermark = { text: body.text.trim(), link };
      audit(ctx as never, "watermark.update", "global", body.text.trim());
      void app.backend.mirrorWatermarkGlobal(stores.watermark.text, stores.watermark.link).catch(() => {});
      return { watermark: stores.watermark };
    } catch (err) {
      const status = typeof err === "object" && err !== null && "statusCode" in err ? Number((err as { statusCode: unknown }).statusCode) || 500 : 500;
      return reply.status(status).send({ code: "error", message: "error" });
    }
  });

  app.post("/p/bots/:botId/watermark", async (req, reply) => {
    try {
      await authenticateProvider(req.headers.authorization, req.headers["cf-access-jwt-assertion"]);
      const botId = (req.params as { botId: string }).botId;
      const bot = stores.bots.get(botId);
      if (!bot) return reply.status(404).send({ code: "not_found", message: "no such bot" });
      const body = req.body as { enabled?: unknown };
      if (typeof body.enabled !== "boolean") return reply.status(400).send({ code: "bad_request", message: "enabled boolean required" });
      if (body.enabled) stores.watermarkDisabled.delete(botId);
      else stores.watermarkDisabled.add(botId);
      audit({ tenantId: bot.tenantId, actor: "provider", role: "provider" } as never, "watermark.toggle", `bot:${botId}`, String(body.enabled));
      void app.backend.mirrorWatermarkToggle(bot.tenantId, botId, body.enabled).catch(() => {});
      return { botId, watermarkEnabled: body.enabled };
    } catch (err) {
      const status = typeof err === "object" && err !== null && "statusCode" in err ? Number((err as { statusCode: unknown }).statusCode) || 500 : 500;
      return reply.status(status).send({ code: "error", message: "error" });
    }
  });

  app.get("/p/bots/:botId/watermark", async (req, reply) => {
    try {
      await authenticateProvider(req.headers.authorization, req.headers["cf-access-jwt-assertion"]);
      const botId = (req.params as { botId: string }).botId;
      const bot = stores.bots.get(botId);
      if (!bot) return reply.status(404).send({ code: "not_found", message: "no such bot" });
      return { botId, watermarkEnabled: !stores.watermarkDisabled.has(botId) };
    } catch (err) {
      const status = typeof err === "object" && err !== null && "statusCode" in err ? Number((err as { statusCode: unknown }).statusCode) || 500 : 500;
      return reply.status(status).send({ code: "error", message: "error" });
    }
  });

  // Client analytics — counts only, tenant-scoped (Spec §19).
  app.get("/c/analytics", async (req, reply) => {
    try {
      const ctx = await authenticateClient(req.headers.authorization, (s) => stores.googleLinks.get(s));
      const botId = (req.query as { botId?: string }).botId;
      if (!botId || typeof botId !== "string") return reply.status(400).send({ code: "bad_request", message: "botId required" });
      const bot = stores.bots.get(botId);
      if (!bot || bot.tenantId !== ctx.tenantId) return reply.status(403).send({ code: "forbidden", message: "cross-tenant blocked" });
      // Bot-scoped: every bot-facing event carries entity `bot:<id>` at write
      // time, so sibling bots never inflate each other's counts.
      const scoped = auditEvents.filter((e) => e.tenantId === ctx.tenantId && e.entity === `bot:${botId}`);
      const count = (a: string) => scoped.filter((e) => e.action === a).length;
      const unanswered = stores.unanswered.filter((u) => u.tenantId === ctx.tenantId && u.botId === botId);
      return {
        analytics: {
          totalChats: count("chat.answer"),
          handoffs: count("chat.handoff"),
          moderated: count("chat.moderated"),
          noAnswers: unanswered.filter((u) => u.reason === "no-answer").length,
          escalations: unanswered.filter((u) => u.reason === "escalation").length,
          ingests: scoped.filter((e) => e.action.startsWith("ingest.")).length,
          budgetExhausted: count("budget.exhausted"),
        },
      };
    } catch {
      return reply.status(401).send({ code: "unauthorized", message: "unauthorized" });
    }
  });

  // Provider: read/write global appearance defaults applied to every bot.
  app.get("/p/appearance", async (req, reply) => {
    try {
      await authenticateProvider(req.headers.authorization, req.headers["cf-access-jwt-assertion"]);
      return { appearance: stores.globalAppearance ?? { ...DEFAULTS } };
    } catch (err) {
      const status = typeof err === "object" && err !== null && "statusCode" in err ? Number((err as { statusCode: unknown }).statusCode) || 500 : 500;
      return reply.status(status).send({ code: "error", message: "error" });
    }
  });

  app.post("/p/appearance", async (req, reply) => {
    try {
      const ctx = await authenticateProvider(req.headers.authorization, req.headers["cf-access-jwt-assertion"]);
      const parsed = WebsiteConfigUpdate.safeParse(req.body);
      if (!parsed.success) return reply.status(400).send({ code: "bad_request", message: "invalid appearance" });
      const merged = mergeConfigs(stores.globalAppearance, parsed.data as WebsiteConfig);
      stores.globalAppearance = merged;
      audit(ctx as never, "appearance.update", "global");
      void app.backend.mirrorGlobalAppearance(merged).catch(() => {});
      return { appearance: merged };
    } catch (err) {
      const status = typeof err === "object" && err !== null && "statusCode" in err ? Number((err as { statusCode: unknown }).statusCode) || 500 : 500;
      return reply.status(status).send({ code: "error", message: "error" });
    }
  });

  // Public widget config — no auth, only public fields, filtered by bot existence
  app.get("/m/:botId/config", async (req, reply) => {
    const botId = (req.params as { botId: string }).botId;
    const bot = stores.bots.get(botId) || [...stores.bots.values()].find((b) => b.publicWidgetId === botId);
    if (!bot) return reply.status(404).send({ code: "not_found", message: "no such bot" });
    const cfg = getWebsiteConfig(stores, bot.botId);
    // Only expose public branding fields + the voice flag (a feature bit, not
    // a secret) so the widget shows the mic only when this bot can use it.
    return {
      config: {
        displayName: cfg.displayName,
        welcomeMessage: cfg.welcomeMessage,
        brandColor: cfg.brandColor,
        placement: cfg.placement,
        startersEnabled: cfg.startersEnabled,
        visibility: cfg.visibility,
        voiceInput: isVoiceEffective(stores.voiceSettings.get(bot.botId)),
      },
    };
  });

  // Public watermark for widget — default on, provider can turn off per bot
  app.get("/m/:botId/watermark", async (req, reply) => {
    const botId = (req.params as { botId: string }).botId;
    const bot = stores.bots.get(botId) || [...stores.bots.values()].find((b) => b.publicWidgetId === botId);
    if (!bot) return reply.status(404).send({ code: "not_found", message: "no such bot" });
    if (stores.watermarkDisabled.has(bot.botId)) return { watermark: null };
    return { watermark: stores.watermark };
  });
}
