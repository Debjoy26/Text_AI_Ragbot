import type { FastifyInstance } from "fastify";
import { KeySet } from "@ragbot/shared";
import { authenticateClient, authenticateProvider } from "./auth.js";
import { audit } from "../runtime/tenant.js";
import { sealKey } from "./apikeys.js";
import type { TenantKeyEntry } from "../bots/store.js";

function fail(reply: { status(n: number): unknown }, err: unknown) {
  const status =
    typeof err === "object" && err !== null && "statusCode" in err
      ? Number((err as { statusCode: unknown }).statusCode) || 500
      : 500;
  const code =
    status === 401 ? "unauthorized" : status === 403 ? "forbidden" : status === 503 ? "key_misconfigured" : "error";
  return (reply as { status(n: number): { send(b: unknown): unknown } })
    .status(status)
    .send({ code, message: err instanceof Error ? err.message : "error" });
}

function statusOf(entry: TenantKeyEntry | undefined) {
  return {
    mode: entry?.mode ?? "platform",
    fingerprint: entry?.fingerprint ?? null,
    updatedAt: entry?.updatedAt ?? null,
  };
}

function botTenant(app: FastifyInstance, botId: unknown): string | null {
  if (typeof botId !== "string") return null;
  const bot = app.stores.bots.get(botId);
  return bot ? bot.tenantId : null;
}

/** Per-tenant Gemini keys: provider managed + client BYOK. Secrets are sealed on write, never read back. */
export function registerKeys(app: FastifyInstance): void {
  // Provider: view key status for a bot's tenant (fingerprint only, never the secret).
  app.get("/p/bots/:botId/key", async (req, reply) => {
    try {
      await authenticateProvider(req.headers.authorization, req.headers["cf-access-jwt-assertion"]);
      const tenantId = botTenant(app, (req.params as { botId: string }).botId);
      if (!tenantId) return reply.status(404).send({ code: "not_found", message: "no such bot" });
      return statusOf(app.stores.tenantKeys.get(tenantId));
    } catch (err) {
      return fail(reply, err);
    }
  });

  // Provider: set managed key (or revert to platform). Used at approval time and for rotation.
  app.post("/p/bots/:botId/key", async (req, reply) => {
    try {
      const ctx = await authenticateProvider(req.headers.authorization, req.headers["cf-access-jwt-assertion"]);
      const tenantId = botTenant(app, (req.params as { botId: string }).botId);
      if (!tenantId) return reply.status(404).send({ code: "not_found", message: "no such bot" });
      const parsed = KeySet.safeParse(req.body);
      if (!parsed.success) {
        return reply.status(400).send({ code: "bad_request", message: "mode + key required (key omitted only for platform)" });
      }
      if (parsed.data.mode === "platform") {
        app.stores.tenantKeys.delete(tenantId);
        await app.backend.mirrorKey(tenantId, null);
        audit(ctx, "key.revert", `tenant:${tenantId}`, "platform");
        return statusOf(undefined);
      }
      if (!parsed.data.key) {
        return reply.status(400).send({ code: "bad_request", message: "key required for managed/byok" });
      }
      const sealed = sealKey(parsed.data.key);
      const entry: TenantKeyEntry = {
        mode: parsed.data.mode,
        iv: sealed.iv,
        ciphertext: sealed.ciphertext,
        tag: sealed.tag,
        fingerprint: sealed.fingerprint,
        updatedAt: new Date().toISOString(),
      };
      app.stores.tenantKeys.set(tenantId, entry);
      await app.backend.mirrorKey(tenantId, entry);
      audit(ctx, "key.set", `tenant:${tenantId}`, `${parsed.data.mode} ${sealed.fingerprint}`);
      return statusOf(entry);
    } catch (err) {
      return fail(reply, err);
    }
  });

  // Provider: clear back to platform.
  app.delete("/p/bots/:botId/key", async (req, reply) => {
    try {
      const ctx = await authenticateProvider(req.headers.authorization, req.headers["cf-access-jwt-assertion"]);
      const tenantId = botTenant(app, (req.params as { botId: string }).botId);
      if (!tenantId) return reply.status(404).send({ code: "not_found", message: "no such bot" });
      app.stores.tenantKeys.delete(tenantId);
      await app.backend.mirrorKey(tenantId, null);
      audit(ctx, "key.revert", `tenant:${tenantId}`, "platform");
      return statusOf(undefined);
    } catch (err) {
      return fail(reply, err);
    }
  });

  // Client (owner only): BYOK status, set, or revert. Clients may never set managed.
  app.get("/c/key", async (req, reply) => {
    try {
      const ctx = await authenticateClient(req.headers.authorization, (s) => app.stores.googleLinks.get(s));
      return statusOf(app.stores.tenantKeys.get(ctx.tenantId as string));
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post("/c/key", async (req, reply) => {
    try {
      const ctx = await authenticateClient(req.headers.authorization, (s) => app.stores.googleLinks.get(s));
      if (ctx.clientRole !== "owner") {
        return reply.status(403).send({ code: "forbidden", message: "owner only" });
      }
      const tenantId = ctx.tenantId as string;
      const parsed = KeySet.safeParse(req.body);
      if (!parsed.success) {
        return reply.status(400).send({ code: "bad_request", message: "mode + key required (key omitted only for platform)" });
      }
      if (parsed.data.mode !== "byok" && parsed.data.mode !== "platform") {
        return reply.status(400).send({ code: "bad_request", message: "clients may only set byok or platform" });
      }
      if (parsed.data.mode === "platform") {
        app.stores.tenantKeys.delete(tenantId);
        await app.backend.mirrorKey(tenantId, null);
        audit(ctx, "key.revert", `tenant:${tenantId}`, "platform");
        return statusOf(undefined);
      }
      if (!parsed.data.key) {
        return reply.status(400).send({ code: "bad_request", message: "key required for byok" });
      }
      const sealed = sealKey(parsed.data.key);
      const entry: TenantKeyEntry = {
        mode: "byok",
        iv: sealed.iv,
        ciphertext: sealed.ciphertext,
        tag: sealed.tag,
        fingerprint: sealed.fingerprint,
        updatedAt: new Date().toISOString(),
      };
      app.stores.tenantKeys.set(tenantId, entry);
      await app.backend.mirrorKey(tenantId, entry);
      audit(ctx, "key.set", `tenant:${tenantId}`, `byok ${sealed.fingerprint}`);
      return statusOf(entry);
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.delete("/c/key", async (req, reply) => {
    try {
      const ctx = await authenticateClient(req.headers.authorization, (s) => app.stores.googleLinks.get(s));
      if (ctx.clientRole !== "owner") {
        return reply.status(403).send({ code: "forbidden", message: "owner only" });
      }
      const tenantId = ctx.tenantId as string;
      app.stores.tenantKeys.delete(tenantId);
      await app.backend.mirrorKey(tenantId, null);
      audit(ctx, "key.revert", `tenant:${tenantId}`, "platform");
      return statusOf(undefined);
    } catch (err) {
      return fail(reply, err);
    }
  });
}
