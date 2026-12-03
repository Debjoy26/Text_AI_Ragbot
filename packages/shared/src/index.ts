import { z } from "zod";

/** Single source of contracts — docs/API_AND_EVENT_CONTRACTS.md mirrors these schemas. */

// Tenant + roles (docs/DATA_MODEL.md, SECURITY_AND_PRIVACY.md)
export const TenantId = z.string().uuid().brand<"TenantId">();
export type TenantId = z.infer<typeof TenantId>;
export const Role = z.enum(["owner", "member", "provider"]);
export type Role = z.infer<typeof Role>;

// Subscription (no grace period; request-time enforcement authoritative)
export const SubscriptionStatus = z.enum([
  "pending",
  "active",
  "suspended",
  "revoked",
  "expired",
]);
export type SubscriptionStatus = z.infer<typeof SubscriptionStatus>;
export const Subscription = z.object({
  botId: z.string().min(1),
  tenantId: TenantId,
  plan: z.string().min(1),
  status: SubscriptionStatus,
  startAt: z.string().datetime(),
  endAt: z.string().datetime(),
  limits: z.object({
    messages: z.number().int().nonnegative(),
    tokensIn: z.number().int().nonnegative(),
    tokensOut: z.number().int().nonnegative(),
  }),
  paymentRef: z.string().max(120).nullable(),
});
export type Subscription = z.infer<typeof Subscription>;

// Bot status token (short-lived; widget refuses answers past validUntil)
export const BotStatus = z.enum([
  "pending",
  "active",
  "suspended",
  "revoked",
  "expired",
]);
export type BotStatus = z.infer<typeof BotStatus>;
export const StatusToken = z.object({
  botId: z.string().min(1),
  status: BotStatus,
  validUntil: z.string().datetime(),
  manifestMinVersion: z.number().int().nonnegative(),
  signature: z.string().min(1),
});
export type StatusToken = z.infer<typeof StatusToken>;

// FAQ manifest entry + manifest (public content only — never secrets/PII)
export const FaqEntry = z.object({
  id: z.string().min(1),
  q: z.string().min(1).max(2000),
  a: z.string().min(1).max(8000),
  contact: z.string().max(500).nullable(),
});
export type FaqEntry = z.infer<typeof FaqEntry>;
export const Manifest = z.object({
  botId: z.string().min(1),
  version: z.number().int().nonnegative(),
  publishedAt: z.string().datetime(),
  faqs: z.array(FaqEntry).max(500),
  signature: z.string().min(1),
});
export type Manifest = z.infer<typeof Manifest>;

// Chat: server builds history so last turn is always the user (rejects model-final)
export const ChatRole = z.enum(["user", "assistant", "system"]);
export type ChatRole = z.infer<typeof ChatRole>;
export const ChatTurn = z.object({
  role: ChatRole,
  content: z.string().min(1).max(16000),
});
export type ChatTurn = z.infer<typeof ChatTurn>;
export const ChatRequest = z
  .object({
    sessionToken: z.string().min(1),
    message: z.string().min(1).max(4000),
    idempotencyKey: z.string().uuid(),
  })
  .strict();
export type ChatRequest = z.infer<typeof ChatRequest>;

export const MAX_VERIFIABLE_STATEMENTS = 8;
export const EvidenceVerificationResult = z.object({
  supported: z.array(z.object({
    statementId: z.number().int().min(1).max(MAX_VERIFIABLE_STATEMENTS),
    passageId: z.number().int().min(1).max(3),
    quote: z.string().trim().min(3).max(160),
  }).strict()).max(MAX_VERIFIABLE_STATEMENTS),
}).strict();

/** Fail-closed: history ending in a non-user turn is rejected before any LLM call. */
export function assertHistoryEndsWithUser(history: ChatTurn[]): void {
  const last = history[history.length - 1];
  if (!last || last.role !== "user") {
    throw new Error("history must end with a user turn");
  }
}

/** Status gate for cached FAQ answers (≤15 min staleness; fail closed). */
export function isStatusValidForFaq(
  token: StatusToken,
  now: Date = new Date(),
): boolean {
  if (token.status !== "active") return false;
  return new Date(token.validUntil).getTime() > now.getTime();
}

// ---- P1 onboarding contracts (docs/API_AND_EVENT_CONTRACTS.md) ----

// Client profile: everything nullable except Google-verified email + terms.
export const AccountProfile = z.object({
  primaryEmail: z.string().email(),
  orgName: z.string().max(200).nullable(),
  industry: z.string().max(200).nullable(),
  websiteUrls: z.array(z.string().url().max(500)).min(1).max(10),
  country: z.string().max(100).nullable(),
  timezone: z.string().max(100).nullable(),
  logoUrl: z.string().url().max(500).nullable(),
  brandColor: z.string().max(20).nullable(),
  billingName: z.string().max(200).nullable(),
  billingEmail: z.string().email().max(200).nullable(),
  billingPhone: z.string().max(50).nullable(),
  billingAddress: z.string().max(1000).nullable(),
  taxNumber: z.string().max(100).nullable(),
  contactCard: z.string().max(2000).nullable(),
  termsVersion: z.string().min(1),
  termsAcceptedAt: z.string().datetime(),
});
export type AccountProfile = z.infer<typeof AccountProfile>;

export const ServiceRequestStatus = z.enum([
  "pending",
  "approved",
  "rejected",
]);
export type ServiceRequestStatus = z.infer<typeof ServiceRequestStatus>;
export const ServiceRequest = z.object({
  intendedUse: z.string().max(2000).nullable(),
  expectedTraffic: z.string().max(500).nullable(),
  plannedSources: z.array(z.string().max(500)).max(20).nullable(),
  requestedPlan: z.string().max(100).nullable(),
});
export type ServiceRequest = z.infer<typeof ServiceRequest>;
export const StoredServiceRequest = ServiceRequest.extend({
  id: z.string().min(1),
  tenantId: TenantId,
  status: ServiceRequestStatus,
  createdAt: z.string().datetime(),
  decidedAt: z.string().datetime().nullable(),
  decideReason: z.string().max(1000).nullable(),
});
export type StoredServiceRequest = z.infer<typeof StoredServiceRequest>;

export const MemberRole = z.enum(["owner", "member"]);
export type MemberRole = z.infer<typeof MemberRole>;
export const Member = z.object({
  id: z.string().min(1),
  tenantId: TenantId,
  email: z.string().email(),
  name: z.string().max(200).nullable(),
  phone: z.string().max(50).nullable(),
  role: MemberRole,
  lastSignInAt: z.string().datetime().nullable(),
});
export type Member = z.infer<typeof Member>;

// Allowed origin: hostname (optionally with port). Enforced server-side on every visitor call.
const ORIGIN_RE = /^(https?:\/\/)?[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*(:\d{1,5})?$/i;
export const OriginValue = z
  .string()
  .min(1)
  .max(253)
  .refine((v) => ORIGIN_RE.test(v), "invalid origin hostname");
export type OriginValue = z.infer<typeof OriginValue>;

// Subscription change: every mutation needs a reason; suspend/revoke need confirm:true.
export const SubscriptionChange = z.object({
  status: SubscriptionStatus,
  reason: z.string().min(1).max(1000),
  confirm: z.boolean().default(false),
  endAt: z.string().datetime().optional(),
});
export type SubscriptionChange = z.infer<typeof SubscriptionChange>;

export function requiresConfirmFor(status: SubscriptionStatus): boolean {
  return status === "suspended" || status === "revoked";
}

export const ProvisionResult = z.object({
  botId: z.string().min(1),
  tenantId: TenantId,
  publicWidgetId: z.string().min(1),
  subscription: Subscription,
});
export type ProvisionResult = z.infer<typeof ProvisionResult>;

// ---- P2 knowledge contracts (docs/PRODUCT_REQUIREMENTS.md §5) ----

/** Hard limits: changing these changes cost + storage for every tenant. */
export const MAX_DOC_BYTES = 20 * 1024 * 1024;
export const MAX_DOCS_PER_TENANT = 50;
export const CHUNK_SIZE_CHARS = 1000;
export const CHUNK_OVERLAP_CHARS = 200;
export const MAX_REDIRECTS = 3;
export const MAX_FETCH_BYTES = 5 * 1024 * 1024;

export const DocumentSource = z.enum(["pdf", "url", "text"]);
export type DocumentSource = z.infer<typeof DocumentSource>;
export const DocumentIngest = z.object({
  source: DocumentSource,
  /** text: raw content. url: http(s) URL. pdf: base64 bytes (%PDF magic enforced). */
  content: z.string().min(1).max(MAX_DOC_BYTES),
  contentType: z.string().max(200).nullable(),
});
export type DocumentIngest = z.infer<typeof DocumentIngest>;

export const Chunk = z.object({
  index: z.number().int().nonnegative(),
  text: z.string().min(1),
  tokenEstimate: z.number().int().nonnegative(),
});
export type Chunk = z.infer<typeof Chunk>;

export const IngestJobStatus = z.enum([
  "pending",
  "running",
  "active",
  "failed",
]);
export type IngestJobStatus = z.infer<typeof IngestJobStatus>;
export const IngestJob = z.object({
  id: z.string().min(1),
  tenantId: TenantId,
  botId: z.string().min(1),
  source: DocumentSource,
  status: IngestJobStatus,
  version: z.number().int().nonnegative(),
  chunkCount: z.number().int().nonnegative(),
  error: z.string().max(1000).nullable(),
  createdAt: z.string().datetime(),
});
export type IngestJob = z.infer<typeof IngestJob>;

export const RetrievalHit = z.object({
  chunkIndex: z.number().int().nonnegative(),
  jobId: z.string().min(1),
  text: z.string().min(1),
  score: z.number(),
});
export type RetrievalHit = z.infer<typeof RetrievalHit>;

// ---- P3 local-FAQ contracts (docs/WIDGET_SPEC.md) ----

/** Short-lived status re-checked at least every 15 min; fail closed past expiry. */
export const STATUS_TTL_SECONDS = 15 * 60;

/** Client-authored FAQ; public-disclosure confirmation recorded at approval. */
export const FaqAuthor = z.object({
  q: z.string().min(1).max(2000),
  a: z.string().min(1).max(8000),
  contact: z.string().max(500).nullable(),
});
export type FaqAuthor = z.infer<typeof FaqAuthor>;

export const FaqApproval = z.object({
  /** The client confirms this Q&A is approved for public disclosure. */
  disclosureConfirmed: z.literal(true),
});
export type FaqApproval = z.infer<typeof FaqApproval>;

export const FaqRecordStatus = z.enum(["draft", "approved"]);
export type FaqRecordStatus = z.infer<typeof FaqRecordStatus>;

// Account deletion: owner-only, explicit confirm + reason. Executes revoke +
// purge + unlink immediately; audit + 12-month retention rules still apply.
export const AccountDelete = z.object({
  confirm: z.literal(true),
  reason: z.string().min(1).max(1000),
});
export type AccountDelete = z.infer<typeof AccountDelete>;

// Per-bot escalation contact (handoff target). Shown to visitors only inside
// the handoff message when severity triggers; never a secret, always client-owned.
export const BotContact = z.object({
  contact: z.string().trim().min(1).max(200).nullable(),
});
export type BotContact = z.infer<typeof BotContact>;

// P4 website config — optional per-client customization; basic defaults work if not set (§12).
export const WebsiteConfig = z.object({
  displayName: z.string().max(100).nullable(),
  welcomeMessage: z.string().max(500).nullable(),
  brandColor: z.string().max(20).nullable(),
  tone: z.enum(["friendly", "professional", "concise"]).nullable(),
  instructions: z.string().max(2000).nullable(),
  placement: z.enum(["bottom-right", "bottom-left"]).nullable(),
  startersEnabled: z.boolean().nullable(),
  visibility: z.boolean().nullable(),
  /** Provider-owned bot check: when true, /v/session enforces Turnstile. Default off. */
  challengeRequired: z.boolean().nullable(),
});
export type WebsiteConfig = z.infer<typeof WebsiteConfig>;

export const WebsiteConfigUpdate = WebsiteConfig.partial();
export type WebsiteConfigUpdate = z.infer<typeof WebsiteConfigUpdate>;

// Provider access grants: the client explicitly permits the provider to SEE
// (view) or SEE + CHANGE (manage) their dashboard data. Missing/expired/
// revoked grants fail closed. Manage implies view.
export const GrantScope = z.enum(["view", "manage"]);
export type GrantScope = z.infer<typeof GrantScope>;

export const GrantCreate = z.object({
  scope: GrantScope,
  /** Days from now (1–90). */
  daysValid: z.number().int().min(1).max(90),
  reason: z.string().min(1).max(500),
});
export type GrantCreate = z.infer<typeof GrantCreate>;

export const GrantRecord = z.object({
  id: z.string().min(1),
  tenantId: TenantId,
  scope: GrantScope,
  expiresAt: z.string().datetime(),
  revokedAt: z.string().datetime().nullable(),
  reason: z.string().nullable(),
  createdAt: z.string().datetime(),
  active: z.boolean(),
});
export type GrantRecord = z.infer<typeof GrantRecord>;

// ---- Per-tenant Gemini key contracts (platform | managed | byok) ----

/**
 * platform: shared env key (default). managed: provider-provisioned key for
 * this tenant (client pays provider). byok: client-supplied key (client pays
 * Google). Mode only; the secret itself never crosses the API except inbound
 * at set-time and is never returned.
 */
export const KeyMode = z.enum(["platform", "managed", "byok"]);
export type KeyMode = z.infer<typeof KeyMode>;

export const KeySet = z
  .object({
    mode: KeyMode,
    /** Required for managed/byok; forbidden for platform. Validated, encrypted, never logged. */
    key: z.string().min(20).max(500).optional(),
  })
  .superRefine((v, ctx) => {
    if (v.mode === "platform" && v.key !== undefined) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "key forbidden for platform" });
    }
    if (v.mode !== "platform" && v.key === undefined) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "key required for managed/byok" });
    }
  });
export type KeySet = z.infer<typeof KeySet>;

/** Status view: fingerprint only (`…last4`), never the secret. */
export const KeyStatus = z.object({
  mode: KeyMode,
  fingerprint: z.string().nullable(),
  updatedAt: z.string().datetime().nullable(),
});
export type KeyStatus = z.infer<typeof KeyStatus>;

/* ------------------------------------------------------------------ */
/* V1 voice input (M2 speak-in, read-out). Contracts first: every voice */
/* route validates these at startup-shaped boundaries; the widget, the  */
/* server, and the portal/console all import from here — never dup.     */
/* ------------------------------------------------------------------ */

/** Per-bot voice modes. M1 text is always on and needs no flag. M3 requires M2 + spoken replies. */
export const VoiceCapabilities = z
  .object({
    voiceInput: z.boolean(),
    spokenReplies: z.boolean(),
    voiceConversation: z.boolean(),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.voiceConversation && !(v.voiceInput && v.spokenReplies)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "voiceConversation requires voiceInput and spokenReplies" });
    }
  });
export type VoiceCapabilities = z.infer<typeof VoiceCapabilities>;

/** Recorder cap: 20 s / 2 MiB per clip, enforced again server-side pre-decode. */
export const VOICE_MAX_AUDIO_BYTES = 2 * 1024 * 1024;
export const VOICE_AUDIO_MIMES = ["audio/webm", "audio/mp4", "audio/ogg", "audio/wav"] as const;

/** What the widget sends to POST /v/voice/transcribe. Audio rides as base64; the server re-checks every bound. botId accepts the internal id or the public widget id (the widget only knows the latter); the server requires it to equal the verified session bot. */
export const TranscribeRequest = z
  .object({
    botId: z.string().min(1).max(200),
    sessionToken: z.string().min(1).max(500),
    /** Retry-safety: the widget generates one UUID per recording; network/app retries reuse it so a double-tap never double-spends budget. */
    idempotencyKey: z.string().uuid(),
    mime: z.enum(VOICE_AUDIO_MIMES),
    audioBase64: z
      .string()
      .min(1)
      .max(Math.ceil((VOICE_MAX_AUDIO_BYTES * 4) / 3)),
    language: z
      .string()
      .regex(/^[a-z]{2}(-[A-Z]{2})?$/, "BCP-47 like en or en-IN")
      .optional(),
    /**
     * Client-measured clip length in ms (widget stopwatch). Optional so older
     * widgets keep working; the server clamps it to the 20 s cap and falls
     * back to a byte-based estimate when absent. Reported, never trusted
     * beyond the cap — budgets still gate every call.
     */
    durationMs: z.number().int().min(0).max(21000).optional()
  })
  .strict();
export type TranscribeRequest = z.infer<typeof TranscribeRequest>;

/** What transcription returns: editable text plus an optional confidence signal. Empty text means Try-again/composer. */
export const TranscriptResult = z
  .object({
    text: z.string().max(2000),
    confidence: z.number().min(0).max(1).nullable(),
  })
  .strict();
export type TranscriptResult = z.infer<typeof TranscriptResult>;

/** Machine-readable voice failure codes (UI maps these to visitor-safe messages). */
export const VoiceErrorCode = z.enum([
  "bad_request",
  "unauthorized",
  "forbidden",
  "unsupported_format",
  "too_large",
  "key_misconfigured",
  "quota_exhausted",
  "transcribe_failed",
]);
export type VoiceErrorCode = z.infer<typeof VoiceErrorCode>;

/* ------------------------------------------------------------------ */
/* V1.6 voice flags. Two switches, two owners: the provider gates     */
/* eligibility (kill switch), the client opts in per bot. Effective   */
/* only when both are on. Language is a hint, never a lock.           */
/* ------------------------------------------------------------------ */

/** Per-bot voice settings row (store shape; V1.7 mirrors it to PG). */
export const VoiceBotSettings = z
  .object({
    allowed: z.boolean(),
    input: z.boolean(),
    language: z.string().regex(/^[a-z]{2}(-[A-Z]{2})?$/, "BCP-47 like en or en-IN").nullable(),
  })
  .strict();
export type VoiceBotSettings = z.infer<typeof VoiceBotSettings>;

/** Provider console: flip eligibility (allowed=false kills instantly). */
export const VoiceProviderUpdate = z.object({ allowed: z.boolean() }).strict();
export type VoiceProviderUpdate = z.infer<typeof VoiceProviderUpdate>;

/** Client portal (owner-only): opt in + optional language hint. */
export const VoiceClientUpdate = z
  .object({
    input: z.boolean(),
    language: z.string().regex(/^[a-z]{2}(-[A-Z]{2})?$/, "BCP-47 like en or en-IN").nullable().optional(),
  })
  .strict();
export type VoiceClientUpdate = z.infer<typeof VoiceClientUpdate>;

/** Voice serves a bot only when the provider allows it AND the client opted in. */
export function isVoiceEffective(s: VoiceBotSettings | null | undefined): boolean {
  return !!s && s.allowed && s.input;
}
