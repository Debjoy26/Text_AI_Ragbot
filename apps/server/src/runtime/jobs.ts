import type { EmailSender } from "@ragbot/email";
import { audit, type RequestContext } from "./tenant.js";
import { log } from "./logger.js";
import type { Backend } from "./backend.js";
import type { ManifestService } from "../bots/manifest.js";
import type { Stores } from "../bots/store.js";

/**
 * Background jobs (expiry, notices, tombstone). In-process against the memory
 * read model locally; the same checks run in the worker process against PG at
 * staging (pg-boss), where `Backend` mirrors already keep rows in sync.
 */

export interface JobDeps {
  stores: Stores;
  backend: Backend;
  mailer: EmailSender;
  manifests: Pick<ManifestService, "tombstone">;
  now?: () => Date;
}

const SYS: RequestContext = { tenantId: null, actor: "system", role: "system" };
const DAY = 86_400_000;

export interface JobReport {
  expired: string[];
  notified7d: string[];
  notified1d: string[];
}

/** One expiry pass: suspend past-due bots, tombstone, notify. Idempotent. */
export async function runExpiry(deps: JobDeps): Promise<JobReport> {
  const now = (deps.now ?? (() => new Date()))();
  const report: JobReport = { expired: [], notified7d: [], notified1d: [] };
  for (const sub of deps.stores.subscriptions.values()) {
    const end = new Date(sub.endAt).getTime();
    if (sub.status === "active" && Number.isFinite(end) && end <= now.getTime()) {
      sub.status = "expired";
      const bot = deps.stores.bots.get(sub.botId);
      if (bot) bot.status = "expired";
      deps.manifests.tombstone(sub.botId, "expired");
      await deps.backend.mirrorStatus(sub.botId, sub.tenantId as string, "expired", "scheduled expiry");
      audit({ ...SYS, tenantId: sub.tenantId as string }, "subscription.expire", `bot:${sub.botId}`, "scheduled");
      await deps.backend.sendEmail(sub.tenantId as string, {
        to: clientEmail(deps.stores, sub.tenantId as string),
        subject: "Your RAGbot service has ended",
        body: `Bot ${sub.botId} expired on ${sub.endAt}. Contact us to renew.`,
      });
      report.expired.push(sub.botId);
      continue;
    }
    if (sub.status === "active" && Number.isFinite(end)) {
      const left = end - now.getTime();
      const account = deps.stores.accounts.get(sub.tenantId as string);
      const to = account?.profile.primaryEmail ?? "unknown";
      if (left <= DAY && !deps.stores.notified.has(`${sub.botId}:1d`)) {
        deps.stores.notified.add(`${sub.botId}:1d`);
        await deps.backend.sendEmail(sub.tenantId as string, {
          to,
          subject: "Your RAGbot service ends tomorrow",
          body: `Bot ${sub.botId} ends on ${sub.endAt}. Contact us to renew.`,
        });
        audit({ ...SYS, tenantId: sub.tenantId as string }, "subscription.notice", `bot:${sub.botId}`, "1d");
        report.notified1d.push(sub.botId);
      } else if (left <= 7 * DAY && !deps.stores.notified.has(`${sub.botId}:7d`)) {
        deps.stores.notified.add(`${sub.botId}:7d`);
        await deps.backend.sendEmail(sub.tenantId as string, {
          to,
          subject: "Your RAGbot service ends in 7 days",
          body: `Bot ${sub.botId} ends on ${sub.endAt}. Contact us to renew.`,
        });
        audit({ ...SYS, tenantId: sub.tenantId as string }, "subscription.notice", `bot:${sub.botId}`, "7d");
        report.notified7d.push(sub.botId);
      }
    }
  }
  return report;
}

function clientEmail(stores: Stores, tenantId: string): string {
  return stores.accounts.get(tenantId)?.profile.primaryEmail ?? "unknown";
}

/** Interval driver. Returns stop(). Unhooked timers stay unref'd so tests exit. */
export function startJobs(deps: JobDeps, intervalMs = 60_000): () => void {
  const timer = setInterval(() => {
    void runExpiry(deps).catch((err) => log("error", "scheduled job failed", { error: String(err) }));
  }, intervalMs);
  if (typeof timer.unref === "function") timer.unref();
  return () => clearInterval(timer);
}
