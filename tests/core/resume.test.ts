import { readFile } from "node:fs/promises";
import type { RunTrace } from "../../src/pipeline/reporting/write-trace.js";
import { expect } from "vitest";
import {
  runPrepared,
  type QuestionResult,
} from "../../src/pipeline/pipeline.js";
import { loadKnowledgeBase } from "../../src/pipeline/ingestion/load-knowledge-base.js";
import { createBm25Retriever } from "../../src/pipeline/retrieval/retrieve-evidence.js";
import { QuestionRoutedFakeLLMClient, draftReply } from "./helpers/fakes.js";
import { test, KNOWLEDGEBASE_DIR } from "./helpers/fixtures.js";

const NONE = draftReply("Not stated in the provided documents.", "none");

test("resumes after a checkpoint without calling the model again for completed questions", async ({
  securityWorkbook,
  tmpDir,
}) => {
  const knowledgeBase = await loadKnowledgeBase(KNOWLEDGEBASE_DIR);
  const retrieveEvidence = createBm25Retriever(knowledgeBase.sections);
  const saved: QuestionResult[] = [];
  const first = new QuestionRoutedFakeLLMClient({}, NONE);
  const input = {
    questionnaire: securityWorkbook,
    knowledgeBase,
    retrieveEvidence,
    outDir: tmpDir,
    knowledgeVersion: "snapshot-a",
  };
  await expect(
    runPrepared({
      ...input,
      llm: first,
      onResult: (position, result) => {
        expect(position).toBe(saved.length);
        if (position === 1) throw new Error("database unavailable");
        saved.push(result);
      },
    }),
  ).rejects.toThrow("database unavailable");
  expect(saved).toHaveLength(1);

  const resumed = new QuestionRoutedFakeLLMClient({}, NONE);
  const positions: number[] = [];
  const result = await runPrepared({
    ...input,
    llm: resumed,
    saved,
    onResult: (position) => {
      positions.push(position);
    },
  });
  expect(resumed.callsFor("B01")).toHaveLength(0);
  expect(result.answers).toHaveLength(12);
  expect(positions).toEqual(Array.from({ length: 11 }, (_, i) => i + 1));
  expect(
    (JSON.parse(await readFile(result.traceFile, "utf8")) as RunTrace)
      .knowledgeBase.version,
  ).toBe("snapshot-a");
});

test("rejects a saved result from a different workbook before calling the model", async ({
  securityWorkbook,
  vendorWorkbook,
  tmpDir,
}) => {
  const knowledgeBase = await loadKnowledgeBase(KNOWLEDGEBASE_DIR);
  const retrieveEvidence = createBm25Retriever(knowledgeBase.sections);
  const saved: QuestionResult[] = [];
  await expect(
    runPrepared({
      questionnaire: securityWorkbook,
      knowledgeBase,
      retrieveEvidence,
      outDir: tmpDir,
      llm: new QuestionRoutedFakeLLMClient({}, NONE),
      onResult: (_, result) => {
        saved.push(result);
        throw new Error("stop");
      },
    }),
  ).rejects.toThrow("stop");
  const llm = new QuestionRoutedFakeLLMClient({}, NONE);
  await expect(
    runPrepared({
      questionnaire: vendorWorkbook,
      knowledgeBase,
      retrieveEvidence,
      outDir: tmpDir,
      llm,
      saved,
    }),
  ).rejects.toThrow("does not match");
  expect(llm.calls).toHaveLength(0);
});
