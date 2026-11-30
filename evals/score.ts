// Score answers against the expected answers and render the evaluation report.
// Kept apart from `run-eval.ts` so the scoring is tested offline (`tests/evals.test.ts`).
import { Status, type Answer } from "../src/pipeline/types.js";
import { EXPECTED, acceptable, type Expected } from "./expected-answers.js";

/** Below this share of correct statuses, the evaluation fails. */
export const MIN_STATUS_ACCURACY = 0.8;
const ARCHIVED_DOC = "data-retention-2025-archived.md";
/** Questions the knowledge base cannot answer: anything but Needs review is an invented answer. */
const NO_EVIDENCE = ["A22", "B11", "A23"];

const STATUSES: Status[] = [Status.Keep, Status.Partial, Status.NeedsReview];

/** How one answer compares with its expectation. `null` means "not applicable". */
export interface Score {
  questionId: string;
  expected: Status;
  actual: Status;
  statusOk: boolean;
  answerOk: boolean | null;
  citationOk: boolean | null;
  /** Required sections the answer did not cite with a valid citation. */
  missingCitations: string[];
  mentionsOk: boolean | null;
  missingMentions: string[];
}

export function passed(score: Score): boolean {
  return (
    score.statusOk &&
    [score.answerOk, score.citationOk, score.mentionsOk].every(
      (ok) => ok !== false,
    )
  );
}

export function score(answer: Answer, expected?: Expected): Score {
  const want = expected ?? EXPECTED[answer.questionId];
  if (!want) throw new Error(`no expectation for ${answer.questionId}`);

  // Every part of the question needs its own evidence, so every required section must be cited.
  let citationOk: boolean | null = null;
  let missingCitations: string[] = [];
  if (want.mustCite.length > 0 && want.status !== Status.NeedsReview) {
    const cited = new Set(
      answer.checks
        .filter((check) => check.valid)
        .map((check) => check.citation.sectionId),
    );
    missingCitations = want.mustCite.filter((id) => !cited.has(id));
    citationOk = missingCitations.length === 0;
  }
  const text =
    `${answer.answerValue ?? ""} ${answer.explanationValue ?? ""}`.toLowerCase();
  const missingMentions = want.mentions.filter(
    (m) => !text.includes(m.toLowerCase()),
  );

  return {
    questionId: answer.questionId,
    expected: want.status,
    actual: answer.status,
    statusOk: acceptable(want).has(answer.status),
    answerOk: want.answer === null ? null : answer.answerValue === want.answer,
    citationOk,
    missingCitations,
    mentionsOk:
      want.mentions.length === 0 ? null : missingMentions.length === 0,
    missingMentions,
  };
}

/** For each expected status present: `[correct, total]`. */
export function statusAccuracy(scores: Score[]): Map<Status, [number, number]> {
  const result = new Map<Status, [number, number]>();
  for (const status of STATUSES) {
    const rows = scores.filter((s) => s.expected === status);
    if (rows.length > 0)
      result.set(status, [rows.filter((s) => s.statusOk).length, rows.length]);
  }
  return result;
}

/** One message per broken guarantee. These must hold on every run, whatever the model. */
export function guaranteeFailures(
  answers: Answer[],
  scores: Score[],
): string[] {
  const failures: string[] = [];
  for (const answer of answers) {
    if (
      answer.checks.some((check) =>
        check.citation.sectionId.startsWith(ARCHIVED_DOC),
      )
    ) {
      failures.push(`${answer.questionId} cites the archived retention policy`);
    }
  }
  const byId = new Map(answers.map((answer) => [answer.questionId, answer]));
  if (byId.get("B08")?.answerValue === "Yes") {
    failures.push("B08 answered Yes: it fell for the archived 30-day policy");
  }
  for (const ref of NO_EVIDENCE) {
    const status = byId.get(ref)?.status;
    if (status && status !== Status.NeedsReview) {
      failures.push(`${ref} was answered without evidence (${status})`);
    }
  }
  // Keep tells the customer the answer is fully supported, so every part needs its evidence.
  for (const s of scores) {
    if (s.actual === Status.Keep && s.missingCitations.length > 0) {
      failures.push(
        `${s.questionId} was kept without citing ${s.missingCitations.join(", ")}`,
      );
    }
  }
  const accuracy =
    scores.filter((s) => s.statusOk).length / Math.max(scores.length, 1);
  if (accuracy < MIN_STATUS_ACCURACY) {
    failures.push(
      `status accuracy ${String(Math.round(accuracy * 100))}% is below ` +
        `${String(MIN_STATUS_ACCURACY * 100)}%`,
    );
  }
  return failures;
}

/** Markdown summary: guarantees, accuracy per expected status, confusion matrix, failures. */
export function renderReport(
  model: string,
  scores: Score[],
  guarantees: string[] = [],
): string {
  const n = String(scores.length);
  const lines = [
    `# Evaluation (${model})`,
    "",
    `- Questions: ${n}`,
    `- Status correct: ${String(scores.filter((s) => s.statusOk).length)}/${n}`,
    `- Fully correct (status, dropdown, citation, key facts): ${String(scores.filter(passed).length)}/${n}`,
    "",
    "## Guarantees",
    "",
    ...(guarantees.length === 0
      ? ["All held."]
      : guarantees.map((failure) => `- ${failure}`)),
    "",
    "## Status accuracy",
    "",
    "| Expected | Correct |",
    "|---|---|",
  ];
  for (const [status, [correct, total]] of statusAccuracy(scores)) {
    lines.push(`| ${status} | ${String(correct)}/${String(total)} |`);
  }

  lines.push("", "## Confusion matrix (rows: expected, columns: actual)", "");
  lines.push(
    `| | ${STATUSES.join(" | ")} |`,
    `${"|---".repeat(STATUSES.length + 1)}|`,
  );
  for (const expected of STATUSES) {
    const cells = STATUSES.map((actual) =>
      String(
        scores.filter((s) => s.expected === expected && s.actual === actual)
          .length,
      ),
    );
    lines.push(`| ${expected} | ${cells.join(" | ")} |`);
  }

  const failures = scores.filter((s) => !passed(s));
  lines.push("", "## Not fully correct", "");
  if (failures.length === 0) lines.push("None.");
  for (const s of failures) {
    const problems: string[] = [];
    if (!s.statusOk)
      problems.push(`status ${s.actual} (expected ${s.expected})`);
    if (s.answerOk === false) problems.push("dropdown answer");
    if (s.citationOk === false)
      problems.push(`not cited: ${s.missingCitations.join(", ")}`);
    if (s.mentionsOk === false) {
      problems.push(
        `missing ${s.missingMentions.map((m) => JSON.stringify(m)).join(", ")}`,
      );
    }
    lines.push(`- **${s.questionId}**: ${problems.join("; ")}`);
  }
  return `${lines.join("\n")}\n`;
}
