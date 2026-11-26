import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import {
  AccountProfile,
  OriginValue,
  requiresConfirmFor,
  ServiceRequest,
  type StoredServiceRequest,
  SubscriptionChange,
} from "@ragbot/shared";
import type { EmailSender } from "@ragbot/email";
import { clientContextFromHeader, providerContextFromHeader } from "./auth.js";
import { audit } from "./tenant.js";
import { createStores, provisionBot, type Stores } from "./store.js";

const CreateRequestBody = ServiceRequest.extend({ profile: AccountProfile });

function fail(reply: { status(n: number): unknown }, err: unknown) {
  const status =
    typeof err === "object" && err !== null && "statusCode" in err
      ? Number((err as { statusCode: unknown }).statusCode) || 500
      : 500;
  const code = status === 401 ? "unauthorized" : status === 403 ? "forbidden" : "error";
  return (reply as { status(n: number): { send(b: unknown): unknown } })
    .status(status)
    .send({
      code,
      message: err instanceof Error ? err.message : "error",
    });
}

/** P1 onboarding routes per docs/API_AND_EVENT_CONTRACTS.md (in-memory stores; PG from staging). */
export function registerOnboarding(
  app: FastifyInstance,
  mailer: EmailSender,
  stores: Stores = createStores(),
): Stores {
  // Client creates account + service request (stays pending until provider review).
  app.post("/c/requests", async (req, reply) => {
    try {
      const ctx = clientContextFromHeader(req.headers.authorization);
      const parsed = CreateRequestBody.safeParse(req.body);
      if (!parsed.success) {
        return reply
          .status(400)
          .send({ code: "bad_request", message: "invalid request body" });
      }
      const tenantId = ctx.tenantId as string;
      const id = randomUUID();
      const now = new Date().toISOString();
      stores.accounts.set(tenantId, { id: randomUUID(), tenantId, profile: parsed.data.profile });
      const { intendedUse, expectedTraffic, plannedSources, requestedPlan } = parsed.data;
      const stored: StoredServiceRequest = {
        id,
        tenantId: tenantId as StoredServiceRequest["tenantId"],
        intendedUse,
        expectedTraffic,
        plannedSources,
        requestedPlan,
        status: "pending",
        createdAt: now,
        decidedAt: null,
        decideReason: null,
      };
      stores.requests.set(id, stored);
      audit(ctx, "request.create", `service_request:${id}`);
      return reply.status(201).send({ tenantId, requestId: id });
    } catch (err) {
      return fail(reply, err);
    }
  });

  // Client reads own request only.
  app.get("/c/requests/:id", async (req, reply) => {
    try {
      const ctx = clientContextFromHeader(req.headers.authorization);
      const stored = stores.requests.get((req.params as { id: string }).id);
      if (!stored) return reply.status(404).send({ code: "not_found", message: "no such request" });
      if (stored.tenantId !== ctx.tenantId) {
        return reply.status(403).send({ code: "forbidden", message: "cross-tenant blocked" });
      }
      return { request: stored };
    } catch (err) {
      return fail(reply, err);
    }
  });

  // Provider approves: provisions bot + subscription + widget ID, emails client.
  app.post("/p/requests/:id/approve", async (req, reply) => {
    try {
      const ctx = providerContextFromHeader(req.headers.authorization);
      const stored = stores.requests.get((req.params as { id: string }).id);
      if (!stored) return reply.status(404).send({ code: "not_found", message: "no such request" });
      if (stored.status !== "pending") {
        return reply.status(409).send({ code: "conflict", message: `already ${stored.status}` });
      }
      stored.status = "approved";
      stored.decidedAt = new Date().toISOString();
      const account = stores.accounts.get(stored.tenantId as string);
      const plan = "starter";
      const provisioned = provisionBot(stores, stored.tenantId as string, plan);
      audit(ctx, "request.approve", `service_request:${stored.id}`, "approved");
      await app.backend.mirrorProvision({
        tenantId: stored.tenantId as string,
        botId: provisioned.botId,
        publicWidgetId: provisioned.publicWidgetId,
        plan,
        startAt: provisioned.subscription.startAt,
        endAt: provisioned.subscription.endAt,
        messages: provisioned.subscription.limits.messages,
        tokensIn: provisioned.subscription.limits.tokensIn,
        tokensOut: provisioned.subscription.limits.tokensOut,
      });
      if (account) {
        await app.backend.sendEmail(stored.tenantId as string, {
          to: account.profile.primaryEmail,
          subject: "Your RAGbot service is approved",
          body: `Bot ${provisioned.botId} provisioned. Widget ID: ${provisioned.publicWidgetId}.`,
        });
      }
      return { provisioned };
    } catch (err) {
      return fail(reply, err);
    }
  });

  // Provider rejects (reason required): emails client.
  app.post("/p/requests/:id/reject", async (req, reply) => {
    try {
      const ctx = providerContextFromHeader(req.headers.authorization);
      const body = (req.body ?? {}) as { reason?: unknown };
      if (typeof body.reason !== "string" || body.reason.length < 1) {
        return reply.status(400).send({ code: "bad_request", message: "reason is required" });
      }
      const stored = stores.requests.get((req.params as { id: string }).id);
      if (!stored) return reply.status(404).send({ code: "not_found", message: "no such request" });
      if (stored.status !== "pending") {
        return reply.status(409).send({ code: "conflict", message: `already ${stored.status}` });
      }
      stored.status = "rejected";
      stored.decidedAt = new Date().toISOString();
      stored.decideReason = body.reason;
      audit(ctx, "request.reject", `service_request:${stored.id}`, body.reason);
      const account = stores.accounts.get(stored.tenantId as string);
      if (account) {
        await app.backend.sendEmail(stored.tenantId as string, {
          to: account.profile.primaryEmail,
          subject: "Your RAGbot service request",
          body: `Your request was not approved: ${body.reason}`,
        });
      }
      return { request: stored };
    } catch (err) {
      return fail(reply, err);
    }
  });

  // Client views own subscription.
  app.get("/c/subscriptions", async (req, reply) => {
    try {
      const ctx = clientContextFromHeader(req.headers.authorization);
      const botId = (req.query as { botId?: string }).botId;
      const sub = botId ? stores.subscriptions.get(botId) : undefined;
      if (!sub || sub.tenantId !== ctx.tenantId) {
        return reply.status(403).send({ code: "forbidden", message: "cross-tenant blocked" });
      }
      return { subscription: sub };
    } catch (err) {
      return fail(reply, err);
    }
  });

  // Provider updates subscription: reason always required; suspend/revoke need confirm:true.
  app.put("/p/subscriptions/:botId", async (req, reply) => {
    try {
      const ctx = providerContextFromHeader(req.headers.authorization);
      const parsed = SubscriptionChange.safeParse(req.body);
      if (!parsed.success) {
        return reply.status(400).send({ code: "bad_request", message: "reason is required" });
      }
      const sub = stores.subscriptions.get((req.params as { botId: string }).botId);
      if (!sub) return reply.status(404).send({ code: "not_found", message: "no such subscription" });
      if (requiresConfirmFor(parsed.data.status) && parsed.data.confirm !== true) {
        return reply
          .status(400)
          .send({ code: "confirm_required", message: `${parsed.data.status} requires confirm:true` });
      }
      sub.status = parsed.data.status;
      if (parsed.data.endAt) sub.endAt = parsed.data.endAt;
      // Enforcement is request-time authoritative; publish tombstone + purge CDN too.
      const bot = stores.bots.get(sub.botId);
      if (bot) bot.status = sub.status;
      app.manifests?.tombstone(sub.botId, sub.status);
      await app.backend.mirrorStatus(sub.botId, sub.tenantId as string, sub.status, parsed.data.reason);
      audit(ctx, "subscription.change", `bot:${sub.botId}`, parsed.data.reason);
      return { subscription: sub };
    } catch (err) {
      return fail(reply, err);
    }
  });

  // Allowed origins: Client Owner only (post-approval edits logged).
  app.post("/c/bots/:botId/origins", async (req, reply) => {
    try {
      const ctx = clientContextFromHeader(req.headers.authorization);
      if (ctx.clientRole !== "owner") {
        return reply.status(403).send({ code: "forbidden", message: "owner only" });
      }
      const bot = stores.bots.get((req.params as { botId: string }).botId);
      if (!bot || bot.tenantId !== ctx.tenantId) {
        return reply.status(403).send({ code: "forbidden", message: "cross-tenant blocked" });
      }
      const parsed = OriginValue.safeParse((req.body as { origin?: unknown } ?? {}).origin);
      if (!parsed.success) {
        return reply.status(400).send({ code: "bad_request", message: "invalid origin" });
      }
      const set = stores.origins.get(bot.botId) ?? new Set<string>();
      set.add(parsed.data);
      stores.origins.set(bot.botId, set);
      audit(ctx, "origin.add", `bot:${bot.botId}`, parsed.data);
      return { origins: [...set] };
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.get("/c/bots/:botId/origins", async (req, reply) => {
    try {
      const ctx = clientContextFromHeader(req.headers.authorization);
      const bot = stores.bots.get((req.params as { botId: string }).botId);
      if (!bot || bot.tenantId !== ctx.tenantId) {
        return reply.status(403).send({ code: "forbidden", message: "cross-tenant blocked" });
      }
      return { origins: [...(stores.origins.get(bot.botId) ?? [])] };
    } catch (err) {
      return fail(reply, err);
    }
  });

  return stores;
}
