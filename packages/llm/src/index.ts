/** Provider-neutral LLM interface — only package allowed to import the Gemini SDK (later). */

export interface GenerateInput {
  history: { role: "user" | "assistant" | "system"; content: string }[];
  model?: string;
}

export interface EmbedInput {
  texts: string[];
  dimensions?: number;
}

export interface LlmProvider {
  generate(input: GenerateInput): Promise<string>;
  embed(input: EmbedInput): Promise<number[][]>;
  moderate(text: string): Promise<{ blocked: boolean; reason?: string }>;
}

export const EMBEDDING_MODEL = "gemini-embedding-2";
export const EMBEDDING_DIMENSIONS = 768;
export const CHAT_MODEL = "gemini-3.5-flash-lite";

function isGreetingLike(text: string): boolean {
  const t = text.trim().toLowerCase();
  return /^(hi|hello|hey|hola|namaste|greetings|howdy|yo|good\s*(morning|afternoon|evening)|hi\s+there|hello\s+there|hey\s+there)[\s!.,?]*$/i.test(t);
}

function isSmallTalkLike(text: string): boolean {
  const raw = text.trim().toLowerCase();
  const t = raw.replace(/[!?.,]+$/g, "").trim();
  if (isGreetingLike(text)) return true;
  if (/^(how are you|how r u|how are you doing|how are u doing|how's it going|hows it going|how is it going|what's up|whats up|wassup|how are ya|how are ya doing)$/i.test(t)) return true;
  if (/^(thanks|thank you|thanks so much|thx|thank you so much|thanks a lot)$/i.test(t)) return true;
  if (/^(bye|goodbye|see you|see ya|cya|take care|good night)$/i.test(t)) return true;
  if (/^(who are you|what are you|what is your name|who is this)$/i.test(t)) return true;
  if (/^(hi|hello|hey)\s*[,.!]?\s*(how are you|how r u|what's up).*/i.test(raw)) return true;
  return false;
}

function smallTalkReplyFake(text: string): string {
  const t = text.trim().toLowerCase();
  if (/how are you|how r u|how's it going|what's up|wassup/i.test(t)) {
    return "I'm doing well, thanks for asking! 😊 I'm here to help with questions about this site — ask me anything from the approved content and I'll share what I have. What would you like to know?";
  }
  if (/thanks|thank you|thx/i.test(t)) {
    return "You're welcome! Happy to help — let me know if there's anything else you'd like to know about this site.";
  }
  if (/bye|goodbye|see you|cya/i.test(t)) {
    return "Goodbye! 👋 Feel free to come back anytime you have a question about this site.";
  }
  if (/who are you|what are you|what is your name/i.test(t)) {
    return "I'm your assistant for this site — I answer from the site's approved knowledge. Ask me anything about what's on this site and I'll help!";
  }
  return "Hi there! 👋 I'm your assistant for this site — I answer from the site's approved knowledge. Ask me anything about what's on this site and I'll share what I have. What would you like to know?";
}

function humanizeGeneric(text: string): string {
  // Domain-agnostic: never assume portfolio/e-commerce/etc. keys.
  // Strip HTML, then if JSON-like key:"value" noise exists, keep only natural-language values.
  const cleaned = text.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
  const kvCount = (cleaned.match(/["']\s*:\s*["']/g) || []).length;
  if (kvCount > 1) {
    const values = [...cleaned.matchAll(/:\s*["']([^"']{12,500})["']/g)]
      .map((m) => m[1].replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim())
      .filter((v) => v.length > 12 && /\s/.test(v) && !/^https?:\/\//.test(v) || v.length > 30);
    // Filter out non-content placeholders (empty, live, source, screenshot, etc.)
    const filtered = values.filter((v) => {
      const low = v.toLowerCase();
      if (["", "null", "undefined"].includes(low)) return false;
      if (/^(live|source|screenshot|slug|title|cap|desc|what|role|impact)$/i.test(low)) return false;
      if (v.length < 15) return false;
      return true;
    });
    if (filtered.length >= 1) {
      const uniq = [...new Set(filtered)].slice(0, 4);
      // Join as readable paragraphs, not raw JSON
      return uniq.join("\n\n").slice(0, 800);
    }
    // Fallback: strip JSON punctuation generically
    return cleaned.replace(/[{}\[\]"]/g, " ").replace(/[,;:]+\s*/g, " ").replace(/\s+/g, " ").trim().slice(0, 700);
  }
  // Also handle JS/CSS leakage generically — already filtered via isCodeLike server-side, but keep fallback
  if (/[{;}]/.test(cleaned) && kvCount === 0 && cleaned.length > 300 && (cleaned.includes("=>") || cleaned.includes("function"))) {
    return cleaned.replace(/[{}\[\];]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 600);
  }
  return cleaned.slice(0, 700);
}

function cleanChunkForFake(text: string): string {
  return humanizeGeneric(text);
}

/** Fake deterministic provider — default locally/CI so no paid call ever happens. */
export class FakeLlmProvider implements LlmProvider {
  async generate(input: GenerateInput): Promise<string> {
    const last = input.history[input.history.length - 1];
    if (!last || last.role !== "user") {
      throw new Error("history must end with a user turn");
    }
    // Small-talk path — generic, tenant-agnostic, no retrieval
    if (isSmallTalkLike(last.content)) {
      return smallTalkReplyFake(last.content);
    }
    const system = input.history.find((h) => h.role === "system")?.content ?? "";
    const knowledgeMatch = system.match(/Approved knowledge:\s*([\s\S]*)/i);
    if (knowledgeMatch) {
      const rawKnowledge = knowledgeMatch[1].trim();
      if (rawKnowledge && rawKnowledge !== "(none)") {
        // Extract bullet lines and clean HTML/JSON noise
        const snippets = rawKnowledge
          .split(/\n- /)
          .map((s) => cleanChunkForFake(s))
          .filter(Boolean);
        // Structured rendering — headings + bullets, not raw JSON dump
        // Keep knowledge verbatim but cleaned and sectioned for readability
        if (snippets.length === 1) {
          return `Based on approved knowledge:\n\n${snippets[0]}\n\nWant more detail on this? Just ask!`;
        }
        // Multi-hit: synthesize a concise structured summary
        const bullets = snippets.map((s) => `- ${s}`).join("\n");
        return `Here's what I found based on approved knowledge:\n\n${bullets}\n\nLet me know which part you'd like to dive deeper into!`;
      }
    }
    return `FAKE-REPLY::${last.content.slice(0, 120)}`;
  }

  async embed(input: EmbedInput): Promise<number[][]> {
    const dims = input.dimensions ?? EMBEDDING_DIMENSIONS;
    return input.texts.map((t) => {
      // Token-bucket sketch: shared tokens score higher, mimicking real
      // semantic overlap well enough for local eval/gating (not for quality claims).
      const vec = new Array<number>(dims).fill(0);
      for (const token of t.toLowerCase().split(/[^a-z0-9]+/)) {
        if (token.length < 3) continue;
        let h = 0;
        for (const c of token) h = (h * 31 + c.charCodeAt(0)) % dims;
        vec[h] += 1;
      }
      const norm = Math.sqrt(vec.reduce((s, v) => s + v * v, 0)) || 1;
      return vec.map((v) => v / norm);
    });
  }

  async moderate(text: string): Promise<{ blocked: boolean; reason?: string }> {
    if (text.toLowerCase().includes("blockme")) {
      return { blocked: true, reason: "test-pattern" };
    }
    return { blocked: false };
  }
}
