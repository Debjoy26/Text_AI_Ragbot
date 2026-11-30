import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import {
  AccountDelete,
  AccountProfile,
  BotContact,
  OriginValue,
  requiresConfirmFor,
  ServiceRequest,
  type StoredServiceRequest,
  SubscriptionChange,
} from "@ragbot/shared";
import type { EmailSender } from "@ragbot/email";
import { authenticateClient, authenticateProvider, verifyGoogleToken } from "../auth/auth.js";
import { audit } from "../runtime/tenant.js";
import { offboardTenant } from "./offboard.js";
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
      const ctx = await authenticateClient(req.headers.authorization, (sub) => stores.googleLinks.get(sub));
      const parsed = CreateRequestBody.safeParse(req.body);
      if (!parsed.success) {
        return reply
          .status(400)
          .send({ code: "bad_request", message: "invalid request body" });
      }
      const tenantId = ctx.tenantId as string;
      const id = randomUUID();
      const now = new Date().toISOString();
      stores.accounts.set(tenantId, { id: randomUUID(), tenantId, profile: parsed.data.profile, createdAt: now });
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
      try {
        await app.backend.mirrorRequestCreate({
          id,
          tenantId,
          profile: parsed.data.profile,
          intendedUse,
          expectedTraffic,
          plannedSources,
          requestedPlan,
        });
      } catch (err) {
        console.error("mirrorRequestCreate failed:", err);
        return reply.status(500).send({ code: "persist_failed", message: "request saved in memory but not in the database — retry, and check the database before relying on it" });
      }
      audit(ctx, "request.create", `service_request:${id}`);
      return reply.status(201).send({ tenantId, requestId: id });
    } catch (err) {
      return fail(reply, err);
    }
  });

  // Google sign-in: verifies the ID token, then links (or first-time provisions).
  // Unknown users get a fresh tenant; service request is manual via POST /c/requests (no auto-request).
  app.post("/c/auth/google", async (req, reply) => {
    try {
      const body = (req.body ?? {}) as { idToken?: unknown };
      if (typeof body.idToken !== "string" || !body.idToken) {
        return reply.status(400).send({ code: "bad_request", message: "idToken required" });
      }
      let identity: { sub: string; email: string };
      try {
        identity = await verifyGoogleToken(body.idToken);
      } catch {
        return reply.status(401).send({ code: "unauthorized", message: "invalid google token" });
      }
      const sub = `google:${identity.sub}`;
      const existing = stores.googleLinks.get(sub);
      if (existing) {
        // Self-heal: pre-fix signups never wrote their login link to PG;
        // re-persist on every login so the next rebuild keeps working.
        const knownProfile = stores.accounts.get(existing.tenantId)?.profile;
        if (knownProfile) {
          await app.backend.mirrorSignup({
            tenantId: existing.tenantId,
            profile: knownProfile,
            googleSub: identity.sub,
            email: identity.email.toLowerCase(),
            role: existing.role,
          });
        }
        audit(
          { tenantId: existing.tenantId, actor: `client:${existing.role}`, role: "client" },
          "auth.google",
          `account:${existing.tenantId}`,
        );
        return { tenantId: existing.tenantId, role: existing.role };
      }
      const email = identity.email.toLowerCase();
      const invited = stores.invites.get(email);
      const now = new Date().toISOString();
      if (invited) {
        stores.invites.delete(email);
        stores.googleLinks.set(sub, { tenantId: invited.tenantId, role: invited.role });
        const existingProfile = stores.accounts.get(invited.tenantId)?.profile;
        if (existingProfile) {
          await app.backend.mirrorSignup({
            tenantId: invited.tenantId,
            profile: existingProfile,
            googleSub: identity.sub,
            email,
            role: invited.role,
          });
        }
        audit(
          { tenantId: invited.tenantId, actor: `client:${invited.role}`, role: "client" },
          "auth.google.invite",
          `account:${invited.tenantId}`,
        );
        return { tenantId: invited.tenantId, role: invited.role };
      }
      const tenantId = randomUUID();
      stores.accounts.set(tenantId, {
        id: randomUUID(),
        tenantId,
        createdAt: now,
        profile: {
          primaryEmail: identity.email,
          orgName: null,
          industry: null,
          websiteUrls: ["https://example.com"],
          country: null,
          timezone: null,
          logoUrl: null,
          brandColor: null,
          billingName: null,
          billingEmail: null,
          billingPhone: null,
          billingAddress: null,
          taxNumber: null,
          contactCard: null,
          termsVersion: "v1",
          termsAcceptedAt: now,
        },
      });
      stores.googleLinks.set(sub, { tenantId, role: "owner" });
      await app.backend.mirrorSignup({
        tenantId,
        profile: stores.accounts.get(tenantId)!.profile,
        googleSub: identity.sub,
        email: identity.email.toLowerCase(),
        role: "owner",
      });
      audit({ tenantId, actor: "client:owner", role: "client" }, "auth.google.signup", `account:${tenantId}`);
      return reply.status(201).send({ tenantId, role: "owner" });
    } catch (err) {
      return fail(reply, err);
    }
  });

    // Owner invites a member by email; the invite binds on their first Google sign-in.
    // MVP has exactly two roles and invites always grant Member (Owner is never delegated).
  app.post("/c/members", async (req, reply) => {
    try {
      const ctx = await authenticateClient(req.headers.authorization, (s) => stores.googleLinks.get(s));
      if (ctx.clientRole !== "owner") {
        return reply.status(403).send({ code: "forbidden", message: "owner only" });
      }
      const body = (req.body ?? {}) as { email?: unknown; role?: unknown };
      if (typeof body.email !== "string" || !body.email.includes("@")) {
        return reply.status(400).send({ code: "bad_request", message: "valid email required" });
      }
    const role = "member" as const;
    stores.invites.set(body.email.toLowerCase(), { tenantId: ctx.tenantId as string, role });
      audit(ctx, "member.invite", `account:${ctx.tenantId}`, body.email);
      return reply.status(201).send({ email: body.email.toLowerCase(), role });
    } catch (err) {
      return fail(reply, err);
    }
  });

  // Client reads own request only.
  app.get("/c/requests/:id", async (req, reply) => {
    try {
      const ctx = await authenticateClient(req.headers.authorization, (sub) => stores.googleLinks.get(sub));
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
      const ctx = await authenticateProvider(req.headers.authorization, req.headers["cf-access-jwt-assertion"]);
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
      await app.backend.mirrorRequestDecide(stored.id, stored.tenantId as string, "approved", null);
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
      const ctx = await authenticateProvider(req.headers.authorization, req.headers["cf-access-jwt-assertion"]);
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
      await app.backend.mirrorRequestDecide(stored.id, stored.tenantId as string, "rejected", body.reason);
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

  // Client lists own bots (for dashboard + install snippet).
  app.get("/c/bots", async (req, reply) => {
    try {
      const ctx = await authenticateClient(req.headers.authorization, (s) => stores.googleLinks.get(s));
      const bots = [...stores.bots.values()]
        .filter((b) => b.tenantId === ctx.tenantId)
        .map((b) => ({ botId: b.botId, publicWidgetId: b.publicWidgetId, status: b.status, contact: b.contact ?? null, createdAt: b.createdAt }));
      return { bots };
    } catch (err) {
      return fail(reply, err);
    }
  });

  // Provider lists service requests (optional ?status= filter) with requester email.
  app.get("/p/requests", async (req, reply) => {
    try {
      await authenticateProvider(req.headers.authorization, req.headers["cf-access-jwt-assertion"]);
      const status = (req.query as { status?: string }).status;
      const items = [...stores.requests.values()]
        .filter((r) => !status || r.status === status)
        .map((r) => ({
          ...r,
          requesterEmail: stores.accounts.get(r.tenantId as string)?.profile.primaryEmail ?? null,
        }));
      return { requests: items };
    } catch (err) {
      return fail(reply, err);
    }
  });

  // Provider lists all bots with status.
  app.get("/p/bots", async (req, reply) => {
    try {
      await authenticateProvider(req.headers.authorization, req.headers["cf-access-jwt-assertion"]);
      return {
        bots: [...stores.bots.values()].map((b) => ({
          botId: b.botId,
          tenantId: b.tenantId,
          publicWidgetId: b.publicWidgetId,
          status: b.status,
          contact: b.contact ?? null,
          createdAt: b.createdAt,
        })),
      };
    } catch (err) {
      return fail(reply, err);
    }
  });

  // Client sets the escalation contact (handoff target) for one of their bots. Owner only.
  app.post("/c/bots/:botId/contact", async (req, reply) => {
    try {
      const ctx = await authenticateClient(req.headers.authorization, (sub) => stores.googleLinks.get(sub));
      if (ctx.clientRole !== "owner") {
        return reply.status(403).send({ code: "forbidden", message: "owner only" });
      }
      const bot = stores.bots.get((req.params as { botId: string }).botId);
      if (!bot || bot.tenantId !== ctx.tenantId) {
        return reply.status(403).send({ code: "forbidden", message: "cross-tenant blocked" });
      }
      const body = req.body as { contact?: unknown };
      const contact = body.contact === "" ? null : body.contact;
      const checked = BotContact.safeParse({ contact });
      if (!checked.success) {
        return reply.status(400).send({ code: "bad_request", message: "contact must be text (max 200 chars) or null" });
      }
      bot.contact = checked.data.contact;
      await app.backend.mirrorBotContact(bot.botId, ctx.tenantId as string, checked.data.contact);
      audit(ctx, "bot.contact", `bot:${bot.botId}`, checked.data.contact ?? "cleared");
      return { botId: bot.botId, contact: bot.contact };
    } catch (err) {
      return fail(reply, err);
    }
  });

  // Client views own subscription.
  app.get("/c/subscriptions", async (req, reply) => {
    try {
      const ctx = await authenticateClient(req.headers.authorization, (sub) => stores.googleLinks.get(sub));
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

  // Provider views + updates subscriptions (reason always required; suspend/revoke need confirm:true).
  app.get("/p/subscriptions/:botId", async (req, reply) => {
    try {
      await authenticateProvider(req.headers.authorization, req.headers["cf-access-jwt-assertion"]);
      const sub = stores.subscriptions.get((req.params as { botId: string }).botId);
      if (!sub) return reply.status(404).send({ code: "not_found", message: "no such subscription" });
      return { subscription: sub };
    } catch (err) {
      return fail(reply, err);
    }
  });

  // Provider updates subscription: reason always required; suspend/revoke need confirm:true.
  app.put("/p/subscriptions/:botId", async (req, reply) => {
    try {
      const ctx = await authenticateProvider(req.headers.authorization, req.headers["cf-access-jwt-assertion"]);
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
      const ctx = await authenticateClient(req.headers.authorization, (sub) => stores.googleLinks.get(sub));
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
      try {
        await app.backend.mirrorOrigin(ctx.tenantId as string, bot.botId, parsed.data, `client:${ctx.clientRole}`);
      } catch (err) {
        console.error("mirrorOrigin failed:", err);
        return reply.status(500).send({ code: "persist_failed", message: "origin saved in memory but not in the database — retry, and check the database before relying on it" });
      }
      audit(ctx, "origin.add", `bot:${bot.botId}`, parsed.data);
      return { origins: [...set] };
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.get("/c/bots/:botId/origins", async (req, reply) => {
    try {
      const ctx = await authenticateClient(req.headers.authorization, (sub) => stores.googleLinks.get(sub));
      const bot = stores.bots.get((req.params as { botId: string }).botId);
      if (!bot || bot.tenantId !== ctx.tenantId) {
        return reply.status(403).send({ code: "forbidden", message: "cross-tenant blocked" });
      }
      return { origins: [...(stores.origins.get(bot.botId) ?? [])] };
    } catch (err) {
      return fail(reply, err);
    }
  });

  // Account deletion: owner-only, explicit confirm. Revokes every bot
  // (services stop immediately), purges serving data, severs login.
  app.delete("/c/account", async (req, reply) => {
    try {
      const ctx = await authenticateClient(req.headers.authorization, (sub) => stores.googleLinks.get(sub));
      if (ctx.clientRole !== "owner") {
        return reply.status(403).send({ code: "forbidden", message: "owner only" });
      }
      const parsed = AccountDelete.safeParse(req.body);
      if (!parsed.success) {
        return reply.status(400).send({ code: "bad_request", message: "confirm:true and reason required" });
      }
      const report = await offboardTenant(
        { stores, manifests: app.manifests, knowledge: app.knowledge, backend: app.backend },
        ctx,
        ctx.tenantId as string,
        parsed.data.reason,
      );
      return { deleted: true, ...report };
    } catch (err) {
      return fail(reply, err);
    }
  });

  // Provider console dashboard: every client tenant with contact, bots, and status.
  app.get("/p/clients", async (req, reply) => {
    try {
      await authenticateProvider(req.headers.authorization, req.headers["cf-access-jwt-assertion"]);
      const clients = [...stores.accounts.values()].map((a) => {
        const bots = [...stores.bots.values()].filter((b) => b.tenantId === a.tenantId);
        const statuses = new Set(bots.map((b) => b.status));
        return {
          tenantId: a.tenantId,
          email: a.profile.primaryEmail,
          orgName: a.profile.orgName,
          createdAt: a.createdAt,
          bots: bots.map((b) => ({ botId: b.botId, publicWidgetId: b.publicWidgetId, status: b.status, createdAt: b.createdAt })),
          status: bots.length === 0 ? "no-bots" : statuses.has("active") ? "active" : [...statuses][0],
        };
      });
      return { clients };
    } catch (err) {
      return fail(reply, err);
    }
  });

  return stores;
}
