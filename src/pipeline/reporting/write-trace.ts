// The trace.json format is an output contract read by reviewers and tests: change it deliberately.
import { writeFile } from "node:fs/promises";

import type {
  Answer,
  Evidence,
  ExcludedDocument,
  KnowledgeBase,
  Question,
  Status,
} from "../types.js";

/** One model call for a question. */
export interface AttemptTrace {
  kind: "draft" | "repair";
  k: number;
  /** The sections sent in this attempt; a wider retry sends more than the first draft. */
  sectionIds: string[];
  /** The model that replied (a refusal fallback can differ from the run's model); null on error. */
  model: string | null;
  reply: string | null;
  error: string | null;
}

/** Everything needed to see why a question got its answer. */
export interface QuestionTrace {
  id: string;
  sheet: string;
  question: string;
  answerCell: string;
  /** The evidence behind the final answer; each attempt lists the sections it was sent. */
  retrieved: { sectionId: string; score: number }[];
  promptChars: number;
  attempts: AttemptTrace[];
  citationChecks: {
    sectionId: string;
    quote: string;
    valid: boolean;
    reason: string | null;
  }[];
  /** Milliseconds per step; `draft` includes the model calls and any wider retry. */
  timingsMs: Timings;
  status: Status;
  answer: string | null;
  explanation: string | null;
  flags: string[];
  reviewReason: string | null;
}

export interface RunTrace {
  tool: string;
  createdAt: string;
  questionnaire: string;
  model: string;
  retrieval: { k: number; retryK: number };
  knowledgeBase: {
    version?: string;
    eligibleSections: number;
    excludedDocuments: ExcludedDocument[];
    warnings: string[];
  };
  questions: QuestionTrace[];
}

export interface Timings {
  retrieve: number;
  draft: number;
  decide: number;
}

export function questionTrace(
  question: Question,
  evidence: Evidence[],
  promptChars: number,
  attempts: AttemptTrace[],
  answer: Answer,
  timingsMs: Timings,
): QuestionTrace {
  return {
    id: question.id,
    sheet: question.sheet,
    question: question.text,
    answerCell: question.answerCell,
    retrieved: evidence.map(({ section, score }) => ({
      sectionId: section.id,
      score: Math.round(score * 10_000) / 10_000,
    })),
    promptChars,
    attempts,
    citationChecks: answer.checks.map((check) => ({
      sectionId: check.citation.sectionId,
      quote: check.citation.quote,
      valid: check.valid,
      reason: check.reason,
    })),
    timingsMs,
    status: answer.status,
    answer: answer.answerValue,
    explanation: answer.explanationValue,
    flags: [...answer.flags].sort(),
    reviewReason: answer.reviewReason,
  };
}

export function runTrace(
  run: {
    /** File name of the questionnaire. */
    questionnaire: string;
    model: string;
    k: number;
    retryK: number;
    knowledgeBase: KnowledgeBase;
    knowledgeVersion?: string;
  },
  questions: QuestionTrace[],
  createdAt = new Date(),
): RunTrace {
  return {
    tool: `questionnaire-answerer 0.1.0`,
    createdAt: createdAt.toISOString().replace(/\.\d{3}Z$/, "Z"),
    questionnaire: run.questionnaire,
    model: run.model,
    retrieval: { k: run.k, retryK: run.retryK },
    knowledgeBase: {
      ...(run.knowledgeVersion ? { version: run.knowledgeVersion } : {}),
      eligibleSections: run.knowledgeBase.sections.length,
      excludedDocuments: run.knowledgeBase.excluded,
      warnings: run.knowledgeBase.warnings,
    },
    questions,
  };
}

export async function writeTrace(file: string, trace: RunTrace): Promise<void> {
  await writeFile(file, `${JSON.stringify(trace, null, 2)}\n`, "utf8");
}
