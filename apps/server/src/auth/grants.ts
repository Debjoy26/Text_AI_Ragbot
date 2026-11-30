import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { BotContact, GrantCreate, OriginValue } from "@ragbot/shared";
import { authenticateClient, authenticateProvider } from "./auth.js";
import { audit } from "../runtime/tenant.js";
import type { Stores } from "../bots/store.js";

export interface GrantEntry {
  id: string;
  tenantId: string;
  scope: "view" | "manage";
  expiresAt: string;
  revokedAt: string | null;
  reason: string | null;
  createdAt: string;
}

const SCOPE_RANK = { view: 1, manage: 2 } as const;

export function isGrantActive(g: GrantEntry, now = Date.now()): boolean {
  return g.revokedAt === null && new Date(g.expiresAt).getTime() > now;
}

/** Latest active grant at-or-above the needed scope, or undefined (fail closed). */
export function findGrant(
  stores: Stores,
  tenantId: string,
  scope: "view" | "manage",
  now = Date.now(),
): GrantEntry | undefined {
  return [...stores.grants.values()]
    .filter((g) => g.tenantId === tenantId && SCOPE_RANK[g.scope] >= SCOPE_RANK[scope] && isGrantActive(g, now))
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))[0];
}

export function requireGrant(stores: Stores, tenantId: string, scope: "view" | "manage"): GrantEntry {
  const g = findGrant(stores, tenantId, scope);
  if (!g) {
    throw Object.assign(new Error("no active provider grant — ask the client to permit access from their portal"), {
      statusCode: 403,
    });
  }
  return g;
}

function fail(reply: { status(n: number): unknown }, err: unknown) {
  const status =
    typeof err === "object" && err !== null && "statusCode" in err
      ? Number((err as { statusCode: unknown }).statusCode) || 500
      : 500;
  const code = status === 401 ? "unauthorized" : status === 403 ? "forbidden" : status === 409 ? "conflict" : "error";
  return (reply as { status(n: number): { send(b: unknown): unknown } })
    .status(status)
    .send({ code, message: err instanceof Error ? err.message : "error" });
}

/**
 * Provider access grants. The client explicitly permits the provider to SEE
 * (view) or SEE + CHANGE (manage) their dashboard data. Everything else —
 * approvals, suspensions, revocations, kill switches, metadata listings —
 * stays provider-native and needs no grant (a grant must never gate safety).
 */
export function registerGrants(app: FastifyInstance): void {
  // Client (owner only): permit provider access.
  app.post("/c/grants", async (req, reply) => {
    try {
      const ctx = await authenticateClient(req.headers.authorization, (s) => app.stores.googleLinks.get(s));
      if (ctx.clientRole !== "owner") {
        return reply.status(403).send({ code: "forbidden", message: "owner only" });
      }
      const parsed = GrantCreate.safeParse(req.body);
      if (!parsed.success) {
        return reply.status(400).send({ code: "bad_request", message: "scope + daysValid (1-90) + reason required" });
      }
      const now = new Date();
      const entry: GrantEntry = {
        id: randomUUID(),
        tenantId: ctx.tenantId as string,
        scope: parsed.data.scope,
        expiresAt: new Date(now.getTime() + parsed.data.daysValid * 86400_000).toISOString(),
        revokedAt: null,
        reason: parsed.data.reason,
        createdAt: now.toISOString(),
      };
      app.stores.grants.set(entry.id, entry);
      audit(ctx, "grant.create", `tenant:${entry.tenantId}`, `${entry.scope} ${parsed.data.daysValid}d`);
      void app.backend.mirrorGrantCreate({ id: entry.id, tenantId: entry.tenantId, scope: entry.scope, expiresAt: entry.expiresAt, reason: entry.reason, createdAt: entry.createdAt }).catch(() => {});
      return { grant: { ...entry, active: true } };
    } catch (err) {
      return fail(reply, err);
    }
  });

  // Client: list my grants.
  app.get("/c/grants", async (req, reply) => {
    try {
      const ctx = await authenticateClient(req.headers.authorization, (s) => app.stores.googleLinks.get(s));
      const tenantId = ctx.tenantId as string;
      return {
        grants: [...app.stores.grants.values()]
          .filter((g) => g.tenantId === tenantId)
          .map((g) => ({ ...g, active: isGrantActive(g) })),
      };
    } catch (err) {
      return fail(reply, err);
    }
  });

  // Client (owner only): revoke a grant immediately.
  app.delete("/c/grants/:id", async (req, reply) => {
    try {
      const ctx = await authenticateClient(req.headers.authorization, (s) => app.stores.googleLinks.get(s));
      if (ctx.clientRole !== "owner") {
        return reply.status(403).send({ code: "forbidden", message: "owner only" });
      }
      const g = app.stores.grants.get((req.params as { id: string }).id);
      if (!g || g.tenantId !== ctx.tenantId) {
        return reply.status(404).send({ code: "not_found", message: "no such grant" });
      }
      g.revokedAt = new Date().toISOString();
      audit(ctx, "grant.revoke", `tenant:${g.tenantId}`, g.scope);
      void app.backend.mirrorGrantRevoke(g.tenantId, g.id, g.revokedAt).catch(() => {});
      return { grant: { ...g, active: false } };
    } catch (err) {
      return fail(reply, err);
    }
  });

  // Provider: grant status per tenant (metadata — no grant needed).
  app.get("/p/clients/:tenantId/grants", async (req, reply) => {
    try {
      await authenticateProvider(req.headers.authorization, req.headers["cf-access-jwt-assertion"]);
      const tenantId = (req.params as { tenantId: string }).tenantId;
      if (!app.stores.accounts.has(tenantId)) {
        return reply.status(404).send({ code: "not_found", message: "no such client" });
      }
      return {
        grants: [...app.stores.grants.values()]
          .filter((g) => g.tenantId === tenantId)
          .map((g) => ({ ...g, active: isGrantActive(g) })),
      };
    } catch (err) {
      return fail(reply, err);
    }
  });

  // Provider: full client dashboard content — requires an active view|manage grant.
  app.get("/p/clients/:tenantId/content", async (req, reply) => {
    try {
      const ctx = await authenticateProvider(req.headers.authorization, req.headers["cf-access-jwt-assertion"]);
      const tenantId = (req.params as { tenantId: string }).tenantId;
      if (!app.stores.accounts.has(tenantId)) {
        return reply.status(404).send({ code: "not_found", message: "no such client" });
      }
      requireGrant(app.stores, tenantId, "view");
      const bots = [...app.stores.bots.values()].filter((b) => b.tenantId === tenantId);
      const botIds = new Set(bots.map((b) => b.botId));
      audit(ctx, "grant.view", `tenant:${tenantId}`, "content viewed under grant");
      return {
        tenantId,
        email: app.stores.accounts.get(tenantId)?.profile.primaryEmail ?? null,
        bots: bots.map((b) => ({ botId: b.botId, publicWidgetId: b.publicWidgetId, status: b.status, contact: b.contact ?? null })),
        origins: [...botIds].map((botId) => ({ botId, origins: [...(app.stores.origins.get(botId) ?? [])] })),
        documents: [...app.knowledge.docs.values()]
          .filter((d) => d.tenantId === tenantId)
          .map((d) => ({
            key: d.key, botId: d.botId, source: d.source, status: d.status, version: d.version,
            excerpt: (d.chunks[0]?.text ?? "").slice(0, 1000),
          })),
        faqs: [...app.manifests.faqs.values()]
          .filter((f) => f.tenantId === tenantId)
          .map((f) => ({ id: f.id, botId: f.botId, q: f.q, a: f.a, status: f.status })),
        unanswered: app.stores.unanswered
          .filter((u) => u.tenantId === tenantId)
          .map((u) => ({ q: u.q, at: u.at, reason: u.reason })),
        keys: [...app.stores.tenantKeys.entries()]
          .filter(([tid]) => tid === tenantId)
          .map(([, k]) => ({ mode: k.mode, fingerprint: k.fingerprint, updatedAt: k.updatedAt })),
      };
    } catch (err) {
      return fail(reply, err);
    }
  });

  // Provider: delegated handoff-contact edit — requires an active manage grant.
  app.post("/p/clients/:tenantId/contact", async (req, reply) => {
    try {
      const ctx = await authenticateProvider(req.headers.authorization, req.headers["cf-access-jwt-assertion"]);
      const tenantId = (req.params as { tenantId: string }).tenantId;
      const { botId, contact } = (req.body ?? {}) as { botId?: unknown; contact?: unknown };
      if (typeof botId !== "string") {
        return reply.status(400).send({ code: "bad_request", message: "botId required" });
      }
      const bot = app.stores.bots.get(botId);
      if (!bot || bot.tenantId !== tenantId || !app.stores.accounts.has(tenantId)) {
        return reply.status(404).send({ code: "not_found", message: "no such client bot" });
      }
      requireGrant(app.stores, tenantId, "manage");
      const parsed = BotContact.safeParse({ contact: contact === "" ? null : contact });
      if (!parsed.success) {
        return reply.status(400).send({ code: "bad_request", message: "contact must be text (max 200 chars) or null" });
      }
      bot.contact = parsed.data.contact;
      await app.backend.mirrorBotContact(botId, tenantId, parsed.data.contact);
      audit(ctx, "grant.contact", `bot:${botId}`, parsed.data.contact ?? "cleared");
      return { botId, contact: bot.contact };
    } catch (err) {
      return fail(reply, err);
    }
  });

  // Provider: delegated origin add — requires an active manage grant.
  app.post("/p/clients/:tenantId/origins", async (req, reply) => {
    try {
      const ctx = await authenticateProvider(req.headers.authorization, req.headers["cf-access-jwt-assertion"]);
      const tenantId = (req.params as { tenantId: string }).tenantId;
      const { botId, origin } = (req.body ?? {}) as { botId?: unknown; origin?: unknown };
      if (typeof botId !== "string") {
        return reply.status(400).send({ code: "bad_request", message: "botId required" });
      }
      const bot = app.stores.bots.get(botId);
      if (!bot || bot.tenantId !== tenantId || !app.stores.accounts.has(tenantId)) {
        return reply.status(404).send({ code: "not_found", message: "no such client bot" });
      }
      requireGrant(app.stores, tenantId, "manage");
      const parsed = OriginValue.safeParse(origin);
      if (!parsed.success) {
        return reply.status(400).send({ code: "bad_request", message: "invalid origin hostname" });
      }
      const set = app.stores.origins.get(botId) ?? new Set<string>();
      set.add(parsed.data);
      app.stores.origins.set(botId, set);
      audit(ctx, "grant.origin", `bot:${botId}`, parsed.data);
      return { origins: [...set] };
    } catch (err) {
      return fail(reply, err);
    }
  });
}
