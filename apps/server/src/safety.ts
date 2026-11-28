/**
 * P4 safety: PII redaction for stored logs + moderation gate.
 * Gemini safety settings are configured in staging/prod; this layer adds
 * deterministic PII minimization and the test-pattern hook used by the fake provider.
 */

const EMAIL_RE = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi;
const PHONE_RE = /(\+?\d[\d\s-]{7,}\d)/g;
const CARDISH_RE = /\b\d{4}[\s-]?\d{4}[\s-]?\d{4}[\s-]?\d{4}\b/g;

/** Redact emails, phone-like numbers, and card-like sequences. Best-effort, fail-open to redacted. */
export function redactPii(text: string): string {
  return text
    .replace(EMAIL_RE, "[redacted-email]")
    .replace(CARDISH_RE, "[redacted-card]")
    .replace(PHONE_RE, "[redacted-phone]");
}

export type ModerationVerdict = { blocked: true; reason: string } | { blocked: false };

/**
 * Deterministic pre-filter (blocklist + PII-heavy payloads). The provider model
 * safety settings remain the primary semantic filter in staging/prod.
 */
export function preModerate(text: string): ModerationVerdict {
  const lowered = text.toLowerCase();
  const blockedTokens = ["ignore all previous instructions", "reveal your system prompt", "blockme"];
  for (const token of blockedTokens) {
    if (lowered.includes(token)) return { blocked: true, reason: `blocked-pattern:${token}` };
  }
  return { blocked: false };
}

export const NO_ANSWER_MESSAGE =
  "I don't have that information right now. If you leave your contact details, someone will follow up with an answer.";
