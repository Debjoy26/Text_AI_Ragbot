/**
 * Session-scoped conversation memory — spec §§2,4,7,8.
 * - Keeps last turns to resolve "that product", "its price", follow-ups without re-asking.
 * - Tracks attempted solutions / unresolved issues to avoid repeating failed steps.
 * - Tracks severity progression and contact-recommendation deduplication.
 * - Tenant + visitor isolated: keyed by sessionToken (HMAC, bot+origin bound). Cleared on expiry.
 * - Bounded (1000 sessions, 15min window like escalation), never exposes one visitor to another.
 */

export interface Turn {
  role: "user" | "assistant";
  content: string;
  at: number;
  citations?: string[];
}

export interface SessionState {
  history: Turn[]; // oldest -> newest, capped
  lastIntent: string | null; // last substantive user intent (non-smalltalk)
  lastHitsText: string | null;
  unresolved: string[]; // issues that got NO_ANSWER
  attempted: string[]; // bot replies already given (to avoid repetition)
  contactRecommendedAt: number | null;
  createdAt: number;
  updatedAt: number;
}

const MAX_SESSIONS = 1000;
const MAX_HISTORY = 12; // 6 turns each side, enough for context without prompt bloat
const WINDOW_MS = 15 * 60 * 1000;
const FOLLOW_UP_RE = /\b(that|this|it|its|their|them|previous|same|aforementioned|earlier|above)\b/i;
const SHORT_FOLLOW_UP_MAX = 80;

export class ConversationStore {
  private readonly sessions = new Map<string, SessionState>();

  private prune(now = Date.now()): void {
    for (const [k, v] of this.sessions) {
      if (now - v.updatedAt > WINDOW_MS) this.sessions.delete(k);
    }
  }

  get(token: string, now = Date.now()): SessionState | undefined {
    this.prune(now);
    return this.sessions.get(token);
  }

  private ensure(token: string, now = Date.now()): SessionState {
    this.prune(now);
    let s = this.sessions.get(token);
    if (!s) {
      if (this.sessions.size >= MAX_SESSIONS) {
        const oldest = this.sessions.keys().next().value as string | undefined;
        if (oldest) this.sessions.delete(oldest);
      }
      s = {
        history: [],
        lastIntent: null,
        lastHitsText: null,
        unresolved: [],
        attempted: [],
        contactRecommendedAt: null,
        createdAt: now,
        updatedAt: now,
      };
      this.sessions.set(token, s);
    }
    return s;
  }

  addUser(token: string, content: string, now = Date.now()): void {
    const s = this.ensure(token, now);
    s.history.push({ role: "user", content, at: now });
    if (s.history.length > MAX_HISTORY) s.history.shift();
    // Update lastIntent if not small-talk and substantive (>3 chars, >1 token)
    const trimmed = content.trim();
    if (trimmed.length > 8 && !isSmallTalkLocal(trimmed)) {
      s.lastIntent = trimmed.slice(0, 400);
    }
    s.updatedAt = now;
  }

  addAssistant(token: string, content: string, citations: string[] = [], now = Date.now()): void {
    const s = this.ensure(token, now);
    s.history.push({ role: "assistant", content, at: now, citations });
    if (s.history.length > MAX_HISTORY) s.history.shift();
    s.attempted.push(content.slice(0, 300));
    if (s.attempted.length > 10) s.attempted.shift();
    s.updatedAt = now;
  }

  markUnresolved(token: string, issue: string, now = Date.now()): void {
    const s = this.ensure(token, now);
    s.unresolved.push(issue.slice(0, 300));
    if (s.unresolved.length > 10) s.unresolved.shift();
    s.updatedAt = now;
  }

  markResolved(token: string, now = Date.now()): void {
    const s = this.ensure(token, now);
    s.unresolved = [];
    s.updatedAt = now;
  }

  markContactRecommended(token: string, now = Date.now()): void {
    const s = this.ensure(token, now);
    s.contactRecommendedAt = now;
    s.updatedAt = now;
  }

  wasContactRecentlyRecommended(token: string, now = Date.now(), windowMs = 10 * 60 * 1000): boolean {
    const s = this.sessions.get(token);
    if (!s?.contactRecommendedAt) return false;
    return now - s.contactRecommendedAt < windowMs;
  }

  /** Resolve "that product", "its price" etc. using lastIntent/history. */
  resolveFollowUp(query: string, token: string): string {
    const s = this.sessions.get(token);
    if (!s?.lastIntent) return query;
    const t = query.trim();
    if (t.length > SHORT_FOLLOW_UP_MAX && !FOLLOW_UP_RE.test(t)) return query;
    if (!FOLLOW_UP_RE.test(t)) {
      // Very short follow-up without pronoun but likely continuation: "and its price?" / "what about price?"
      if (t.length < 30 && /^(and |also |what about|how about|and its|and their)/i.test(t)) {
        return `${t} [context: ${s.lastIntent}]`;
      }
      return query;
    }
    // Contains pronoun/reference: expand with last intent for embedding
    return `${t} [context: ${s.lastIntent}]`;
  }

  getHistoryForPrompt(token: string, limit = 4): { role: "user" | "assistant"; content: string }[] {
    const s = this.sessions.get(token);
    if (!s) return [];
    return s.history.slice(-limit).map((h) => ({ role: h.role, content: h.content }));
  }

  size(): number {
    return this.sessions.size;
  }
}

function isSmallTalkLocal(text: string): boolean {
  const raw = text.trim().toLowerCase();
  const t = raw.replace(/[!?.,]+$/g, "").trim();
  if (/^(hi|hello|hey|hola|namaste|greetings|howdy|yo)$/i.test(t)) return true;
  if (/^(how are you|how r u|what's up|thanks|thank you|bye|goodbye|who are you)/i.test(t)) return true;
  return false;
}

export function extractContactsFromText(text: string): { emails: string[]; phones: string[]; urls: string[] } {
  const emails = [...text.matchAll(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi)].map((m) => m[0]);
  const phones = [...text.matchAll(/(\+?\d[\d\s-]{7,}\d)/g)].map((m) => m[0]);
  const urls = [...text.matchAll(/https?:\/\/[^\s"']+/gi)].map((m) => m[0]);
  return { emails: [...new Set(emails)], phones: [...new Set(phones)], urls: [...new Set(urls)] };
}

export function getContactFromKnowledge(
  store: { activeDocs(tenantId: string, botId: string): { chunks: { text: string }[] }[] },
  tenantId: string,
  botId: string,
): string | null {
  const docs = store.activeDocs(tenantId, botId);
  let emails: string[] = [];
  let phones: string[] = [];
  let urls: string[] = [];
  for (const d of docs) {
    for (const c of d.chunks) {
      const { emails: e, phones: p, urls: u } = extractContactsFromText(c.text);
      // Only consider contact-ish chunks (contain contact/support/help keywords nearby) to avoid random emails
      const hasContactHint = /\b(contact|support|help|email|phone|reach us|get in touch)\b/i.test(c.text);
      if (hasContactHint || c.text.toLowerCase().includes("contact")) {
        emails.push(...e);
        phones.push(...p);
        urls.push(...u.filter((x) => /contact|support|help/i.test(x)));
      } else if (e.length || p.length) {
        // Still collect if isolated contact line
        emails.push(...e.filter((x) => x.length < 80));
        phones.push(...p.filter((x) => x.length < 40));
      }
    }
  }
  emails = [...new Set(emails)].slice(0, 2);
  phones = [...new Set(phones)].slice(0, 2);
  urls = [...new Set(urls)].slice(0, 1);
  const parts: string[] = [];
  if (emails[0]) parts.push(emails[0]);
  if (phones[0]) parts.push(phones[0]);
  if (urls[0]) parts.push(urls[0]);
  if (parts.length === 0 && emails.length === 0 && phones.length === 0) return null;
  return parts.join(", ") || emails[0] || phones[0] || urls[0] || null;
}
