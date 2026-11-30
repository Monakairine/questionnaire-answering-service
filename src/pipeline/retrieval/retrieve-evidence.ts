import { Evidence, type Section } from "../types.js";

export const DEFAULT_K = 5;

/** Term-frequency saturation. */
const K1 = 1.5;
/** Document-length normalisation. */
const B = 0.75;
/** Terms in more than half the sections get a small positive IDF: EPSILON × the mean IDF. */
const EPSILON = 0.25;

const STOPWORD_TEXT = `
a about above after again all also am an and any are as at be been before being below
between both but by can could did do does doing down during each few for from further had
has have having he her here hers him his how i if in into is it its itself just me more most
my no nor not of off on once only or other our ours out over own same she should so some
such than that the their theirs them then there these they this those through to too under
until up very was we were what when where which while who whom why will with would you your
yours
`;
/** Negations change answers ("not certified"), so they are kept even though they are common. */
const NEGATIONS = new Set(["no", "not", "nor"]);
export const STOPWORDS = new Set(
  STOPWORD_TEXT.split(/\s+/).filter((word) => word && !NEGATIONS.has(word)),
);

const TOKEN = /[a-z0-9]+(?:[-'][a-z0-9]+)*/g;

/** Any search the pipeline can use; it may be asynchronous (e.g. a remote search service). */
export type EvidenceRetriever = (
  question: string,
  k: number,
) => Evidence[] | Promise<Evidence[]>;
export type Bm25Retriever = (question: string, k?: number) => Evidence[];

type Index = ReturnType<typeof buildIndex>;

/** Builds the BM25 index once; pass only Current sections, since anything indexed can be cited. */
export function createBm25Retriever(sections: Section[]): Bm25Retriever {
  const index = buildIndex(sections);
  return (question, k = DEFAULT_K) => rankSections(index, question, k);
}

export function tokenize(text: string): string[] {
  return (text.toLowerCase().match(TOKEN) ?? [])
    .filter((token) => !STOPWORDS.has(token))
    .map(stem);
}

/** Apply the same light stemming to questions and sections so related word forms can match. */
export function stem(token: string): string {
  if (token.length <= 4) return token;
  for (const suffix of ["ing", "ed", "es", "s"]) {
    if (token.endsWith(suffix) && !token.endsWith("ss"))
      return token.slice(0, -suffix.length);
  }
  return token;
}

function buildIndex(sections: Section[]) {
  if (sections.length === 0)
    throw new Error("cannot build an index without sections");

  const corpus = sections.map((section) => tokenize(indexedText(section)));
  const termCounts = corpus.map((tokens) => {
    const counts = new Map<string, number>();
    for (const token of tokens) counts.set(token, (counts.get(token) ?? 0) + 1);
    return counts;
  });
  const lengths = corpus.map((tokens) => tokens.length);
  const averageLength =
    lengths.reduce((sum, length) => sum + length, 0) / sections.length;

  const documentFrequency = new Map<string, number>();
  for (const counts of termCounts) {
    for (const term of counts.keys()) {
      documentFrequency.set(term, (documentFrequency.get(term) ?? 0) + 1);
    }
  }
  const idf = new Map<string, number>();
  for (const [term, df] of documentFrequency) {
    idf.set(term, Math.log(sections.length - df + 0.5) - Math.log(df + 0.5));
  }
  const meanIdf =
    [...idf.values()].reduce((sum, value) => sum + value, 0) / idf.size;
  for (const [term, value] of idf)
    if (value < 0) idf.set(term, EPSILON * meanIdf);

  return { sections, termCounts, lengths, averageLength, idf };
}

/** Sections with no matching term are left out, so fewer than `k` may come back. */
function rankSections(index: Index, question: string, k: number): Evidence[] {
  if (!Number.isInteger(k) || k < 1)
    throw new RangeError("k must be at least 1");
  const query = tokenize(question);
  if (query.length === 0) return [];

  const scores = index.sections.map((_, i) => score(index, i, query));
  return scores
    .map((value, i) => ({ value, i }))
    .sort((a, b) => b.value - a.value || a.i - b.i)
    .slice(0, k)
    .filter(({ value }) => value > 0)
    .map(({ value, i }) =>
      Evidence.parse({ section: index.sections[i], score: value }),
    );
}

/** Repeated query terms count once per occurrence. */
function score(index: Index, i: number, query: string[]): number {
  const counts = index.termCounts[i];
  const length = index.lengths[i] ?? 0;
  const norm = K1 * (1 - B + (B * length) / index.averageLength);
  let total = 0;
  for (const term of query) {
    const tf = counts?.get(term) ?? 0;
    total += (index.idf.get(term) ?? 0) * ((tf * (K1 + 1)) / (tf + norm));
  }
  return total;
}

function indexedText(section: Section): string {
  return [section.docTitle, section.heading, section.text]
    .filter(Boolean)
    .join(" ");
}
