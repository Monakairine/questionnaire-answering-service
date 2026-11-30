// Shared data types. Each one is a zod schema and a TypeScript type with the same name:
// `Question.parse(data)` validates, `Question` is the type.
import { z } from "zod";

export type JsonSchema = Record<string, unknown>;

const NonEmptyString = z.string().trim().min(1);
/** A cell address on the question's sheet, e.g. `D19`. */
const CellRef = z
  .string()
  .regex(/^[A-Z]{1,3}[1-9][0-9]*$/, "expected a cell reference like D19");
/** `<file>.md#<Heading>`, e.g. `data-retention.md#Termination`. */
const SectionId = z
  .string()
  .regex(
    /^[^#\s][^#]*\.md#[^#]+$/,
    "expected a section ID like <file>.md#<Heading>",
  );

/** How much of the question the evidence answers, as reported by the LLM. */
export const Coverage = {
  Full: "full",
  Partial: "partial",
  None: "none",
} as const;
export type Coverage = (typeof Coverage)[keyof typeof Coverage];

/** The LLM's confidence in its draft. Low confidence adds a `Check` flag. */
export const Confidence = {
  High: "high",
  Medium: "medium",
  Low: "low",
} as const;
export type Confidence = (typeof Confidence)[keyof typeof Confidence];

/** The final decision for an answer, made in code. */
export const Status = {
  Keep: "Keep",
  Partial: "Partial",
  NeedsReview: "Needs review",
} as const;
export type Status = (typeof Status)[keyof typeof Status];

/** Extra signals for the reviewer. Shown only in the `Answer review` sheet. */
export const Flag = { Check: "Check" } as const;
export type Flag = (typeof Flag)[keyof typeof Flag];

/** One questionnaire row and the cells its answer goes to. */
export const Question = z.strictObject({
  /** Question reference as written in the workbook, e.g. B10. */
  id: NonEmptyString,
  sheet: NonEmptyString,
  text: NonEmptyString,
  answerCell: CellRef,
  explanationCell: CellRef.nullable().default(null),
  /** Allowed answer values from the cell's dropdown, if any. */
  options: z.array(NonEmptyString).nullable().default(null),
});
export type Question = z.infer<typeof Question>;

/** A `##` section of a Current knowledge-base document. */
export const Section = z
  .strictObject({
    id: SectionId,
    doc: NonEmptyString,
    docTitle: NonEmptyString.nullable().default(null),
    heading: NonEmptyString,
    /** Original section text, kept verbatim for quote checks. */
    text: z.string(),
    docStatus: NonEmptyString,
    /** The document's `Effective` header, verbatim (may be a range). */
    effective: z.string().nullable().default(null),
  })
  .refine((section) => section.id === `${section.doc}#${section.heading}`, {
    message: "section id must equal '<doc>#<heading>'",
    path: ["id"],
  });
export type Section = z.infer<typeof Section>;

/** A document left out because its `Status` is not Current. */
export const ExcludedDocument = z.strictObject({
  doc: NonEmptyString,
  status: NonEmptyString,
  replacedBy: z.string().nullable().default(null),
});
export type ExcludedDocument = z.infer<typeof ExcludedDocument>;

/** The citable sections, plus what was left out and why. */
export const KnowledgeBase = z.strictObject({
  sections: z.array(Section),
  excluded: z.array(ExcludedDocument).default([]),
  warnings: z.array(z.string()).default([]),
});
export type KnowledgeBase = z.infer<typeof KnowledgeBase>;

/** A section chosen as evidence for one question, with its BM25 score. */
export const Evidence = z.strictObject({
  section: Section,
  score: z.number(),
});
export type Evidence = z.infer<typeof Evidence>;

/** A claim that `quote` appears word for word in section `sectionId`. */
export const Citation = z.strictObject({
  sectionId: SectionId,
  quote: NonEmptyString,
});
export type Citation = z.infer<typeof Citation>;

/** The LLM's proposed answer. Nothing in it is trusted until its citations are validated. */
export const Draft = z.strictObject({
  answer: NonEmptyString,
  explanation: z.string().default(""),
  coverage: z.enum(Coverage),
  confidence: z.enum(Confidence),
  citations: z.array(Citation).default([]),
  /** Set when the question assumes something the evidence contradicts. */
  premiseIssue: z.string().nullable().default(null),
});
export type Draft = z.infer<typeof Draft>;

export const CitationCheck = z
  .strictObject({
    citation: Citation,
    valid: z.boolean(),
    reason: z.string().nullable().default(null),
  })
  .refine((check) => check.valid || Boolean(check.reason?.trim()), {
    message: "an invalid citation check must give a reason",
    path: ["reason"],
  });
export type CitationCheck = z.infer<typeof CitationCheck>;

export const Answer = z
  .strictObject({
    questionId: NonEmptyString,
    sheet: NonEmptyString,
    answerCell: CellRef,
    status: z.enum(Status),
    /** Value written to the answer cell; `null` leaves the cell as it is. */
    answerValue: NonEmptyString.nullable(),
    /** Value written to the explanation cell, if the layout has one. */
    explanationValue: z.string().nullable().default(null),
    coverage: z.enum(Coverage),
    confidence: z.enum(Confidence),
    checks: z.array(CitationCheck).default([]),
    /** A set: duplicates are dropped. */
    flags: z
      .array(z.enum(Flag))
      .default([])
      .transform((flags) => [...new Set(flags)]),
    /** Why the answer is Partial or Needs review. */
    reviewReason: z.string().nullable().default(null),
  })
  .refine(
    (answer) =>
      answer.status === Status.Keep || Boolean(answer.reviewReason?.trim()),
    {
      message: "a Partial or Needs review answer must give a reviewReason",
      path: ["reviewReason"],
    },
  )
  .refine(
    (answer) => answer.status !== Status.Keep || answer.answerValue !== null,
    {
      message: "a Keep answer must have an answer value",
      path: ["answerValue"],
    },
  );
export type Answer = z.infer<typeof Answer>;
