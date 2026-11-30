/**
 * Shared test fixtures. Tests only ever touch copies of the supplied workbooks,
 * made in a fresh temp dir per test and removed afterwards.
 */
import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test as base } from "vitest";

import { loadKnowledgeBase } from "../../../src/pipeline/ingestion/load-knowledge-base.js";
import type { Question } from "../../../src/pipeline/types.js";
import {
  createBm25Retriever,
  type Bm25Retriever,
} from "../../../src/pipeline/retrieval/retrieve-evidence.js";
import { readQuestionnaire } from "../../../src/pipeline/workbook/read-questionnaire.js";

export const REPO_ROOT = path.resolve(import.meta.dirname, "../../..");
export const KNOWLEDGEBASE_DIR = path.join(REPO_ROOT, "knowledgebase");
export const SECURITY_WORKBOOK = path.join(
  REPO_ROOT,
  "questionnaires",
  "security-questionnaire.xlsx",
);
export const VENDOR_WORKBOOK = path.join(
  REPO_ROOT,
  "questionnaires",
  "vendor-questionnaire.xlsx",
);

interface Fixtures {
  /** A fresh temp dir, removed after the test. */
  tmpDir: string;
  /** Copy of the dropdown layout with cover sheet, sections and explanation column. */
  securityWorkbook: string;
  /** Copy of the free-text layout (ID | Question | Answer). */
  vendorWorkbook: string;
  knowledgebaseDir: string;
}

async function copyInto(dir: string, source: string): Promise<string> {
  const target = path.join(dir, path.basename(source));
  await copyFile(source, target);
  return target;
}

export const test = base.extend<Fixtures>({
  // Vitest reads fixture dependencies from the destructured first argument.
  // eslint-disable-next-line no-empty-pattern
  tmpDir: async ({}, use) => {
    const dir = await mkdtemp(path.join(tmpdir(), "questionnaire-answerer-"));
    await use(dir);
    await rm(dir, { recursive: true, force: true });
  },
  securityWorkbook: async ({ tmpDir }, use) => {
    await use(await copyInto(tmpDir, SECURITY_WORKBOOK));
  },
  vendorWorkbook: async ({ tmpDir }, use) => {
    await use(await copyInto(tmpDir, VENDOR_WORKBOOK));
  },
  knowledgebaseDir: KNOWLEDGEBASE_DIR,
});

/** Every question in both supplied workbooks, by ID. Reading never writes the originals. */
export async function suppliedQuestions(): Promise<Map<string, Question>> {
  const questions = [
    ...(await readQuestionnaire(VENDOR_WORKBOOK)),
    ...(await readQuestionnaire(SECURITY_WORKBOOK)),
  ];
  return new Map(questions.map((question) => [question.id, question]));
}

/** BM25 retriever over the Current sections of the supplied knowledge base. */
export async function suppliedRetriever(): Promise<Bm25Retriever> {
  return createBm25Retriever(
    (await loadKnowledgeBase(KNOWLEDGEBASE_DIR)).sections,
  );
}

/** Look up a question, failing loudly on a typo in a test. */
export function questionById(
  questions: Map<string, Question>,
  ref: string,
): Question {
  const question = questions.get(ref);
  if (!question) throw new Error(`no question ${ref}`);
  return question;
}
