// A citation is valid only if its section was sent to the model for this question (sent sections
// come only from Current documents) and its quote, at least `MIN_QUOTE_WORDS` words long, appears
// in that section's text. This proves provenance; the reviewer still judges whether the quote
// supports the answer.
import {
  CitationCheck,
  type Citation,
  type Draft,
  type Section,
} from "../types.js";

export const NOT_SENT = "section was not sent to the model for this question";
export const QUOTE_NOT_FOUND = "quote does not appear in the cited section";
export const QUOTE_TOO_SHORT =
  "quote is too short to show where the answer comes from";

/** Shorter quotes ("not", "60 days") appear in many sections, so finding them proves nothing. */
export const MIN_QUOTE_WORDS = 4;

const TYPOGRAPHY: Record<string, string> = {
  "‘": "'",
  "’": "'",
  "“": '"',
  "”": '"',
  "–": "-",
  "—": "-",
};
const TYPOGRAPHY_CHARS = new RegExp(
  `[${Object.keys(TYPOGRAPHY).join("")}]`,
  "g",
);

export function validateCitations(
  draft: Draft,
  sent: Section[],
): CitationCheck[] {
  const sentById = new Map(sent.map((section) => [section.id, section]));
  return draft.citations.map((citation) => checkCitation(citation, sentById));
}

export function checkCitation(
  citation: Citation,
  sent: Map<string, Section>,
): CitationCheck {
  const section = sent.get(citation.sectionId);
  if (!section)
    return CitationCheck.parse({ citation, valid: false, reason: NOT_SENT });
  const quote = normalise(citation.quote);
  if (quote.split(" ").length < MIN_QUOTE_WORDS) {
    return CitationCheck.parse({
      citation,
      valid: false,
      reason: QUOTE_TOO_SHORT,
    });
  }
  if (!normalise(section.text).includes(quote)) {
    return CitationCheck.parse({
      citation,
      valid: false,
      reason: QUOTE_NOT_FOUND,
    });
  }
  return CitationCheck.parse({ citation, valid: true });
}

/** Collapse whitespace and unify quote marks and dashes. Case is kept. */
export function normalise(text: string): string {
  return text
    .replace(TYPOGRAPHY_CHARS, (char) => TYPOGRAPHY[char] ?? char)
    .replace(/\s+/g, " ")
    .trim();
}
