/** Provider-neutral LLM interface — only package allowed to import the Gemini SDK (later). */

export interface GenerateInput {
  history: { role: "user" | "assistant" | "system"; content: string }[];
  model?: string;
  maxOutputTokens?: number;
  responseMimeType?: "application/json";
  signal?: AbortSignal;
}

export interface EmbedInput {
  texts: string[];
  dimensions?: number;
  /**
   * Retrieval task hint for real embedding models (ignored by the fake).
   * Use RETRIEVAL_QUERY for visitor questions, RETRIEVAL_DOCUMENT at ingest.
   */
  taskType?: "RETRIEVAL_QUERY" | "RETRIEVAL_DOCUMENT";
}

export interface LlmProvider {
  generate(input: GenerateInput): Promise<string>;
  embed(input: EmbedInput): Promise<number[][]>;
  moderate(text: string): Promise<{ blocked: boolean; reason?: string }>;
}

export const EMBEDDING_MODEL = "gemini-embedding-2";
export const EMBEDDING_DIMENSIONS = 768;
export const CHAT_MODEL = "gemini-3.5-flash-lite";

/** Provider-neutral OCR interface — only package allowed to import the Gemini SDK (later). */
export interface OcrProvider {
  extractText(pdfBytes: Uint8Array): Promise<string>;
}

/** Local default: no OCR engine bundled, so scanned PDFs are reported, never silently mangled. */
export class FakeOcrProvider implements OcrProvider {
  async extractText(): Promise<string> {
    return "";
  }
}

const OCR_PROMPT =
  "Extract all readable text from this PDF document. Return plain text only, preserving reading order. If a page has no readable text, skip it.";

interface GeminiContentResponse {
  candidates?: { content?: { parts?: { text?: string }[] } }[];
  error?: { message?: string };
}

/**
 * Google's error body (no secrets in it — key travels in the query string,
 * never in the response). Capped so logs stay readable.
 */
async function safeErrorDetail(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as { error?: { message?: string; status?: string } };
    const detail = body?.error?.message ?? body?.error?.status ?? "";
    return String(detail).slice(0, 300);
  } catch {
    return "";
  }
}

/**
 * Gemini REST OCR (no extra deps — plain fetch). Used only for scanned/image PDFs
 * when a key is configured; text PDFs never reach it. Paid calls happen only here
 * and only on explicit client ingest of a scanned document.
 */
export class GeminiOcrProvider implements OcrProvider {
  constructor(
    private readonly apiKey: string,
    // 2.5 models 404 for new keys/projects (Google limits them to past users,
    // checked 30 Nov 2026) — OCR follows the pinned chat model instead.
    private readonly model = CHAT_MODEL,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async extractText(pdfBytes: Uint8Array): Promise<string> {
    const res = await this.fetchImpl(
      `https://generativelanguage.googleapis.com/v1beta/models/${this.model}:generateContent?key=${encodeURIComponent(this.apiKey)}`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          contents: [
            {
              parts: [
                { text: OCR_PROMPT },
                { inlineData: { mimeType: "application/pdf", data: Buffer.from(pdfBytes).toString("base64") } },
              ],
            },
          ],
        }),
      },
    );
    if (!res.ok) throw new Error(`ocr failed: ${res.status} ${await safeErrorDetail(res)}`);
    const body = (await res.json()) as GeminiContentResponse;
    if (body.error) throw new Error(`ocr failed: ${body.error.message}`);
    const text = (body.candidates ?? [])
      .flatMap((c) => c.content?.parts ?? [])
      .map((p) => p.text ?? "")
      .join("\n")
      .trim();
    return text;
  }
}

/** Normalize for typo-tolerant matching: lowercase, drop apostrophes/punct, collapse spaces. */
function normTalk(text: string): string {
  return text.toLowerCase().replace(/[''`]/g, "").replace(/[^a-z\s]/g, " ").replace(/\s+/g, " ").trim();
}

function editDist(a: string, b: string): number {
  if (a === b) return 0;
  const m = a.length, n = b.length;
  if (!m) return n;
  if (!n) return m;
  const prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    let cur0 = i;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      const cur = Math.min(prev[j] + 1, cur0 + 1, prev[j - 1] + cost);
      prev[j - 1] = cur0;
      cur0 = cur;
    }
    prev[n] = cur0;
  }
  return prev[n];
}

/**
 * Typo-tolerant word match. Short words (either side under 4 chars) must match
 * exactly — otherwise everyday words false-positive ("the" is one edit from
 * "thx", so every "…can you tell me about the…" question read as thanks).
 */
function fuzzyWord(token: string, word: string): boolean {
  if (token === word) return true;
  if (token.length < 4 || word.length < 4) return false;
  return editDist(token, word) <= 2;
}

function anyFuzzy(tokens: string[], words: string[]): boolean {
  return tokens.some((t) => words.some((w) => fuzzyWord(t, w)));
}

/** Deterministic variant picker — same input always gets same style, different inputs vary. */
function pick<T>(text: string, variants: T[]): T {
  let h = 0;
  for (const c of normTalk(text)) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return variants[h % variants.length];
}

/** Collapse elongated letters ("heiii"→"hei", "helloooo"→"helo") so stretched greetings still match. */
function squeezeLetters(t: string): string {
  return t.replace(/(.)\1{2,}/g, "$1");
}

const GREETING_WORDS = ["hi", "hey", "hello", "hola", "yo", "howdy", "namaste", "heyy", "hii"];

function isGreetingLike(text: string): boolean {
  const t = normTalk(text);
  if (/^(hi|hello|hey|hola|namaste|greetings|howdy|yo|good\s*(morning|afternoon|evening)|hi\s+there|hello\s+there|hey\s+there)[\s!.,?]*$/i.test(text.trim().toLowerCase())) return true;
  const tokens = t.split(" ").filter(Boolean);
  if (tokens.length === 1 && anyFuzzy(tokens, GREETING_WORDS)) return true;
  if (/^good\s+(morning|afternoon|evening|day)$/.test(t)) return true;
  // Stretched typing: "heiii", "helloooo", "hiii" — squeeze then re-check greetings only.
  // Squeezed tokens are short by construction, so allow one edit here even for
  // short words ("hei"→"hey"); the strict rule above stays everywhere else.
  const squeezed = squeezeLetters(t);
  if (squeezed !== t) {
    const stokens = squeezed.split(" ").filter(Boolean);
    if (
      stokens.length === 1 &&
      stokens.some((st) => GREETING_WORDS.some((w) => st === w || (st.length >= 3 && editDist(st, w) <= 1)))
    ) {
      return true;
    }
  }
  return false;
}

function isThanksLike(t: string, tokens: string[]): boolean {
  if (/^(thanks|thank you|thanks so much|thx|thank you so much|thanks a lot|thankyou|thanku|thnks)$/i.test(t)) return true;
  // typo-tolerant: "thnak you", "tnank you", bare "thnak"/"thx" variants
  if (tokens.includes("you") && anyFuzzy(tokens, ["thank", "thanks", "thanku", "thx"])) return true;
  if (tokens.length === 1 && anyFuzzy(tokens, ["thank", "thanks", "thankyou", "thx", "thanku", "tnx"])) return true;
  return false;
}

/**
 * Reactions, not questions: "nice", "good", "ok", "got it", "cool", "awesome".
 * These should get a warm one-liner, never a knowledge dump.
 */
function isAckLike(t: string, tokens: string[]): boolean {
  if (/^(ok|okay|okk|k|nice|good|great|cool|awesome|perfect|superb|lovely|fine|done|noted|understood|got it|i see)$/.test(t)) return true;
  // "got" alone is too close to "bot" (one edit) — require the full "got it" phrase.
  if (/got it|gotit/.test(t)) return true;
  if (tokens.length <= 2 && anyFuzzy(tokens, ["nice", "good", "great", "cool", "awesome", "perfect", "okay", "noted"])) return true;
  return false;
}

function isByeLike(t: string, tokens: string[]): boolean {
  if (/^(bye|goodbye|see you|see ya|cya|take care|good night|goodbye)$/i.test(t)) return true;
  if (tokens.length <= 2 && anyFuzzy(tokens, ["bye", "goodbye", "cya", "see"])) return true;
  return false;
}

function isHowAreYouLike(t: string): boolean {
  const squash = t.replace(/\s+/g, "");
  if (/(howareyou|howru|howsitgoing|whatsup|wassup|whatsup|howareya)/.test(squash)) return true;
  if (/^(how are you|how r u|how are you doing|how are u doing|hows it going|how is it going|whats up|whats up|wassup|how are ya|how are ya doing)$/.test(t)) return true;
  return false;
}

function isWhoAreYouLike(t: string): boolean {
  return /^(who are you|what are you|what is your name|who is this|who r you|what r you)$/.test(t);
}

/** Drop conversational fillers so "ok got it" / "ok thanks" match their intent. */
function stripFillers(tokens: string[]): string[] {
  const fillers = new Set(["ok", "okay", "okk", "k", "oh", "yeah", "yes", "well", "so", "hmm"]);
  let i = 0;
  while (i < tokens.length && fillers.has(tokens[i])) i++;
  return tokens.slice(i);
}

function isSmallTalkLike(text: string): boolean {
  const raw = text.trim().toLowerCase();
  const t = normTalk(raw.replace(/[!?.,]+$/g, ""));
  const tokens = t.split(" ").filter(Boolean);
  const core = stripFillers(tokens);
  const ct = core.join(" ");
  if (isGreetingLike(text)) return true;
  if (isHowAreYouLike(t)) return true;
  if (isThanksLike(ct || t, core.length ? core : tokens)) return true;
  if (isByeLike(ct || t, core.length ? core : tokens)) return true;
  if (isWhoAreYouLike(t)) return true;
  if (isAckLike(ct || t, core.length ? core : tokens)) return true;
  if (/^(hi|hello|hey)\s*[,.!]?\s*(how are you|how r u|whats up|whatsup|wassup).*/i.test(normTalk(raw))) return true;
  return false;
}

function smallTalkReplyFake(text: string): string {
  const t = normTalk(text);
  const tokens = t.split(" ").filter(Boolean);
  const core = stripFillers(tokens);
  const ct = core.join(" ") || t;
  const ctokens = core.length ? core : tokens;
  if (isHowAreYouLike(t)) {
    return pick(text, [
      "I'm doing well, thanks for asking! 😊 How can I help you with this site today?",
      "Doing well, thanks! 😊 What can I do for you on this site?",
      "Great to hear from you — I'm doing well! What would you like to know about this site?",
      "I'm doing well, thank you! 😊 Anything about this site I can help with?",
    ]);
  }
  if (isThanksLike(ct, ctokens)) {
    return pick(text, [
      "You're welcome! Happy to help — let me know if there's anything else you'd like to know about this site.",
      "Anytime! 😊 Anything else I can help with here?",
      "You're very welcome! 😊 Happy to help anytime — what else can I do for you here?",
    ]);
  }
  if (isByeLike(ct, ctokens)) {
    return pick(text, [
      "Goodbye! 👋 Feel free to come back anytime you have a question about this site.",
      "See you soon! 👋 I'm here whenever you need anything on this site.",
      "Goodbye for now! 👋 Come back anytime — happy to help.",
    ]);
  }
  if (isWhoAreYouLike(t)) {
    return pick(text, [
      "Hi! I'm the assistant for this site — happy to help with anything about what's on here!",
      "Hello! I'm the assistant for this site — ask me anything about what's on here! 😊",
    ]);
  }
  if (isAckLike(ct, ctokens)) {
    return pick(text, [
      "Glad that helped! 😊 Anything else you'd like to know about this site?",
      "Great! Let me know if you'd like to explore anything else here.",
      "Awesome — happy to help! What else can I do for you on this site?",
      "Great to hear! 😊 Anything else I can help with on this site?",
    ]);
  }
  return pick(text, [
    "Hi there! 👋 How can I help you with this site today?",
    "Hey! 👋 What can I help you find on this site?",
    "Hello! 😊 Ask me anything about this site — happy to help.",
    "Hi! 👋 Great to see you here — what are you looking for today?",
    "Hey there! 😊 Questions about this site? I've got you — what's on your mind?",
  ]);
}

/**
 * Strip site-UI noise that crawls pick up but visitors should never see:
 * result counts ("00 entries") + attached empty-filter complaints,
 * copy/colophon crumbs, numbered nav fragments ("01 Projects").
 * Substring removal (not segment dropping) so surrounding real content survives.
 * Domain-agnostic — pure UI patterns.
 */
function stripUiNoise(text: string): string {
  let t = ` ${text} `;
  // Result counts with their empty-filter complaints, e.g. "00 entries clear ✕ ... try clearing it"
  t = t.replace(/\b\d+\s+entries\b[^.!?|·\n]*?(try clearing it|clear\s*✕)[^.!?|·\n]*/gi, " ");
  t = t.replace(/\b\d+\s+entries\b/gi, " ");
  // Copy / colophon crumbs
  t = t.replace(/\bcolophon\b[^.!?|·\n]*/gi, " ");
  t = t.replace(/\bcopied\.?(?=\s|$)/gi, " ");
  // Numbered nav fragments ("01 Projects" -> "Projects")
  t = t.replace(/\b0\d\s+(?=[A-Z][a-z]+)/g, "");
  t = t.replace(/\s+/g, " ").trim();
  if (!t) return "";
  if (t.length < 12 && !/\b(contact|email|phone|price|\$|open|hour)\b/i.test(t)) return "";
  return t;
}

function isOverviewQuestion(text: string): boolean {
  if (/what is this website|tell me about.*website|overview|what does.*(site|website|organization|company).*do|what.*this.*about/i.test(text)) return true;
  // Typo-tolerant: "tell me about this websit" still counts as an overview ask.
  const t = normTalk(text);
  const tokens = t.split(" ").filter(Boolean);
  const hasSite = tokens.some((tok) => fuzzyWord(tok, "website") || fuzzyWord(tok, "site") || tok === "webpage");
  const squash = t.replace(/\s+/g, "");
  const hasAbout = /about|overview/.test(squash) || tokens.some((tok) => fuzzyWord(tok, "about") || fuzzyWord(tok, "overview"));
  return hasSite && hasAbout;
}

/** Generic English + site-boilerplate stopwords for topic extraction. */
const TOPIC_STOPWORDS = new Set(
  ("a,an,the,and,or,but,for,nor,so,yet,at,by,from,of,on,to,in,into,with,about,as,is,are,was,were,be,been,being,have,has,had,do,does,did,will,would,can,could,should,may,might,must,shall,it,its,this,that,these,those,you,your,we,our,they,their,them,he,she,his,her,him,our,us,what,which,who,whom,how,when,where,why,not,no,yes,all,any,each,more,most,other,some,such,only,own,same,than,too,very,just,also,well,even,still,already,here,there,now,today,every,per,via,etc,eg,ie,website,site,sites,webpage,page,pages,home,homepage,menu,click,read,learn,view,show,find,explore,welcome,hello,hi,overview,introduction,intro,summary,colophon," +
    "lorem,ipsum,dolor,sit,amet,example,examples,test,demo,placeholder,sample,null,undefined,true,false,com,org,net,www,http,https,html")
    .split(","),
);

/**
 * Universal site-section vocabulary — common concepts across e-commerce, education,
 * healthcare, SaaS, corporate, news, and portfolio sites. A term only becomes a
 * topic when it actually occurs in the site's own knowledge (frequency-weighted),
 * so nothing is ever suggested for a site that doesn't have it.
 */
const SECTION_VOCAB = new Set(
  ("project,portfolio,work,experience,career,skill,stack,tech,technology,service,product,pricing,price,cost,fee,about,contact,team,blog,news,article,event,course,admission,education,university,college,school,degree,eligibility,enroll,enrollment,tuition,syllabus,faculty,health,care,doctor,patient,appointment,clinic,hospital,shop,store,item,order,delivery,return,refund,policy,warranty,feature,integration,setup,guide,tutorial,docs,documentation,support,help,community,forum,sale,menu,hours,location,address,mission,review,testimonial,research,publication,job,hiring,mission,partner,client,testimonial,award,press,update,announcement,tour,gallery,exhibit,collection,program,initiative,report,insight,solution,platform,software,app,download,company,business,organization,history,story,founder,bio,background")
    .split(","),
);

/**
 * Data-driven topic extraction — no per-industry code. Distinctive terms come
 * purely from the site's own text (frequency + section-vocabulary boost).
 */
export function extractKeyTopics(text: string, max = 5): string[] {
  const counts = new Map<string, { count: number; first: number }>();
  const tokens = text.toLowerCase().split(/[^a-z0-9]+/);
  tokens.forEach((t, i) => {
    if (t.length < 4 || /^\d+$/.test(t) || TOPIC_STOPWORDS.has(t)) return;
    const cur = counts.get(t);
    if (cur) cur.count += 1;
    else counts.set(t, { count: 1, first: i });
  });
  const ranked = [...counts.entries()]
    .map(([term, v]) => ({ term, score: v.count + (SECTION_VOCAB.has(term) ? 2 : 0), first: v.first }))
    .sort((a, b) => b.score - a.score || a.first - b.first);
  // Prefer distinctive terms (repeated or section-like); fall back to the
  // site's own leading words for short texts so every site still gets topics.
  const strong = ranked.filter((s) => s.score >= 2);
  return (strong.length ? strong : ranked)
    .slice(0, max)
    .map((s) => s.term.charAt(0).toUpperCase() + s.term.slice(1));
}

/** Question scaffolding words — stripped when guessing which topic a visitor asks about. */
const QUESTION_SCAFFOLD = new Set([
  "tell", "more", "about", "explain", "know", "should", "could", "would", "please", "kindly",
  "give", "detail", "details", "brief", "overview", "info", "information", "describe", "share",
  "list", "anything", "something", "there", "does", "like",
]);

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Guess the topic of a question: last meaningful word ("Tell me more about
 * Stack?" → "Stack"). Returns null when nothing substantive remains.
 * Generic — no per-vertical word lists.
 */
export function extractQuestionTopic(text: string): string | null {
  const tokens = normTalk(text).split(" ").filter(Boolean);
  const rest = tokens.filter((tok) => tok.length >= 3 && !TOPIC_STOPWORDS.has(tok) && !QUESTION_SCAFFOLD.has(tok));
  if (!rest.length) return null;
  const w = rest[rest.length - 1];
  return w.charAt(0).toUpperCase() + w.slice(1);
}

/** True when a lone snippet is an overview-style blob rather than a specific answer. */
export function isShallowSnippet(snippet: string, topic: string, knowledgeText: string): boolean {
  const siteTopics = extractKeyTopics(knowledgeText, 5).map((t) => t.toLowerCase());
  if (siteTopics.length < 3) return false;
  const slow = snippet.toLowerCase();
  const distinct = siteTopics.filter((t) => slow.includes(t));
  if (distinct.length < 3) return false;
  const mentions = (slow.match(new RegExp(`\\b${escapeRegExp(topic.toLowerCase())}\\b`, "g")) || []).length;
  // Long, topic-rich, but barely about the asked topic → it's the nav strip, not an answer.
  // (Short specific answers like a 50-char policy stay direct.)
  return snippet.length > 100 && mentions <= 1;
}

/**
 * Honest middle ground between a real answer and a flat no-answer: name what
 * the site does cover (data-driven topics) and offer follow-up. Never invents
 * details about the asked topic.
 */
export function buildShallowReply(topic: string, knowledgeText: string, pickKey: string): string {
  const topics = extractKeyTopics(knowledgeText, 5);
  let out = `I don't have detailed information about ${topic} yet — most of what I know about this site is the big picture.`;
  if (topics.length) {
    out += `\n\nOn this site you can explore:\n${topics.map((t) => `- **${t}**`).join("\n")}`;
  }
  out += `\n\n${pick(pickKey, [
    "Want to dive into one of those instead?",
    "Just say the word if you'd like more on any of these.",
    `Or leave your contact details and someone can follow up with more on ${topic}.`,
  ])}`;
  return out;
}

/**
 * Keep answers short and readable: first 1-2 sentences only, capped.
 * Generic — works for any site type, no per-vertical hardcoding.
 */
function firstSentences(text: string, maxSentences = 2, maxChars = 280): string {
  const parts = text.replace(/\s+/g, " ").trim().match(/[^.!?]+[.!?]+["']?|\S.+$/g) ?? [text];
  let out = parts.slice(0, maxSentences).join(" ").trim();
  if (out.length > maxChars) out = `${out.slice(0, maxChars).replace(/\s+\S*$/, "")}…`;
  return out;
}

/** Structured overview: who/what the site is + data-driven topics. Generic — topics come from the knowledge itself. */
function buildOverviewReply(cleaned: string): string {
  let first = cleaned.split(/(?<=[.!?])\s+/).find((s) => s.trim().length > 20) ?? cleaned.slice(0, 160);
  first = firstSentences(first.trim(), 2, 240);
  const topics = extractKeyTopics(cleaned, 5);
  let out = `${first.trim()}`;
  if (topics.length) {
    // Bold topics render nicely in the widget; topics themselves are data-driven, never hardcoded.
    out += `\n\nOn this site you can explore:\n${topics.map((t) => `- **${t}**`).join("\n")}`;
  }
  // Only add trailing detail when the knowledge is long enough to hold more
  // than the intro — otherwise the same blob gets pasted twice.
  const rest = cleaned.slice(first.length).trim();
  const detail = rest.length > 40 && cleaned.length > 600 ? firstSentences(rest, 2, 300) : "";
  if (detail) out += `\n\n${detail}`;
  // NOTE: tests assert the "On this site you can explore:" header above stays fixed.
  out += `\n\n${pick(cleaned, [
    "Want me to go deeper on any of these?",
    "Which one should we explore first?",
    "Just say the word if you'd like more on any of these!",
  ])}`;
  return out;
}

/** Internal provenance prefix ("Website overview (auto-generated from N knowledge sources):") — never shown to visitors. */
const AUTO_OVERVIEW_RE = /website overview\s*\(auto-generated from \d+ knowledge sources?\)\s*:?\s*/gi;

function humanizeGeneric(text: string): string {
  // Domain-agnostic: never assume portfolio/e-commerce/etc. keys.
  // Strip HTML, then if JSON-like key:"value" noise exists, keep only natural-language values.
  // Key:"value" extraction runs on tag-stripped text first; UI-noise stripping runs last so it never breaks JSON parsing.
  const deprovenanced = text.replace(AUTO_OVERVIEW_RE, "");
  const noTags = deprovenanced.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
  const kvCount = (noTags.match(/:\s*["']/g) || []).length;
  if (kvCount > 1) {
    const values = [...noTags.matchAll(/:\s*["']([^"']{12,500})["']/g)]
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
      return stripUiNoise(uniq.join("\n\n")).slice(0, 800);
    }
    // Fallback: strip JSON punctuation generically
    return stripUiNoise(noTags.replace(/[{}\[\]"]/g, " ").replace(/[,;:]+\s*/g, " ").replace(/\s+/g, " ").trim()).slice(0, 700);
  }
  // Also handle JS/CSS leakage generically — already filtered via isCodeLike server-side, but keep fallback
  if (/[{;}]/.test(noTags) && kvCount === 0 && noTags.length > 300 && (noTags.includes("=>") || noTags.includes("function"))) {
    return stripUiNoise(noTags.replace(/[{}\[\];]+/g, " ").replace(/\s+/g, " ").trim()).slice(0, 600);
  }
  return stripUiNoise(noTags).slice(0, 700);
}

function cleanChunkForFake(text: string): string {
  // The knowledge block itself is bullet-formatted ("- chunk"); strip the
  // marker so rendered answers don't come out as "- - text".
  return humanizeGeneric(text).replace(/^\s*[-•]\s+/, "").trim();
}

/**
 * Collapse repeated knowledge: drop empty, exact-duplicate, fully-contained,
 * and near-duplicate (≥85% word overlap) snippets — the same nav strip ingested
 * from several pages with tiny differences. Keeps the first version.
 * Generic — pure text comparison, no per-site assumptions.
 */
function wordOverlapRatio(a: string, b: string): number {
  const sa = new Set(a.split(/\s+/).filter(Boolean));
  const sb = new Set(b.split(/\s+/).filter(Boolean));
  if (!sa.size || !sb.size) return 0;
  let inter = 0;
  for (const w of sa) if (sb.has(w)) inter++;
  return inter / Math.min(sa.size, sb.size);
}

function dedupeSnippets(snippets: string[]): string[] {
  const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();
  const out: string[] = [];
  for (const s of snippets) {
    const n = norm(s);
    if (!n) continue;
    if (out.some((k) => {
      const kn = norm(k);
      return kn === n || kn.includes(n) || (n.length > 60 && n.includes(kn)) || wordOverlapRatio(kn, n) >= 0.85;
    })) continue;
    for (let i = out.length - 1; i >= 0; i--) {
      const kn = norm(out[i]);
      if (kn.length > 0 && n.includes(kn) && n.length > kn.length) out.splice(i, 1);
    }
    out.push(s);
  }
  return out;
}

interface GeminiGenerateResponse {
  candidates?: { content?: { parts?: { text?: string }[] } }[];
  error?: { message?: string };
}

interface GeminiBatchEmbedResponse {
  embeddings?: { values?: number[] }[];
  error?: { message?: string };
}

/**
 * Live Gemini provider (plain REST, no extra deps — same style as
 * GeminiOcrProvider). Paid calls happen only when the server selects this
 * provider: LLM_PROVIDER=gemini plus a resolvable per-tenant key. Everywhere
 * else the Fake below stays in charge, so local/CI never spends anything.
 */
export class GeminiLlmProvider implements LlmProvider {
  constructor(
    private readonly apiKey: string,
    private readonly opts: {
      chatModel?: string;
      embeddingModel?: string;
      maxOutputTokens?: number;
      fetchImpl?: typeof fetch;
    } = {},
  ) {}

  private get fetchImpl(): typeof fetch {
    return this.opts.fetchImpl ?? fetch;
  }

  private get chatModel(): string {
    return this.opts.chatModel ?? CHAT_MODEL;
  }

  private get embeddingModel(): string {
    return this.opts.embeddingModel ?? EMBEDDING_MODEL;
  }

  async generate(input: GenerateInput): Promise<string> {
    const systemTexts = input.history.filter((h) => h.role === "system").map((h) => h.content);
    const contents = input.history
      .filter((h) => h.role !== "system")
      .map((h) => ({ role: h.role === "assistant" ? "model" : "user", parts: [{ text: h.content }] }));
    if (contents.length === 0 || contents[contents.length - 1].role !== "user") {
      throw new Error("history must end with a user turn");
    }
    const res = await this.fetchImpl(
      `https://generativelanguage.googleapis.com/v1beta/models/${this.chatModel}:generateContent?key=${encodeURIComponent(this.apiKey)}`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          ...(systemTexts.length ? { systemInstruction: { parts: [{ text: systemTexts.join("\n\n") }] } } : {}),
          contents,
          generationConfig: {
            temperature: 0.2,
            maxOutputTokens: input.maxOutputTokens ?? this.opts.maxOutputTokens ?? 512,
            responseMimeType: input.responseMimeType,
          },
        }),
        signal: input.signal,
      },
    );
    if (!res.ok) throw new Error(`generate failed: ${res.status} ${await safeErrorDetail(res)}`);
    const body = (await res.json()) as GeminiGenerateResponse;
    if (body.error) throw new Error(`generate failed: ${body.error.message}`);
    const text = (body.candidates ?? [])
      .flatMap((c) => c.content?.parts ?? [])
      .map((p) => p.text ?? "")
      .join("")
      .trim();
    if (!text) throw new Error("empty generation");
    return text;
  }

  async embed(input: EmbedInput): Promise<number[][]> {
    const dims = input.dimensions ?? EMBEDDING_DIMENSIONS;
    const taskType = input.taskType ?? "RETRIEVAL_QUERY";
    const model = this.embeddingModel;
    // Gemini Embedding 2 takes retrieval instructions in the text itself.
    const usesTextTask = model === EMBEDDING_MODEL;
    const taskPrefix = taskType === "RETRIEVAL_DOCUMENT" ? "title: none | text: " : "task: question answering | query: ";
    const res = await this.fetchImpl(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:batchEmbedContents?key=${encodeURIComponent(this.apiKey)}`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          requests: input.texts.map((text) => ({
            model: `models/${model}`,
            content: { parts: [{ text: usesTextTask ? taskPrefix + text : text }] },
            ...(usesTextTask ? {} : { taskType }),
            outputDimensionality: dims,
          })),
        }),
      },
    );
    if (!res.ok) throw new Error(`embed failed: ${res.status} ${await safeErrorDetail(res)}`);
    const body = (await res.json()) as GeminiBatchEmbedResponse;
    if (body.error) throw new Error(`embed failed: ${body.error.message}`);
    const out = (body.embeddings ?? []).map((e) => e.values ?? []);
    if (out.length !== input.texts.length || out.some((v) => v.length === 0)) {
      throw new Error("embedder returned wrong count");
    }
    return out;
  }

  async moderate(text: string): Promise<{ blocked: boolean; reason?: string }> {
    // Same deterministic contract as the fake (the server also pre-moderates
    // via safety.ts on every visitor message before any model call).
    if (text.toLowerCase().includes("blockme")) {
      return { blocked: true, reason: "test-pattern" };
    }
    return { blocked: false };
  }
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
      // Cut off anything after the knowledge block (prompt instructions must never leak into answers).
      const rawKnowledge = knowledgeMatch[1].split(/\nGuidance:/i)[0].trim();
      if (rawKnowledge && rawKnowledge !== "(none)") {
        // Extract bullet lines, clean HTML/JSON/UI noise, collapse repeats
        const snippets = dedupeSnippets(
          rawKnowledge
            .split(/\n- /)
            .map((s) => cleanChunkForFake(s))
            .filter(Boolean),
        );
        if (snippets.length === 0) {
          return `I don't have that information right now. If you leave your contact details, someone will follow up with an answer.`;
        }
        // Overview questions get a structured who/what + topic list, not a raw dump.
        if (isOverviewQuestion(last.content)) {
          return buildOverviewReply(snippets.join(" "));
        }
        // Structured rendering — short answer first, bullets for detail. Generic
        // formatting only; site-type adaptation happens in the model prompt.
        // The fake mimics the same shape so local previews look like production.
        if (snippets.length === 1) {
          // Lone nav-strip blob, not a real answer: be honest about it instead
          // of pasting the strip (or flatly giving up when the topic is known).
          const topic = extractQuestionTopic(last.content);
          if (topic && isShallowSnippet(snippets[0], topic, rawKnowledge)) {
            return buildShallowReply(topic, rawKnowledge, last.content);
          }
          const closer = pick(snippets[0], [
            "Want me to go deeper on this?",
            "Want more detail on this? Just ask!",
            "Happy to dig deeper — just ask!",
          ]);
          return `${firstSentences(snippets[0], 3, 420)}\n\n${closer}`;
        }
        // Multi-hit: one crisp line per source, capped so the bubble stays readable
        const bullets = snippets.slice(0, 3).map((s) => `- ${firstSentences(s, 2, 280)}`).join("\n");
        const multiCloser = pick(bullets, [
          "Which one would you like to explore?",
          "Which of these should we dive into?",
          "Let me know which one catches your eye!",
        ]);
        return `Here's a quick overview:\n\n${bullets}\n\n${multiCloser}`;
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
