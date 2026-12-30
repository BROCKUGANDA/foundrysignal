// Deterministic semantic retrieval for research evidence.
//
// The retrieval index is built in-process from the evidence text. It combines
// word, bigram and character-trigram features with a small domain concept
// lexicon, then ranks evidence by cosine similarity to the research question.
// This is intentionally dependency-free and deterministic so retrieval never
// silently depends on an external embeddings provider being configured.

const STOP_WORDS = new Set([
  "the", "and", "for", "with", "that", "this", "from", "are", "was", "were", "has", "have", "had", "not",
  "but", "you", "your", "our", "its", "their", "they", "them", "will", "would", "could", "should", "can",
  "what", "which", "who", "whom", "where", "when", "why", "how", "does", "did", "do", "is", "to", "of",
  "in", "on", "at", "by", "as", "or", "an", "a", "be", "been", "being", "about", "into", "than", "then",
  "there", "these", "those", "it", "if", "any", "all", "more", "most", "some", "such", "only", "also",
  "over", "under", "between", "within", "without", "per", "via", "vs", "versus", "please", "tell", "me",
]);

const CONCEPTS: Array<{ concept: string; stems: string[] }> = [
  { concept: "ship", stems: ["ship", "shipped", "release", "released", "launch", "launched", "deploy", "deployed", "mainnet", "product", "live", "milestone", "delivery"] },
  { concept: "funding", stems: ["fund", "funding", "funded", "raise", "raised", "raising", "round", "investor", "investors", "venture", "vc", "capital", "valuation", "grant", "grants"] },
  { concept: "traction", stems: ["revenue", "income", "sales", "customer", "customers", "user", "users", "traction", "growth", "adoption", "usage", "retention", "arr", "mrr"] },
  { concept: "token", stems: ["token", "tokenomics", "supply", "mint", "minted", "vesting", "unlock", "emission", "tge", "airdrop", "holder", "holders"] },
  { concept: "security", stems: ["security", "audit", "audited", "vulnerability", "vulnerabilities", "exploit", "hack", "risk", "incident", "bug", "bounty", "attack"] },
  { concept: "team", stems: ["team", "founder", "founders", "cofounder", "leadership", "executive", "ceo", "cto", "employee", "employees", "hiring", "headcount"] },
  { concept: "development", stems: ["github", "repo", "repository", "commit", "commits", "developer", "developers", "code", "developer", "development", "engineering", "contributor", "contributors", "pull", "release", "releases"] },
  { concept: "market", stems: ["liquidity", "volume", "market", "price", "trading", "dex", "exchange", "pair", "spread", "volatility", "marketcap", "fdv"] },
  { concept: "partnership", stems: ["partner", "partners", "partnership", "integration", "integrated", "ecosystem", "collaboration", "customer", "client", "clients", "distribution"] },
  { concept: "governance", stems: ["governance", "dao", "proposal", "voting", "vote", "treasury", "community", "multisig", "validator", "validators"] },
  { concept: "legal", stems: ["legal", "jurisdiction", "regulatory", "compliance", "license", "licensed", "kyc", "aml", "sanction", "sanctions"] },
  { concept: "identity", stems: ["wallet", "identity", "verification", "verified", "attestation", "credential", "kyc", "did", "passport"] },
];

const STEM_TO_CONCEPTS = new Map<string, string[]>();
for (const { concept, stems } of CONCEPTS) {
  for (const stem of stems) {
    const existing = STEM_TO_CONCEPTS.get(stem) ?? [];
    existing.push(concept);
    STEM_TO_CONCEPTS.set(stem, existing);
  }
}

function normalizeToken(token: string): string {
  let t = token.toLowerCase();
  if (t.length > 3 && t.endsWith("'s")) t = t.slice(0, -2);
  if (t.length > 4 && t.endsWith("ies")) t = `${t.slice(0, -3)}y`;
  else if (t.length > 4 && t.endsWith("es") && !/(ses|xes|zes|ches|shes)$/.test(t)) t = t.slice(0, -1);
  else if (t.length > 3 && t.endsWith("s") && !/(ss|us|is)$/.test(t)) t = t.slice(0, -1);
  return t;
}

export function semanticTokens(text: string): string[] {
  const raw = text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const out: string[] = [];
  for (const token of raw) {
    if (token.length < 2 || STOP_WORDS.has(token)) continue;
    const normalized = normalizeToken(token);
    if (STOP_WORDS.has(normalized)) continue;
    out.push(normalized);
  }
  return out;
}

/** Sparse feature vector over words, bigrams, character trigrams and concepts. */
export function semanticVector(text: string): Map<string, number> {
  const tokens = semanticTokens(text);
  const vec = new Map<string, number>();
  const add = (key: string, weight: number) => vec.set(key, (vec.get(key) ?? 0) + weight);
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    add(`w:${token}`, 1);
    for (const c of conceptsFor(token)) add(`c:${c}`, 2.2);
    if (i < tokens.length - 1) add(`b:${token}_${tokens[i + 1]}`, 0.8);
    if (token.length >= 4) {
      const padded = `^${token}$`;
      for (let j = 0; j + 3 <= padded.length; j += 1) add(`t:${padded.slice(j, j + 3)}`, 0.2);
    }
  }
  return vec;
}

function conceptsFor(token: string): string[] {
  const direct = STEM_TO_CONCEPTS.get(token);
  if (direct) return direct;
  for (const [stem, concepts] of STEM_TO_CONCEPTS) {
    if (stem.length >= 4 && (token.startsWith(stem) || stem.startsWith(token))) return concepts;
  }
  return [];
}

export function cosineSimilarity(a: Map<string, number>, b: Map<string, number>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let dot = 0;
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  for (const [key, value] of small) {
    const other = large.get(key);
    if (other !== undefined) dot += value * other;
  }
  if (dot === 0) return 0;
  let na = 0;
  for (const v of a.values()) na += v * v;
  let nb = 0;
  for (const v of b.values()) nb += v * v;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

export interface SemanticallyRankable {
  title?: string | null;
  content: string;
  provider?: string;
  sourceType?: string;
}

export interface RankedItem<T> {
  item: T;
  score: number;
  originalIndex: number;
}

/**
 * Ranks candidates by semantic similarity to `question`. Ties preserve the
 * caller's original order (newest-first evidence). If no candidate shares any
 * feature with the question, the original order is returned unchanged.
 */
export function rankSemantically<T extends SemanticallyRankable>(
  question: string,
  candidates: readonly T[],
  limit = candidates.length,
): Array<RankedItem<T>> {
  const query = semanticVector(question);
  const scored = candidates.map((item, originalIndex) => ({
    item,
    originalIndex,
    score: query.size === 0 ? 0 : cosineSimilarity(query, semanticVector(`${item.title ?? ""} ${item.provider ?? ""} ${item.sourceType ?? ""} ${item.content}`)),
  }));
  scored.sort((a, b) => b.score - a.score || a.originalIndex - b.originalIndex);
  return scored.slice(0, Math.max(0, limit));
}
