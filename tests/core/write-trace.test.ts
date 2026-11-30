/** Building and writing `trace.json`. */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect } from "vitest";

import {
  Answer,
  Confidence,
  Coverage,
  KnowledgeBase,
  Question,
  Evidence,
  Status,
} from "../../src/pipeline/types.js";
import {
  questionTrace,
  runTrace,
  writeTrace,
} from "../../src/pipeline/reporting/write-trace.js";
import { test } from "./helpers/fixtures.js";

const PEN_TEST = "assurance-and-privacy.md#Penetration testing";

const question = Question.parse({
  id: "B10",
  sheet: "Supplier review",
  text: "Has an independent penetration test been completed?",
  answerCell: "D19",
  explanationCell: "E19",
});
const section = {
  id: PEN_TEST,
  doc: "assurance-and-privacy.md",
  heading: "Penetration testing",
  text: "The latest test was completed in May 2026.",
  docStatus: "Current",
};
const answer = Answer.parse({
  questionId: "B10",
  sheet: "Supplier review",
  answerCell: "D19",
  status: Status.Partial,
  answerValue: "Partial",
  explanationValue: "Findings status is not stated.",
  coverage: Coverage.Partial,
  confidence: Confidence.Low,
  checks: [
    { citation: { sectionId: PEN_TEST, quote: "May 2026" }, valid: true },
  ],
  flags: ["Check"],
  reviewReason: "Findings status is not stated.",
});
const run = {
  questionnaire: "security-questionnaire.xlsx",
  model: "fake-model",
  k: 5,
  retryK: 10,
  knowledgeBase: KnowledgeBase.parse({
    sections: [section],
    excluded: [{ doc: "old.md", status: "Superseded", replacedBy: "new.md" }],
    warnings: ["w"],
  }),
};

describe("trace", () => {
  test("a question entry records retrieval, attempts, checks and the decision", () => {
    const entry = questionTrace(
      question,
      [Evidence.parse({ section, score: 3.141_592_6 })],
      1234,
      [
        {
          kind: "draft",
          k: 5,
          sectionIds: [PEN_TEST],
          model: "fake-model",
          reply: "{}",
          error: null,
        },
      ],
      answer,
      { retrieve: 2, draft: 4100, decide: 1 },
    );

    expect(entry).toEqual({
      id: "B10",
      sheet: "Supplier review",
      question: question.text,
      answerCell: "D19",
      retrieved: [{ sectionId: PEN_TEST, score: 3.1416 }],
      promptChars: 1234,
      attempts: [
        {
          kind: "draft",
          k: 5,
          sectionIds: [PEN_TEST],
          model: "fake-model",
          reply: "{}",
          error: null,
        },
      ],
      citationChecks: [
        { sectionId: PEN_TEST, quote: "May 2026", valid: true, reason: null },
      ],
      status: "Partial",
      answer: "Partial",
      explanation: "Findings status is not stated.",
      flags: ["Check"],
      reviewReason: "Findings status is not stated.",
      timingsMs: { retrieve: 2, draft: 4100, decide: 1 },
    });
  });

  test("the run trace records the tool, model, retrieval and knowledge base", () => {
    const trace = runTrace(run, [], new Date("2026-11-12T16:00:00.123Z"));

    expect(trace).toEqual({
      tool: "questionnaire-answerer 0.1.0",
      createdAt: "2026-11-12T16:00:00Z",
      questionnaire: "security-questionnaire.xlsx",
      model: "fake-model",
      retrieval: { k: 5, retryK: 10 },
      knowledgeBase: {
        eligibleSections: 1,
        excludedDocuments: [
          { doc: "old.md", status: "Superseded", replacedBy: "new.md" },
        ],
        warnings: ["w"],
      },
      questions: [],
    });
  });

  test("writeTrace writes pretty-printed JSON", async ({ tmpDir }) => {
    const file = path.join(tmpDir, "trace.json");

    await writeTrace(file, runTrace(run, []));

    const text = await readFile(file, "utf8");
    expect(text.endsWith("}\n")).toBe(true);
    expect(text).toContain('\n  "model": "fake-model",\n');
    expect((JSON.parse(text) as { questionnaire: string }).questionnaire).toBe(
      "security-questionnaire.xlsx",
    );
  });
});
