/**
 * Conversation-aware escalation: the bot studies the visitor's turns within a
 * session and hands off to the client's configured contact on severity.
 * Deterministic and free — no extra model call, no budget consumed by the
 * handoff itself:
 * - explicit request ("human", "call me", "urgent", ...) → hand off immediately.
 * - frustration language or repeated no-answers accumulate a per-session score;
 *   score >= ESCALATION_THRESHOLD (2) → hand off.
 * - a grounded answer resets the score (frustration resolved).
 */
export const ESCALATION_THRESHOLD = 2;

const EXPLICIT_RE =
  /\b(human|real person|real human|agent|representative|call me|call back|phone|contact (me|us|someone)|talk to (someone|a human|a person|an agent)|support (agent|human)|get me (help|someone)|urgent|emergency|complaint|escalate)\b/i;
const FRUSTRATION_RE =
  /\b(angry|frustrated|frustrating|useless|stupid|worst|terrible|awful|ridiculous|fed up|disappointed|refund now|waste of time|not helping|no help)\b/i;

export type EscalationSignal = "explicit" | "frustrated" | "none";

export function detectEscalationSignal(message: string): EscalationSignal {
  if (EXPLICIT_RE.test(message)) return "explicit";
  if (FRUSTRATION_RE.test(message)) return "frustrated";
  return "none";
}

/** Per-session severity counters. Bounded like every other in-memory cache. */
export class SessionEscalation {
  private readonly counts = new Map<string, { score: number; at: number }>();

  constructor(
    private readonly maxEntries = 1000,
    private readonly windowMs = 15 * 60 * 1000,
  ) {}

  /** Record a frustration/no-answer signal; returns the session score. */
  add(sessionToken: string, now = Date.now()): number {
    const cur = this.counts.get(sessionToken);
    const score = (cur && now - cur.at < this.windowMs ? cur.score : 0) + 1;
    if (this.counts.size >= this.maxEntries && !this.counts.has(sessionToken)) {
      const oldest = this.counts.keys().next();
      if (!oldest.done) this.counts.delete(oldest.value);
    }
    this.counts.set(sessionToken, { score, at: now });
    return score;
  }

  reset(sessionToken: string): void {
    this.counts.delete(sessionToken);
  }

  get size(): number {
    return this.counts.size;
  }
}

export function handoffMessage(contact: string | null): string {
  if (contact) {
    return `I can't resolve this — please contact ${contact}. I've saved your question for them to follow up.`;
  }
  return "I can't resolve this right now — please contact the site owner directly.";
}
