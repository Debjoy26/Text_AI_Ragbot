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

function cleanChunkForFake(text: string): string {
  return text
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 600);
}

/** Fake deterministic provider — default locally/CI so no paid call ever happens. */
export class FakeLlmProvider implements LlmProvider {
  async generate(input: GenerateInput): Promise<string> {
    const last = input.history[input.history.length - 1];
    if (!last || last.role !== "user") {
      throw new Error("history must end with a user turn");
    }
    // Greeting path — generic, tenant-agnostic, no knowledge needed
    if (isGreetingLike(last.content)) {
      return "Hi there! 👋 I'm your assistant for this site — I answer from the site's approved knowledge. Ask me anything about what's on this site and I'll share what I have. What would you like to know?";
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
