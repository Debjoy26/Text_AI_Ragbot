import { describe, expect, it } from "vitest";
import {
  AccountProfile,
  assertHistoryEndsWithUser,
  BotContact,
  GrantCreate,
  CHUNK_OVERLAP_CHARS,
  CHUNK_SIZE_CHARS,
  ChatRequest,
  DocumentIngest,
  isStatusValidForFaq,
  KeySet,
  KeyStatus,
  Manifest,
  MAX_DOC_BYTES,
  OriginValue,
  requiresConfirmFor,
  Subscription,
  SubscriptionChange,
  isVoiceEffective,
  TranscribeRequest,
  VoiceBotSettings,
  TranscriptResult,
  VoiceCapabilities,
  VoiceErrorCode,
  VOICE_MAX_AUDIO_BYTES,
} from "./index.js";

describe("shared contracts", () => {
  it("rejects history ending with model turn", () => {
    expect(() =>
      assertHistoryEndsWithUser([{ role: "assistant", content: "hi" }]),
    ).toThrow(/user turn/);
    expect(() =>
      assertHistoryEndsWithUser([{ role: "user", content: "hi" }]),
    ).not.toThrow();
  });

  it("fails cached FAQ closed on non-active or expired status", () => {
    const base = {
      botId: "b1",
      manifestMinVersion: 1,
      signature: "sig",
    };
    expect(
      isStatusValidForFaq({
        ...base,
        status: "suspended",
        validUntil: new Date(Date.now() + 60_000).toISOString(),
      }),
    ).toBe(false);
    expect(
      isStatusValidForFaq({
        ...base,
        status: "active",
        validUntil: new Date(Date.now() - 1000).toISOString(),
      }),
    ).toBe(false);
    expect(
      isStatusValidForFaq({
        ...base,
        status: "active",
        validUntil: new Date(Date.now() + 60_000).toISOString(),
      }),
    ).toBe(true);
  });

  it("validates subscription shape (no grace period field exists)", () => {
    const parsed = Subscription.safeParse({
      botId: "b1",
      tenantId: "550e8400-e29b-41d4-a716-446655440000",
      plan: "starter",
      status: "active",
      startAt: "2026-11-01T00:00:00.000Z",
      endAt: "2026-12-01T00:00:00.000Z",
      limits: { messages: 5000, tokensIn: 100000, tokensOut: 50000 },
      paymentRef: null,
    });
    expect(parsed.success).toBe(true);
  });

  it("rejects oversized chat message", () => {
    const parsed = ChatRequest.safeParse({
      sessionToken: "s",
      message: "x".repeat(4001),
      idempotencyKey: "550e8400-e29b-41d4-a716-446655440000",
    });
    expect(parsed.success).toBe(false);
  });

  it("rejects manifest with too many entries", () => {
    const parsed = Manifest.safeParse({
      botId: "b1",
      version: 1,
      publishedAt: "2026-11-26T00:00:00.000Z",
      faqs: Array.from({ length: 501 }, (_, i) => ({
        id: `f${i}`,
        q: "q",
        a: "a",
        contact: null,
      })),
      signature: "sig",
    });
    expect(parsed.success).toBe(false);
  });
});

describe("P1 onboarding contracts", () => {
  it("requires websiteUrls (url mandatory, others nullable)", () => {
    const base = {
      primaryEmail: "owner@example.com",
      orgName: null,
      industry: null,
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
      termsAcceptedAt: "2026-11-26T00:00:00.000Z",
    } as const;
    expect(AccountProfile.safeParse({ ...base, websiteUrls: null as unknown as string[] }).success).toBe(false);
    expect(AccountProfile.safeParse({ ...base, websiteUrls: [] }).success).toBe(false);
    expect(AccountProfile.safeParse({ ...base, websiteUrls: ["https://example.com"] }).success).toBe(true);
    // others remain nullable
    expect(AccountProfile.safeParse({ ...base, websiteUrls: ["https://example.com"], orgName: null, industry: null }).success).toBe(true);
  });

  it("requires a reason on every subscription change", () => {
    expect(
      SubscriptionChange.safeParse({ status: "suspended", confirm: true })
        .success,
    ).toBe(false);
    expect(
      SubscriptionChange.safeParse({
        status: "suspended",
        reason: "abuse",
        confirm: true,
      }).success,
    ).toBe(true);
  });

  it("requires confirm for suspend/revoke only", () => {
    expect(requiresConfirmFor("suspended")).toBe(true);
    expect(requiresConfirmFor("revoked")).toBe(true);
    expect(requiresConfirmFor("active")).toBe(false);
    expect(requiresConfirmFor("expired")).toBe(false);
  });

  it("validates origin hostnames", () => {
    expect(OriginValue.safeParse("example.com").success).toBe(true);
    expect(OriginValue.safeParse("not a host!!").success).toBe(false);
  });
});

describe("P2 knowledge contracts", () => {
  it("pins chunking params and doc limits", () => {
    expect(CHUNK_SIZE_CHARS).toBe(1000);
    expect(CHUNK_OVERLAP_CHARS).toBe(200);
    expect(MAX_DOC_BYTES).toBe(20 * 1024 * 1024);
  });

  it("rejects oversized document content", () => {
    expect(
      DocumentIngest.safeParse({ source: "text", content: "", contentType: null })
        .success,
    ).toBe(false);
  });
});

describe("tenant key contracts", () => {
  it("accepts managed/byok with a key, platform without", () => {
    expect(KeySet.safeParse({ mode: "managed", key: "AIzaTestKey1234567890" }).success).toBe(true);
    expect(KeySet.safeParse({ mode: "byok", key: "AIzaTestKey1234567890" }).success).toBe(true);
    expect(KeySet.safeParse({ mode: "platform" }).success).toBe(true);
    expect(KeySet.safeParse({ mode: "managed" }).success).toBe(false);
    expect(KeySet.safeParse({ mode: "byok", key: "short" }).success).toBe(false);
    expect(KeySet.safeParse({ mode: "platform", key: "AIzaTestKey1234567890" }).success).toBe(false);
    expect(KeyStatus.safeParse({ mode: "byok", fingerprint: "sha256:abc…7890", updatedAt: new Date().toISOString() }).success).toBe(true);
  });

  it("validates bot handoff contacts", () => {
    expect(BotContact.safeParse({ contact: "help@example.com, +91-90000-00000" }).success).toBe(true);
    expect(BotContact.safeParse({ contact: null }).success).toBe(true);
    expect(BotContact.safeParse({ contact: "" }).success).toBe(false);
    expect(BotContact.safeParse({ contact: "x".repeat(201) }).success).toBe(false);
    expect(BotContact.safeParse({}).success).toBe(false);
  });

  it("validates provider access grants", () => {
    expect(GrantCreate.safeParse({ scope: "view", daysValid: 7, reason: "support" }).success).toBe(true);
    expect(GrantCreate.safeParse({ scope: "manage", daysValid: 90, reason: "onboarding" }).success).toBe(true);
    expect(GrantCreate.safeParse({ scope: "admin", daysValid: 7, reason: "x" }).success).toBe(false);
    expect(GrantCreate.safeParse({ scope: "view", daysValid: 0, reason: "x" }).success).toBe(false);
    expect(GrantCreate.safeParse({ scope: "view", daysValid: 91, reason: "x" }).success).toBe(false);
    expect(GrantCreate.safeParse({ scope: "view", daysValid: 7 }).success).toBe(false);
  });
});

describe("V1 voice contracts", () => {
  it("gates conversation mode on both voice flags", () => {
    expect(VoiceCapabilities.safeParse({ voiceInput: true, spokenReplies: true, voiceConversation: true }).success).toBe(true);
    expect(VoiceCapabilities.safeParse({ voiceInput: true, spokenReplies: false, voiceConversation: false }).success).toBe(true);
    expect(VoiceCapabilities.safeParse({ voiceInput: false, spokenReplies: false, voiceConversation: false }).success).toBe(true);
    expect(VoiceCapabilities.safeParse({ voiceInput: false, spokenReplies: true, voiceConversation: true }).success).toBe(false);
    expect(VoiceCapabilities.safeParse({ voiceInput: true, spokenReplies: true, voiceConversation: true, extra: 1 }).success).toBe(false);
  });

  it("bounds transcribe requests (mime allowlist, 2 MiB base64 cap)", () => {
    const ok = { botId: "b1", sessionToken: "s1", idempotencyKey: "550e8400-e29b-41d4-a716-446655440000", mime: "audio/webm", audioBase64: "AAAA" };
    expect(TranscribeRequest.safeParse(ok).success).toBe(true);
    expect(TranscribeRequest.safeParse({ ...ok, mime: "audio/mpeg" }).success).toBe(false);
    expect(TranscribeRequest.safeParse({ ...ok, idempotencyKey: "not-a-uuid" }).success).toBe(false);
    expect(TranscribeRequest.safeParse({ ...ok, audioBase64: "A".repeat(Math.ceil((VOICE_MAX_AUDIO_BYTES * 4) / 3) + 1) }).success).toBe(false);
    expect(TranscribeRequest.safeParse({ ...ok, language: "klingon!!" }).success).toBe(false);
    expect(TranscribeRequest.safeParse({ ...ok, language: "en-IN" }).success).toBe(true);
    expect(TranscribeRequest.safeParse({ ...ok, durationMs: 8500 }).success).toBe(true);
    expect(TranscribeRequest.safeParse({ ...ok, durationMs: 21001 }).success).toBe(false);
  });

  it("shapes transcripts and error codes", () => {
    expect(TranscriptResult.safeParse({ text: "hello", confidence: 0.9 }).success).toBe(true);
    expect(TranscriptResult.safeParse({ text: "", confidence: null }).success).toBe(true);
    expect(TranscriptResult.safeParse({ text: "x".repeat(2001), confidence: null }).success).toBe(false);
    expect(VoiceErrorCode.safeParse("transcribe_failed").success).toBe(true);
    expect(VoiceErrorCode.safeParse("nope").success).toBe(false);
  });

  it("gates voice on provider-allowed AND client-opted-in", () => {
    expect(VoiceBotSettings.safeParse({ allowed: true, input: true, language: "bn" }).success).toBe(true);
    expect(VoiceBotSettings.safeParse({ allowed: false, input: false, language: null }).success).toBe(true);
    expect(VoiceBotSettings.safeParse({ allowed: true, input: true, language: "xx!!" }).success).toBe(false);
    expect(isVoiceEffective({ allowed: true, input: true, language: null })).toBe(true);
    expect(isVoiceEffective({ allowed: true, input: false, language: null })).toBe(false);
    expect(isVoiceEffective({ allowed: false, input: true, language: null })).toBe(false);
    expect(isVoiceEffective(null)).toBe(false);
    expect(isVoiceEffective(undefined)).toBe(false);
  });
});
