/**
 * Conversation-aware escalation — spec §§5,7:
 * Continuously assesses seriousness: confusion, frustration, repeated complaints,
 * urgent, financial, account/security, critical. Distinguishes emotional intensity
 * from actual problem severity. Deterministic, no extra model call.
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

// Spec §5 — soft signals (do not auto-handoff alone, but feed adaptive tone & severity)
const CONFUSION_RE =
  /\b(confused|confusing|don't understand|dont understand|unclear|not clear|what do you mean|explain again|lost|not following)\b/i;
const FINANCIAL_RE =
  /\b(payment|refund|charge|charged|invoice|billing|price|cost|transaction|money|paid|purchase|subscription|checkout|order)\b/i;
const SECURITY_RE =
  /\b(hacked|breach|security|password|login.*fail|account.*compromis|unauthorized|stolen|fraud|suspend.*account|2fa|otp)\b/i;
const CRITICAL_RE =
  /\b(critical|life|danger|safety|threat|harassment|abuse|legal|police|suicide|self.?harm)\b/i;
const REPEATED_RE = /\b(again|still not|tried.*already|already tried|repeated|second time|third time)\b/i;

export type EscalationSignal = "explicit" | "frustrated" | "none";

export type SentimentSignals = {
  explicit: boolean;
  frustrated: boolean;
  confused: boolean;
  financial: boolean;
  security: boolean;
  critical: boolean;
  repeated: boolean;
  urgent: boolean;
};

export function detectEscalationSignal(message: string): EscalationSignal {
  if (EXPLICIT_RE.test(message)) return "explicit";
  if (FRUSTRATION_RE.test(message)) return "frustrated";
  return "none";
}

export function detectSentiment(message: string): SentimentSignals {
  const urgent = /\burgent\b/i.test(message) || EXPLICIT_RE.test(message);
  return {
    explicit: EXPLICIT_RE.test(message),
    frustrated: FRUSTRATION_RE.test(message),
    confused: CONFUSION_RE.test(message),
    financial: FINANCIAL_RE.test(message),
    security: SECURITY_RE.test(message),
    critical: CRITICAL_RE.test(message),
    repeated: REPEATED_RE.test(message),
    urgent,
  };
}

export type Situation =
  | "casual"
  | "general"
  | "confused"
  | "technical"
  | "frustrated"
  | "repeated"
  | "complaint"
  | "critical"
  | "financial"
  | "security";

export function classifySituation(message: string, sentiment: SentimentSignals, hasRepeatedNoAnswer: boolean): Situation {
  if (sentiment.critical || sentiment.security) return "critical";
  if (sentiment.financial) return "financial";
  if (sentiment.explicit) return "complaint";
  if (sentiment.frustrated || hasRepeatedNoAnswer) return sentiment.confused ? "confused" : "frustrated";
  if (sentiment.confused) return "confused";
  if (sentiment.repeated || hasRepeatedNoAnswer) return "repeated";
  if (/\b(error|not working|failed|bug|issue|problem|broken|troubleshoot)\b/i.test(message)) return "technical";
  if (isSmallTalk(message)) return "casual";
  return "general";
}

function isSmallTalk(message: string): boolean {
  return /^(hi|hello|hey|how are you|thanks|bye|who are you)/i.test(message.trim().toLowerCase());
}

export function adaptiveTone(situation: Situation): string {
  switch (situation) {
    case "casual":
      return "Friendly and natural — warm, brief, conversational.";
    case "confused":
      return "Patient and explanatory — rephrase simply, use bullets/steps, avoid jargon.";
    case "technical":
      return "Structured troubleshooting — numbered steps, ask only essential missing info, don't repeat failed steps.";
    case "frustrated":
      return "Empathetic and solution-oriented — acknowledge frustration briefly, apologize once, focus on solution.";
    case "repeated":
      return "Recognize previous attempts — reference what was tried, avoid repeating failed steps, escalate if still unresolved.";
    case "complaint":
      return "Serious complaint — acknowledge, explain you will help, recommend human support with contact and what to provide.";
    case "critical":
      return "Critical/security — prioritize immediate assistance, provide urgent contact, be clear and calm, never delay.";
    case "financial":
      return "Financial/transaction — precise, reference policy/source, explain next steps and what to provide to support.";
    case "security":
      return "Account/security — careful, no credential requests, recommend official support channel immediately.";
    default:
      return "Informative — clear, accurate, concise, cite approved sources.";
  }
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

export function handoffMessage(
  contact: string | null,
  opts?: { situation?: Situation; knowledgeContact?: string | null },
): string {
  const effective = (contact?.trim() ? contact : opts?.knowledgeContact?.trim() ? opts?.knowledgeContact : null) as string | null;
  if (effective) {
    // Avoid repeating generic contact block if already provided (caller checks deduplication via ConversationStore)
    // Spec §6: explain why, provide channel, what to provide, never claim transfer
    if (opts?.situation === "financial") {
      return `This looks like a financial/transaction matter that needs human review — please contact ${effective} with your order/transaction details and what you tried. I've saved your question for follow-up. I haven't contacted anyone on your behalf.`;
    }
    if (opts?.situation === "critical" || opts?.situation === "security") {
      return `This seems sensitive and needs immediate human assistance — please contact ${effective} directly with relevant details (account/order info if applicable). I've saved your question for follow-up. I haven't transferred you.`;
    }
    if (opts?.situation === "confused" || opts?.situation === "repeated") {
      return `I see this is still unresolved — please contact ${effective} and share what you tried and what happened. I've saved your question for them to follow up. I haven't contacted anyone on your behalf.`;
    }
    return `I can't resolve this — please contact ${effective}. I've saved your question for them to follow up. When you reach out, share relevant details (what you were trying to do, any error/confirmation you saw). I haven't contacted anyone on your behalf.`;
  }
  return "I can't resolve this right now — please contact the site owner directly. If you reach out, share what you were trying to do and what happened.";
}
