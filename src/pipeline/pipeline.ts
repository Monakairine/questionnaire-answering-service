import path from "node:path";

import type { LLMClient } from "./generation/claude-client.js";
import { decideStatus, needsReview } from "./verification/decide-status.js";
import { draftAnswer, type DraftResult } from "./generation/draft-answer.js";
import { exportWorkbook } from "./workbook/export-workbook.js";
import { loadKnowledgeBase } from "./ingestion/load-knowledge-base.js";
import { readQuestionnaire } from "./workbook/read-questionnaire.js";
import {
  DEFAULT_K,
  createBm25Retriever,
  type EvidenceRetriever,
} from "./retrieval/retrieve-evidence.js";
import {
  Coverage,
  Status,
  type Answer,
  type Evidence,
  type Question,
  type KnowledgeBase,
} from "./types.js";
import { validateCitations } from "./verification/validate-citations.js";
import {
  questionTrace,
  runTrace,
  writeTrace,
  type QuestionTrace,
} from "./reporting/write-trace.js";

/** Sections sent on the one retry when the first draft finds no coverage. */
export const RETRY_K = 10;

export interface QuestionResult {
  answer: Answer;
  trace: QuestionTrace;
}

export type QuestionnaireSummary = Awaited<ReturnType<typeof runPipeline>>;

/** Progress for whoever runs the pipeline: a terminal, a log or a job status. */
export type ProgressEvent =
  | { stage: "start"; question: Question; position: number; total: number }
  | { stage: "retrying"; question: Question; k: number }
  | { stage: "done"; question: Question; status: Status; durationMs: number };
export type OnProgress = (event: ProgressEvent) => void;

/** Writes `<name>-answered.xlsx` and `<name>-trace.json` to `outDir`; the original is never modified. */
export async function runPipeline(
  questionnaire: string,
  kbDir: string,
  outDir: string,
  llm: LLMClient,
  k = DEFAULT_K,
  onProgress?: OnProgress,
) {
  const knowledgeBase = await loadKnowledgeBase(kbDir);
  return runPrepared({
    questionnaire,
    knowledgeBase,
    outDir,
    llm,
    k,
    ...(onProgress ? { onProgress } : {}),
    retrieveEvidence: createBm25Retriever(knowledgeBase.sections),
  });
}

export interface PreparedRun {
  questionnaire: string;
  knowledgeBase: KnowledgeBase;
  retrieveEvidence: EvidenceRetriever;
  outDir: string;
  llm: LLMClient;
  k?: number;
  saved?: QuestionResult[];
  onResult?: (position: number, result: QuestionResult) => void | Promise<void>;
  knowledgeVersion?: string;
  onProgress?: OnProgress;
}

/** Saved results must be a prefix of this workbook; each new result is checkpointed before continuing. */
export async function runPrepared({
  questionnaire,
  knowledgeBase,
  retrieveEvidence,
  outDir,
  llm,
  k = DEFAULT_K,
  saved = [],
  onResult,
  knowledgeVersion,
  onProgress,
}: PreparedRun) {
  const questions = await readQuestionnaire(questionnaire);
  if (saved.length > questions.length)
    throw new Error("Saved results exceed the questionnaire length.");
  for (const [position, result] of saved.entries()) {
    const question = questions[position];
    if (
      result.answer.questionId !== question?.id ||
      result.answer.sheet !== question.sheet ||
      result.answer.answerCell !== question.answerCell
    ) {
      throw new Error(
        `Saved result at position ${String(position)} does not match the questionnaire.`,
      );
    }
  }
  const results = [...saved];
  for (const [position, question] of questions.entries()) {
    if (position < saved.length) continue;
    onProgress?.({
      stage: "start",
      question,
      position: position + 1,
      total: questions.length,
    });
    const result = await processQuestion(
      question,
      retrieveEvidence,
      llm,
      k,
      onProgress,
    );
    await onResult?.(position, result);
    results.push(result);
  }
  const answers = results.map(({ answer }) => answer);

  const { workbook: outputWorkbook, trace: traceFile } = outputFiles(
    questionnaire,
    outDir,
  );

  await exportWorkbook(questionnaire, outputWorkbook, questions, answers);
  await writeTrace(
    traceFile,
    runTrace(
      {
        questionnaire: path.basename(questionnaire),
        model: llm.model,
        k,
        retryK: RETRY_K,
        knowledgeBase,
        ...(knowledgeVersion ? { knowledgeVersion } : {}),
      },
      results.map(({ trace }) => trace),
    ),
  );

  return {
    questionnaire,
    outputWorkbook,
    traceFile,
    answers,
    counts: countByStatus(answers),
  };
}

/** Output names come from the file name only, so two inputs with the same name collide. */
export function outputFiles(questionnaire: string, outDir: string) {
  const name = path.parse(questionnaire).name;
  return {
    workbook: path.join(outDir, `${name}-answered.xlsx`),
    trace: path.join(outDir, `${name}-trace.json`),
  };
}

export async function processQuestion(
  question: Question,
  retrieveEvidence: EvidenceRetriever,
  llm: LLMClient,
  k = DEFAULT_K,
  onProgress?: OnProgress,
): Promise<QuestionResult> {
  const started = performance.now();
  let lap = started;
  const elapsed = (): number => {
    const now = performance.now();
    const ms = Math.round(now - lap);
    lap = now;
    return ms;
  };

  const evidence = await retrieveEvidence(question.text, k);
  const retrieveMs = elapsed();
  const attempt = await draftWithRetry(
    question,
    evidence,
    retrieveEvidence,
    llm,
    k,
    onProgress,
  );
  const draftMs = elapsed();

  let answer: Answer;
  if (attempt.draft) {
    const checks = validateCitations(
      attempt.draft,
      attempt.evidence.map(({ section }) => section),
    );
    answer = decideStatus(question, attempt.draft, checks);
  } else {
    answer = needsReview(
      question,
      attempt.error ?? "No usable draft from the model.",
    );
  }
  const decideMs = elapsed();

  const trace = questionTrace(
    question,
    attempt.evidence,
    attempt.promptChars,
    attempt.attempts,
    answer,
    {
      retrieve: retrieveMs,
      draft: draftMs,
      decide: decideMs,
    },
  );
  const durationMs = Math.round(performance.now() - started);
  onProgress?.({ stage: "done", question, status: answer.status, durationMs });
  return { answer, trace };
}

async function draftWithRetry(
  question: Question,
  evidence: Evidence[],
  retrieveEvidence: EvidenceRetriever,
  llm: LLMClient,
  k: number,
  onProgress?: OnProgress,
): Promise<DraftResult & { evidence: Evidence[] }> {
  const first = await draftAnswer(llm, question, evidence, k);
  if (first.draft?.coverage !== Coverage.None || k >= RETRY_K)
    return { ...first, evidence };

  const wider = await retrieveEvidence(question.text, RETRY_K);
  if (wider.length <= evidence.length) return { ...first, evidence };

  onProgress?.({ stage: "retrying", question, k: RETRY_K });
  const retry = await draftAnswer(llm, question, wider, RETRY_K);
  const selected = retry.draft
    ? { ...retry, evidence: wider }
    : { ...first, evidence };
  return { ...selected, attempts: [...first.attempts, ...retry.attempts] };
}

function countByStatus(answers: Answer[]): Record<Status, number> {
  const counts: Record<Status, number> = {
    [Status.Keep]: 0,
    [Status.Partial]: 0,
    [Status.NeedsReview]: 0,
  };
  for (const answer of answers) counts[answer.status]++;
  return counts;
}
