import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import type { FastifyInstance } from "fastify";
import {
  FaqApproval,
  FaqAuthor,
  STATUS_TTL_SECONDS,
  type FaqEntry,
  type Manifest,
  type StatusToken,
} from "@ragbot/shared";
import { authenticateClient } from "../auth/auth.js";
import { audit } from "../runtime/tenant.js";
import type { Stores } from "./store.js";

/**
 * P3 manifest service: approved FAQs -> versioned signed manifests,
 * short-lived signed status tokens, tombstone + purge on suspend/expire/revoke.
 * CDN purge is a recorded no-op locally/behind an interface (Cloudflare in staging/prod).
 */

export interface FaqRecord {
  id: string;
  botId: string;
  tenantId: string;
  q: string;
  a: string;
  contact: string | null;
  status: "draft" | "approved";
  disclosureConfirmedAt: string | null;
}

export interface CdnPurger {
  purge(keys: string[]): void;
}

export class RecordingPurger implements CdnPurger {
  readonly purged: string[] = [];
  purge(keys: string[]): void {
    this.purged.push(...keys);
  }
}

export class ManifestService {
  readonly faqs = new Map<string, FaqRecord>();
  readonly manifests = new Map<string, Manifest>();
  readonly purger: CdnPurger;
  private readonly secret: string;

  constructor(secret: string, purger: CdnPurger = new RecordingPurger()) {
    this.secret = secret;
    this.purger = purger;
  }

  sign(payload: string): string {
    return createHmac("sha256", this.secret).update(payload).digest("hex");
  }

  verify(payload: string, signature: string): boolean {
    const expected = Buffer.from(this.sign(payload), "hex");
    const actual = Buffer.from(signature, "hex");
    return expected.length === actual.length && timingSafeEqual(expected, actual);
  }

  authorFaq(tenantId: string, botId: string, input: { q: string; a: string; contact: string | null }): FaqRecord {
    const faq: FaqRecord = {
      id: randomUUID(),
      botId,
      tenantId,
      ...input,
      status: "draft",
      disclosureConfirmedAt: null,
    };
    this.faqs.set(faq.id, faq);
    return faq;
  }

  approveFaq(faqId: string): FaqRecord {
    const faq = this.faqs.get(faqId);
    if (!faq) throw Object.assign(new Error("no such faq"), { statusCode: 404 });
    faq.status = "approved";
    faq.disclosureConfirmedAt = new Date().toISOString();
    return faq;
  }

  /** Only approved FAQs with recorded disclosure may publish. Publishes a new immutable version. */
  approvedCount(botId: string, tenantId: string): number {
    return [...this.faqs.values()].filter(
      (f) => f.botId === botId && f.tenantId === tenantId && f.status === "approved",
    ).length;
  }
  publish(botId: string, tenantId: string): Manifest {
    const approved: FaqEntry[] = [...this.faqs.values()]
      .filter((f) => f.botId === botId && f.tenantId === tenantId && f.status === "approved")
      .map((f) => ({ id: f.id, q: f.q, a: f.a, contact: f.contact }));
    const version = (this.manifests.get(botId)?.version ?? 0) + 1;
    const core = JSON.stringify({ botId, version, faqs: approved });
    const manifest: Manifest = {
      botId,
      version,
      publishedAt: new Date().toISOString(),
      faqs: approved,
      signature: this.sign(core),
    };
    this.manifests.set(botId, manifest);
    this.purger.purge([`manifest:${botId}:v${version}`]);
    return manifest;
  }

  statusToken(botId: string, tenantId: string, botStatus: string, now = new Date()): StatusToken {
    const version = this.manifests.get(botId)?.version ?? 0;
    const validUntil = new Date(now.getTime() + STATUS_TTL_SECONDS * 1000).toISOString();
    const core = JSON.stringify({ botId, status: botStatus, validUntil, version });
    return {
      botId,
      status: botStatus as StatusToken["status"],
      validUntil,
      manifestMinVersion: version,
      signature: this.sign(core),
    };
  }

  /** Suspend/expire/revoke: tombstone status + purge. The widget fail-closes past expiry. */
  tombstone(botId: string, status: string): void {
    this.purger.purge([`tombstone:${botId}:${status}`, `manifest:${botId}:*`, `status:${botId}`]);
  }

  /** Offboarding: tombstone every bot of a tenant, then drop its FAQ + manifest records. */
  removeTenant(tenantId: string, botIds: string[], status: string): { faqs: number; manifests: number } {
    let faqs = 0;
    let manifests = 0;
    for (const botId of botIds) this.tombstone(botId, status);
    for (const [id, f] of this.faqs) {
      if (f.tenantId === tenantId) {
        this.faqs.delete(id);
        faqs += 1;
      }
    }
    // Manifests are keyed by botId; the tenant's bots identify its manifests.
    for (const botId of botIds) {
      if (this.manifests.delete(botId)) manifests += 1;
    }
    return { faqs, manifests };
  }
}

export function registerManifests(
  app: FastifyInstance,
  stores: Stores,
  secret: string,
): ManifestService {
  const service = new ManifestService(secret);
  app.decorate("manifests", service);

  function ownBot(tenantId: string, botId: string) {
    const bot = stores.bots.get(botId);
    if (!bot || bot.tenantId !== tenantId) {
      throw Object.assign(new Error("cross-tenant blocked"), { statusCode: 403 });
    }
    return bot;
  }

  // Client authors a Q&A (draft only — never served until approved + published).
  app.post("/c/faqs", async (req, reply) => {
    try {
      const ctx = await authenticateClient(req.headers.authorization, (sub) => stores.googleLinks.get(sub));
      const tenantId = ctx.tenantId as string;
      const body = (req.body ?? {}) as { botId?: unknown; faq?: unknown };
      if (typeof body.botId !== "string") {
        return reply.status(400).send({ code: "bad_request", message: "botId required" });
      }
      ownBot(tenantId, body.botId);
      const parsed = FaqAuthor.safeParse(body.faq);
      if (!parsed.success) {
        return reply.status(400).send({ code: "bad_request", message: "invalid faq" });
      }
      const faq = service.authorFaq(tenantId, body.botId, parsed.data);
      audit(ctx, "faq.author", `faq:${faq.id}`, body.botId);
      void app.backend
        .mirrorFaqAuthor(tenantId, body.botId, faq.id, faq.q, faq.a, faq.contact)
        .catch(() => {});
      return reply.status(201).send({ faq });
    } catch (err) {
      const status = (err as { statusCode?: number }).statusCode ?? 500;
      return reply.status(status).send({ code: "error", message: "error" });
    }
  });

  // Client approves (records public-disclosure confirmation).
  app.post("/c/faqs/:faqId/approve", async (req, reply) => {
    try {
      const ctx = await authenticateClient(req.headers.authorization, (sub) => stores.googleLinks.get(sub));
      const tenantId = ctx.tenantId as string;
      if (FaqApproval.safeParse(req.body).success !== true) {
        return reply.status(400).send({ code: "bad_request", message: "disclosureConfirmed:true required" });
      }
      const faq = service.faqs.get((req.params as { faqId: string }).faqId);
      if (!faq || faq.tenantId !== tenantId) {
        return reply.status(403).send({ code: "forbidden", message: "cross-tenant blocked" });
      }
      const approved = service.approveFaq(faq.id);
      audit(ctx, "faq.approve", `faq:${faq.id}`, faq.botId);
      void app.backend.mirrorFaqApprove(tenantId, faq.id).catch(() => {});
      return { faq: approved };
    } catch (err) {
      const status = (err as { statusCode?: number }).statusCode ?? 500;
      return reply.status(status).send({ code: "error", message: "error" });
    }
  });

  // Client publishes a new manifest version (approved FAQs only).
  app.post("/c/manifests/publish", async (req, reply) => {
    try {
      const ctx = await authenticateClient(req.headers.authorization, (sub) => stores.googleLinks.get(sub));
      const tenantId = ctx.tenantId as string;
      const botId = (req.body as { botId?: unknown } ?? {}).botId;
      if (typeof botId !== "string") {
        return reply.status(400).send({ code: "bad_request", message: "botId required" });
      }
      ownBot(tenantId, botId);
      if (service.approvedCount(botId, tenantId) === 0) {
        return reply.status(409).send({ code: "conflict", message: "nothing approved to publish" });
      }
      const manifest = service.publish(botId, tenantId);
      audit(ctx, "manifest.publish", `bot:${botId}`, `v${manifest.version}`);
      void app.backend
        .mirrorManifestPublish(tenantId, botId, manifest.faqs.map((f) => ({ id: f.id, q: f.q, a: f.a, contact: f.contact ?? null })), manifest.signature)
        .catch(() => {});
      return reply.status(201).send({ manifest });
    } catch (err) {
      const status = (err as { statusCode?: number }).statusCode ?? 500;
      return reply.status(status).send({ code: "error", message: "error" });
    }
  });

  // Public: versioned manifest (approved public content only — origin binding cannot protect it).
  // Accepts the internal bot id or the public widget id (the snippet only knows the latter).
  function resolveBot(idOrPublic: string) {
    return stores.bots.get(idOrPublic) ?? [...stores.bots.values()].find((b) => b.publicWidgetId === idOrPublic);
  }
  app.get("/m/:botId/manifest", async (req, reply) => {
    const bot = resolveBot((req.params as { botId: string }).botId);
    if (!bot) return reply.status(404).send({ code: "not_found", message: "no such bot" });
    const manifest = service.manifests.get(bot.botId);
    if (!manifest) return reply.status(404).send({ code: "not_found", message: "no manifest" });
    reply.header("cache-control", "public, max-age=86400, immutable");
    return manifest;
  });

  // Public: short-lived signed status (authoritative; tiny cache).
  app.get("/m/:botId/status", async (req, reply) => {
    const bot = resolveBot((req.params as { botId: string }).botId);
    if (!bot) return reply.status(404).send({ code: "not_found", message: "no such bot" });
    reply.header("cache-control", "public, max-age=60");
    return service.statusToken(bot.botId, bot.tenantId, bot.status);
  });

  return service;
}
