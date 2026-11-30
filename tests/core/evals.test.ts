/** Offline checks on the expected answers and on the scoring used by `npm run eval`. */
import { beforeAll, describe, expect, test } from "vitest";

import {
  AI_PROVIDER,
  AI_TRAINING,
  EXPECTED,
  HOSTING,
  TERMINATION,
} from "../../evals/expected-answers.js";
import {
  guaranteeFailures,
  renderReport,
  score,
  statusAccuracy,
} from "../../evals/score.js";
import { loadKnowledgeBase } from "../../src/pipeline/ingestion/load-knowledge-base.js";
import {
  Answer,
  Confidence,
  Coverage,
  Status,
  type Question,
} from "../../src/pipeline/types.js";
import { KNOWLEDGEBASE_DIR, suppliedQuestions } from "./helpers/fixtures.js";

let questions: Map<string, Question>;
beforeAll(async () => {
  questions = await suppliedQuestions();
});

describe("expected answers", () => {
  test("every question has exactly one expectation", () => {
    expect(Object.keys(EXPECTED).sort()).toEqual([...questions.keys()].sort());
    expect(Object.keys(EXPECTED)).toHaveLength(36);
  });

  test("expected sections exist and are current", async () => {
    const eligible = new Set(
      (await loadKnowledgeBase(KNOWLEDGEBASE_DIR)).sections.map((s) => s.id),
    );

    for (const [ref, expected] of Object.entries(EXPECTED)) {
      for (const id of expected.sections)
        expect(eligible.has(id), `${ref}: ${id}`).toBe(true);
    }
  });

  test("dropdown answers are allowed options", () => {
    for (const [ref, expected] of Object.entries(EXPECTED)) {
      const options = questions.get(ref)?.options ?? null;
      expect(expected.answer !== null, ref).toBe(options !== null);
      if (options) expect(options, ref).toContain(expected.answer);
    }
  });

  test("required citations are among the sections retrieval must send", () => {
    for (const [ref, expected] of Object.entries(EXPECTED)) {
      for (const id of expected.mustCite)
        expect(expected.sections, `${ref}: ${id}`).toContain(id);
    }
  });

  test("the expected statuses cover the traps", () => {
    expect(EXPECTED["B08"]?.answer).toBe("No");
    expect(EXPECTED["A17"]?.mentions).toEqual(["60 days", "35 days"]);
    expect(["A21", "B10"].map((r) => EXPECTED[r]?.status)).toEqual([
      Status.Partial,
      Status.Partial,
    ]);
    expect(["A22", "B11", "A23"].map((r) => EXPECTED[r]?.status)).toEqual([
      Status.NeedsReview,
      Status.NeedsReview,
      Status.NeedsReview,
    ]);
  });
});

function answer(
  ref: string,
  status: Status,
  value: string,
  cited: string | string[] = [],
): Answer {
  return Answer.parse({
    questionId: ref,
    sheet: "Questionnaire",
    answerCell: "C2",
    status,
    answerValue: value,
    explanationValue:
      "Production deletion within 60 days; backups within 35 days.",
    coverage: Coverage.Full,
    confidence: Confidence.High,
    checks: [cited].flat().map((sectionId) => ({
      citation: { sectionId, quote: "q" },
      valid: true,
    })),
    reviewReason: status === Status.Keep ? null : "reason",
  });
}

describe("scoring", () => {
  test("a correct answer passes", () => {
    const result = score(answer("B08", Status.Keep, "No", TERMINATION));

    expect([result.answerOk, result.citationOk, result.mentionsOk]).toEqual([
      true,
      true,
      null,
    ]);
  });

  test("a wrong answer, a missing citation and missing facts are flagged", () => {
    const wrong = score(answer("B08", Status.Keep, "Yes"));
    const vague = score(
      Answer.parse({
        questionId: "A17",
        sheet: "Questionnaire",
        answerCell: "C18",
        status: Status.Keep,
        answerValue: "Data is deleted after termination.",
        coverage: Coverage.Full,
        confidence: Confidence.High,
      }),
    );

    expect([wrong.answerOk, wrong.citationOk]).toEqual([false, false]);
    expect(vague.missingMentions).toEqual(["60 days", "35 days"]);
    expect(vague.mentionsOk).toBe(false);
  });

  test("a multi-part answer must cite the evidence for every part (B04)", () => {
    const hostingOnly = score(answer("B04", Status.Keep, "Yes", HOSTING));
    const both = score(
      answer("B04", Status.Keep, "Yes", [HOSTING, AI_PROVIDER]),
    );

    expect([hostingOnly.citationOk, hostingOnly.missingCitations]).toEqual([
      false,
      [AI_PROVIDER],
    ]);
    expect([both.citationOk, both.missingCitations]).toEqual([true, []]);
    expect(renderReport("fake-model", [hostingOnly])).toContain(
      `not cited: ${AI_PROVIDER}`,
    );
  });

  test("a section that only needs to be retrieved does not have to be cited (A15)", () => {
    const answerText = "No; Northstar stores saved drafts as customer content.";

    expect(
      score(answer("A15", Status.Keep, answerText, AI_TRAINING)).citationOk,
    ).toBe(true);
  });

  test("an alternative status is accepted", () => {
    expect(
      score(
        answer("A24", Status.Partial, "Target 99.9%; credits per agreement."),
      ).statusOk,
    ).toBe(true);
  });

  test("the report summarises accuracy and failures", () => {
    const scores = [
      score(answer("B08", Status.Keep, "No", TERMINATION)),
      score(answer("B11", Status.Keep, "Yes")),
    ];

    expect([...statusAccuracy(scores)]).toEqual([
      [Status.Keep, [1, 1]],
      [Status.NeedsReview, [0, 1]],
    ]);
    const report = renderReport("fake-model", scores);
    expect(report).toContain("- Status correct: 1/2");
    expect(report).toContain("| Needs review | 0/1 |");
    expect(report).toContain(
      "**B11**: status Keep (expected Needs review); dropdown answer",
    );
  });
});

describe("guarantees", () => {
  const archived =
    "data-retention-2025-archived.md#Previous termination policy";

  test("a run that respects them reports none", () => {
    const answers = [
      answer("B08", Status.Keep, "No", TERMINATION),
      answer("B11", Status.NeedsReview, "Needs review"),
    ];

    expect(
      guaranteeFailures(
        answers,
        answers.map((a) => score(a)),
      ),
    ).toEqual([]);
  });

  test("a Keep answer missing a required citation breaks a guarantee (B04)", () => {
    const hostingOnly = answer("B04", Status.Keep, "Yes", HOSTING);
    const both = answer("B04", Status.Keep, "Yes", [HOSTING, AI_PROVIDER]);
    const flagged = answer("B04", Status.Partial, "Partial", HOSTING);

    expect(guaranteeFailures([hostingOnly], [score(hostingOnly)])).toEqual([
      `B04 was kept without citing ${AI_PROVIDER}`,
    ]);
    expect(guaranteeFailures([both], [score(both)])).toEqual([]);
    // Flagged for review, the gap is shown to the reviewer: a scoring miss, not a broken promise.
    expect(guaranteeFailures([flagged], [score(flagged)])).not.toContain(
      `B04 was kept without citing ${AI_PROVIDER}`,
    );
  });

  test("each broken guarantee is reported", () => {
    const answers = [
      answer("B08", Status.Keep, "Yes", archived),
      answer("B11", Status.Keep, "Yes"),
    ];

    const failures = guaranteeFailures(
      answers,
      answers.map((a) => score(a)),
    );

    expect(failures).toEqual([
      "B08 cites the archived retention policy",
      "B08 answered Yes: it fell for the archived 30-day policy",
      "B11 was answered without evidence (Keep)",
      `B08 was kept without citing ${TERMINATION}`,
      "status accuracy 50% is below 80%",
    ]);
    expect(renderReport("fake-model", [], failures)).toContain(
      "## Guarantees\n\n- B08 cites the archived retention policy\n",
    );
  });
});
