import type { SearchHit, StoredChunk } from "./rag.js";

const STOP_WORDS = new Set(
  "a an and are at be by can could did do does for from had has have how i in is it me my of on or please should tell than that the their them there these they this those to was we were what when where which who why will with would you your".split(" "),
);
const BM25_SATURATION = 1.2;
const BM25_LENGTH_WEIGHT = 0.75;
const FUSION_CONSTANT = 60;
const CANDIDATES_PER_RANKING = 12;

interface ChunkTerms {
  length: number;
  counts: Map<string, number>;
}

const indexedChunks = new WeakMap<StoredChunk, ChunkTerms>();

function tokenize(text: string): string[] {
  // Keep punctuation inside identifiers such as E-104, A.17, and FOO_BAR.
  const normalized = text.normalize("NFKC").toLowerCase().replace(/[\u2010-\u2015\u2212]/g, "-");
  return (normalized.match(/[\p{L}\p{M}\p{N}]+(?:[-_.][\p{L}\p{M}\p{N}]+)*/gu) ?? [])
    .filter((term) => !STOP_WORDS.has(term));
}

function termsFor(chunk: StoredChunk): ChunkTerms {
  const indexed = indexedChunks.get(chunk);
  if (indexed) return indexed;
  const terms = tokenize(chunk.text);
  const counts = new Map<string, number>();
  for (const term of terms) counts.set(term, (counts.get(term) ?? 0) + 1);
  const entry = { length: terms.length, counts };
  indexedChunks.set(chunk, entry);
  return entry;
}

/** BM25 and reciprocal rank fusion over chunks already scoped by the caller. */
export function rankHybrid(
  candidates: { hit: SearchHit; chunk: StoredChunk }[],
  semantic: SearchHit[],
  query: string,
  topK: number,
): SearchHit[] {
  const terms = [...new Set(tokenize(query))];
  if (!terms.length || !candidates.length) return semantic.slice(0, topK);

  const corpus = candidates.map(({ hit, chunk }) => ({ hit, ...termsFor(chunk) }));
  const averageLength = corpus.reduce((sum, entry) => sum + entry.length, 0) / corpus.length || 1;
  const weights = terms.map((term) => {
    const frequency = corpus.reduce((sum, entry) => sum + Number(entry.counts.has(term)), 0);
    const weight = Math.log1p((corpus.length - frequency + 0.5) / (frequency + 0.5));
    return { term, weight, isIdentifier: /\p{L}/u.test(term) && /\p{N}/u.test(term) };
  });

  const identifierMatches = new Map<SearchHit, number>();
  const lexical = corpus.map(({ hit, counts, length }) => {
    const normalization = BM25_SATURATION * (1 - BM25_LENGTH_WEIGHT + BM25_LENGTH_WEIGHT * length / averageLength);
    let score = 0;
    let matches = 0;
    for (const { term, weight, isIdentifier } of weights) {
      const frequency = counts.get(term) ?? 0;
      if (frequency === 0) continue;
      score += weight * frequency * (BM25_SATURATION + 1) / (frequency + normalization);
      if (isIdentifier) matches += 1;
    }
    if (matches) identifierMatches.set(hit, matches);
    return { hit, score };
  }).filter(({ score }) => score > 0);
  if (lexical.length === 0) return semantic.slice(0, topK);

  const byIdentifier = (a: SearchHit, b: SearchHit) => (identifierMatches.get(b) ?? 0) - (identifierMatches.get(a) ?? 0);
  lexical.sort((a, b) => byIdentifier(a.hit, b.hit) || b.score - a.score);
  const limit = Math.max(topK, CANDIDATES_PER_RANKING);
  const ranks = new Map<SearchHit, number>();
  for (const ranking of [semantic, lexical.map(({ hit }) => hit)]) {
    ranking.slice(0, limit).forEach((hit, index) => {
      ranks.set(hit, (ranks.get(hit) ?? 0) + 1 / (FUSION_CONSTANT + index + 1));
    });
  }
  // Keep the original cosine field for callers. The returned order reflects fusion.
  return [...ranks.entries()]
    .sort(([a, scoreA], [b, scoreB]) => byIdentifier(a, b) || scoreB - scoreA || b.score - a.score)
    .slice(0, topK)
    .map(([hit]) => hit);
}
