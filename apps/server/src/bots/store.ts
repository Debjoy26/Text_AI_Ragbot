import { randomUUID } from "node:crypto";
import type {
  AccountProfile,
  ProvisionResult,
  StoredServiceRequest,
  Subscription,
  VoiceBotSettings,
  WebsiteConfig,
} from "@ragbot/shared";

/**
 * P1 in-memory stores behind narrow interfaces.
 * PG (migrations 001/002, applied identically everywhere) is the durable store
 * from staging on; behavior + schemas stay identical.
 */
export interface AccountLink {
  tenantId: string;
  role: "owner" | "member";
}

export interface TenantKeyEntry {
  mode: "platform" | "managed" | "byok";
  iv: string | null;
  ciphertext: string | null;
  tag: string | null;
  fingerprint: string | null;
  updatedAt: string;
}

export interface Stores {
  accounts: Map<string, { id: string; tenantId: string; profile: AccountProfile; createdAt: string }>;
  requests: Map<string, StoredServiceRequest>;
  bots: Map<string, { botId: string; tenantId: string; publicWidgetId: string; status: string; contact: string | null; createdAt: string }>;
  subscriptions: Map<string, Subscription>;
  origins: Map<string, Set<string>>;
  /** P4 kill switches: global LLM stop. Per-bot kill = subscription suspend + tombstone. */
  flags: { llmStopped: boolean };
  /** P5 Google sign-in: google-sub -> tenant link (created at first sign-in). */
  googleLinks: Map<string, AccountLink>;
  /** Owner-invited emails (lowercased) awaiting first Google sign-in. */
  invites: Map<string, AccountLink>;
  /** P4 unanswered queue: candidate Q/A for client review. Never auto-published. */
  unanswered: { tenantId: string; botId: string; q: string; at: string; reason: "no-answer" | "escalation" }[];
  /** Per-client provider-access grants (view = see, manage = see + change). Memory-only like invites; audit-logged. */
  grants: Map<string, { id: string; tenantId: string; scope: "view" | "manage"; expiresAt: string; revokedAt: string | null; reason: string | null; createdAt: string }>;
  /** P8 sent-notice dedupe (`${botId}:7d|1d`). PG outbox owns this at staging. */
  notified: Set<string>;
  /** Per-tenant Gemini keys (platform default = absent). Secrets stay ciphertext. */
  tenantKeys: Map<string, TenantKeyEntry>;
  /** P4 optional website config per bot — defaults work if never set (§12). */
  websiteConfigs: Map<string, WebsiteConfig>;
  /** P4 provider-gated advanced branding per bot — client sees option only when provider enables for that bot. */
  brandingAllowed: Set<string>;
  /** Provider-wide appearance defaults for every bot; per-bot config overrides when set. */
  globalAppearance: WebsiteConfig | null;
  /** Watermark branding — default on for every bot; provider decides content, can turn off per bot on client request. */
  watermark: { text: string; link: string | null };
  watermarkDisabled: Set<string>;
  /**
   * V1.6 voice flags per bot (memory until V1.7 mirrors to PG — absence
   * means closed, so a reboot fails safe to voice-off, never voice-open).
   */
  voiceSettings: Map<string, VoiceBotSettings & { updatedAt: string }>;
}

export const MAX_UNANSWERED = 500;

export function pushUnanswered(
  stores: Stores,
  entry: { tenantId: string; botId: string; q: string; reason: "no-answer" | "escalation" },
): void {
  stores.unanswered.push({ ...entry, at: new Date().toISOString() });
  while (stores.unanswered.length > MAX_UNANSWERED) stores.unanswered.shift();
}

export function createStores(): Stores {
  return {
    accounts: new Map(),
    requests: new Map(),
    bots: new Map(),
    subscriptions: new Map(),
    origins: new Map(),
    flags: { llmStopped: false },
    googleLinks: new Map(),
    invites: new Map(),
    unanswered: [],
    notified: new Set<string>(),
    tenantKeys: new Map(),
    grants: new Map(),
    websiteConfigs: new Map(),
    brandingAllowed: new Set<string>(),
    globalAppearance: null,
    watermark: { text: "Powered by RAGbot", link: null },
    watermarkDisabled: new Set<string>(),
    voiceSettings: new Map(),
  };
}

export function provisionBot(
  stores: Stores,
  tenantId: string,
  plan: string,
): ProvisionResult {
  const botId = randomUUID();
  const publicWidgetId = `w_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
  const now = new Date();
  const end = new Date(now.getTime() + 30 * 24 * 3600 * 1000);
  const subscription: Subscription = {
    botId,
    tenantId: tenantId as Subscription["tenantId"],
    plan,
    status: "active",
    startAt: now.toISOString(),
    endAt: end.toISOString(),
    limits: { messages: 5000, tokensIn: 100000, tokensOut: 50000 },
    paymentRef: null,
  };
  stores.bots.set(botId, { botId, tenantId, publicWidgetId, status: "active", contact: null, createdAt: now.toISOString() });
  stores.subscriptions.set(botId, subscription);
  return { botId, tenantId: subscription.tenantId, publicWidgetId, subscription };
}
