import type { FastifyInstance } from "fastify";
import { WebsiteConfig, WebsiteConfigUpdate } from "@ragbot/shared";
import { authenticateClient, authenticateProvider } from "./auth.js";
import { audit } from "./tenant.js";
import type { Stores } from "./store.js";

const DEFAULTS: Required<WebsiteConfig> = {
  displayName: null,
  welcomeMessage: null,
  brandColor: null,
  tone: null,
  instructions: null,
  placement: null,
  startersEnabled: null,
};

export function getWebsiteConfig(stores: Stores, botId: string): WebsiteConfig {
  const cfg = stores.websiteConfigs.get(botId);
  if (!cfg) return { ...DEFAULTS };
  return { ...DEFAULTS, ...cfg };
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
      return { botId, brandingAllowed: body.enabled };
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

  // Public widget config — no auth, only public fields, filtered by bot existence
  app.get("/m/:botId/config", async (req, reply) => {
    const botId = (req.params as { botId: string }).botId;
    const bot = stores.bots.get(botId) || [...stores.bots.values()].find((b) => b.publicWidgetId === botId);
    if (!bot) return reply.status(404).send({ code: "not_found", message: "no such bot" });
    const cfg = getWebsiteConfig(stores, bot.botId);
    // Only expose public branding fields
    return {
      config: {
        displayName: cfg.displayName,
        welcomeMessage: cfg.welcomeMessage,
        brandColor: cfg.brandColor,
        placement: cfg.placement,
        startersEnabled: cfg.startersEnabled,
      },
    };
  });
}
