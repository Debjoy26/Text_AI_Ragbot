/**
 * Deterministic FAQ matcher — no LLM, no network.
 * Scores normalized token overlap; low confidence or ambiguity falls back to the API.
 */

export const MATCH_THRESHOLD = 0.55;
export const AMBIGUITY_MARGIN = 0.08;

export function normalize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((t) => t.length > 1);
}

export interface ScoredFaq {
  id: string;
  score: number;
}

export function scoreQuestion(query: string, candidate: string): number {
  const q = new Set(normalize(query));
  const c = new Set(normalize(candidate));
  if (q.size === 0 || c.size === 0) return 0;
  let overlap = 0;
  for (const t of q) if (c.has(t)) overlap++;
  const jaccard = overlap / (q.size + c.size - overlap);
  const coverage = overlap / q.size;
  return 0.5 * jaccard + 0.5 * coverage;
}

export type MatchVerdict =
  | { kind: "hit"; faqId: string; score: number }
  | { kind: "miss" }
  | { kind: "ambiguous" };

export function matchFaq(
  query: string,
  faqs: Array<{ id: string; q: string }>,
  threshold = MATCH_THRESHOLD,
  ambiguityMargin = AMBIGUITY_MARGIN,
): MatchVerdict {
  const scored: ScoredFaq[] = faqs.map((f) => ({ id: f.id, score: scoreQuestion(query, f.q) }));
  scored.sort((a, b) => b.score - a.score);
  const best = scored[0];
  if (!best || best.score < threshold) return { kind: "miss" };
  const second = scored[1];
  if (second && best.score - second.score < ambiguityMargin) return { kind: "ambiguous" };
  return { kind: "hit", faqId: best.id, score: best.score };
}
