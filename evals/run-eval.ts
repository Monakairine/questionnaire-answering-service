#!/usr/bin/env node
// Answers all 36 questions with the real Claude API and writes output/eval/report.md. Costs credits.
// Exit codes: 0 all guarantees held, 1 a guarantee broke, 2 no usable credentials or model.
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import dotenv from "dotenv";

import {
  processQuestion,
  type QuestionResult,
} from "../src/pipeline/pipeline.js";
import {
  ClaudeClient,
  LLMConfigurationError,
} from "../src/pipeline/generation/claude-client.js";
import { loadKnowledgeBase } from "../src/pipeline/ingestion/load-knowledge-base.js";
import { readQuestionnaire } from "../src/pipeline/workbook/read-questionnaire.js";
import { createBm25Retriever } from "../src/pipeline/retrieval/retrieve-evidence.js";
import { guaranteeFailures, renderReport, score } from "./score.js";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const QUESTIONNAIRES = [
  "vendor-questionnaire.xlsx",
  "security-questionnaire.xlsx",
];
const OUT_DIR = path.join(REPO_ROOT, "output", "eval");

export async function main(): Promise<number> {
  // Credentials: ANTHROPIC_API_KEY (environment or .env) or an `ant auth login` profile.
  dotenv.config({ path: path.join(REPO_ROOT, ".env"), quiet: true });
  const llm = new ClaudeClient();
  const knowledgeBase = await loadKnowledgeBase(
    path.join(REPO_ROOT, "knowledgebase"),
  );
  const retrieveEvidence = createBm25Retriever(knowledgeBase.sections);
  const questions = (
    await Promise.all(
      QUESTIONNAIRES.map((file) =>
        readQuestionnaire(path.join(REPO_ROOT, "questionnaires", file)),
      ),
    )
  ).flat();

  console.log(
    `Evaluating ${String(questions.length)} questions with ${llm.model}`,
  );
  const results: QuestionResult[] = [];
  try {
    for (const question of questions) {
      const result = await processQuestion(question, retrieveEvidence, llm);
      console.log(`  ${question.id}: ${result.answer.status}`);
      results.push(result);
    }
  } catch (error) {
    if (!(error instanceof LLMConfigurationError)) throw error;
    console.error(`error: ${error.message}`);
    return 2;
  }

  const answers = results.map(({ answer }) => answer);
  const scores = answers.map((answer) => score(answer));
  const failures = guaranteeFailures(answers, scores);
  const report = renderReport(llm.model, scores, failures);

  await mkdir(OUT_DIR, { recursive: true });
  await writeFile(path.join(OUT_DIR, "report.md"), report, "utf8");
  await writeFile(
    path.join(OUT_DIR, "results.json"),
    `${JSON.stringify(
      results.map(({ trace }) => trace),
      null,
      2,
    )}\n`,
    "utf8",
  );
  console.log(`\n${report}\nreport:  ${path.join(OUT_DIR, "report.md")}`);
  return failures.length === 0 ? 0 : 1;
}

if (import.meta.main) process.exitCode = await main();
