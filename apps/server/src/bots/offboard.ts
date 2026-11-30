import type { Backend } from "../runtime/backend.js";
import type { ManifestService } from "./manifest.js";
import type { KnowledgeStore } from "../knowledge/rag.js";
import type { Stores } from "./store.js";
import { audit, type RequestContext } from "../runtime/tenant.js";

export interface OffboardReport {
  botsRevoked: string[];
  docsRemoved: number;
  faqsRemoved: number;
}

/**
 * Account deletion (owner-confirmed): every bot of the tenant is revoked
 * (services stop immediately), manifests tombstoned + purged, tenant
 * knowledge/FAQs/origins/requests/keys removed from the serving stores,
 * profile PII nulled (email + terms kept as the identifier + notice address),
 * and Google/invite links dropped — the same Gmail signing in again starts a
 * FRESH tenant. Audit rows are retained per the 12-month rule (never deleted).
 */
export async function offboardTenant(
  deps: { stores: Stores; manifests: ManifestService; knowledge: KnowledgeStore; backend: Backend },
  ctx: RequestContext,
  tenantId: string,
  reason: string,
): Promise<OffboardReport> {
  const { stores, manifests, knowledge, backend } = deps;
  const botIds = [...stores.bots.values()].filter((b) => b.tenantId === tenantId).map((b) => b.botId);
  for (const botId of botIds) {
    const bot = stores.bots.get(botId);
    if (bot) bot.status = "revoked";
    const sub = stores.subscriptions.get(botId);
    if (sub) sub.status = "revoked";
    manifests.tombstone(botId, "revoked");
    await backend.mirrorStatus(botId, tenantId, "revoked", reason);
  }
  const removed = knowledge.removeTenant(tenantId);
  const dropped = manifests.removeTenant(tenantId, botIds, "revoked");
  for (const [id, r] of stores.requests) {
    if (r.tenantId === tenantId) stores.requests.delete(id);
  }
  for (const botId of botIds) stores.origins.delete(botId);
  stores.tenantKeys.delete(tenantId);
  await backend.mirrorKey(tenantId, {
    mode: "platform",
    ciphertext: null,
    iv: null,
    tag: null,
    fingerprint: null,
  });
  const account = stores.accounts.get(tenantId);
  const email = account?.profile.primaryEmail ?? "";
  if (account) {
    account.profile = {
      ...account.profile,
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
    };
  }
  await backend.mirrorOffboardAccount(tenantId);
  for (const [sub, link] of stores.googleLinks) {
    if (link.tenantId === tenantId) stores.googleLinks.delete(sub);
  }
  for (const [em, link] of stores.invites) {
    if (link.tenantId === tenantId) stores.invites.delete(em);
  }
  if (email) {
    await backend.sendEmail(tenantId, {
      to: email,
      subject: "Your RAGbot account was deleted",
      body: `Your account and all its bots were revoked and removed (${reason}). Audit records are retained per our retention policy.`,
    });
  }
  audit(ctx, "account.delete", `account:${tenantId}`, reason);
  return { botsRevoked: botIds, docsRemoved: removed.docs, faqsRemoved: dropped.faqs };
}
