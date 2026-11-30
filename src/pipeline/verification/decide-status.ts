// The status is decided here, in code; the LLM's own view of the status is never used.
// The checks in `statusAndReason` run in order, and the first one that applies decides.
import {
  Answer,
  Confidence,
  Coverage,
  Flag,
  Status,
  type CitationCheck,
  type Draft,
  type Question,
} from "../types.js";

export function decideStatus(
  question: Question,
  draft: Draft,
  checks: CitationCheck[],
): Answer {
  const [status, reason] = statusAndReason(question, draft, checks);
  const flags =
    status !== Status.NeedsReview && draft.confidence === Confidence.Low
      ? [Flag.Check]
      : [];
  const [answerValue, explanationValue] = cellValues(
    question,
    draft,
    status,
    reason,
  );

  return Answer.parse({
    questionId: question.id,
    sheet: question.sheet,
    answerCell: question.answerCell,
    status,
    answerValue,
    explanationValue,
    coverage: draft.coverage,
    confidence: draft.confidence,
    checks,
    flags,
    reviewReason: reason,
  });
}

/** The answer for a question that never got a usable draft (model error, invalid reply). */
export function needsReview(question: Question, reason: string): Answer {
  const [answerValue, explanationValue] = statusCellValues(
    question,
    Status.NeedsReview,
    reason,
  );
  return Answer.parse({
    questionId: question.id,
    sheet: question.sheet,
    answerCell: question.answerCell,
    status: Status.NeedsReview,
    answerValue,
    explanationValue,
    coverage: Coverage.None,
    confidence: Confidence.Low,
    reviewReason: reason,
  });
}

function statusAndReason(
  question: Question,
  draft: Draft,
  checks: CitationCheck[],
): [Status, string | null] {
  if (draft.coverage === Coverage.None) {
    return [
      Status.NeedsReview,
      "The knowledge base does not answer this question.",
    ];
  }
  if (checks.length === 0) {
    return [Status.NeedsReview, "The draft gives no citation for its answer."];
  }
  const invalid = checks.filter((check) => !check.valid);
  if (invalid.length > 0) {
    const details = invalid
      .map(
        (check) => `${check.citation.sectionId}: ${check.reason ?? "invalid"}`,
      )
      .join("; ");
    return [Status.NeedsReview, `Citation check failed (${details}).`];
  }
  if (question.options?.length && !question.options.includes(draft.answer)) {
    return [
      Status.NeedsReview,
      `Answer ${JSON.stringify(draft.answer)} is not an allowed option.`,
    ];
  }
  if (draft.answer === Status.NeedsReview) {
    return [
      Status.NeedsReview,
      draft.explanation || "The draft itself asks for review.",
    ];
  }
  if (draft.answer.trim() === "Not stated in the provided documents.") {
    return [
      Status.NeedsReview,
      "The draft says the knowledge base does not answer this.",
    ];
  }
  if (draft.coverage === Coverage.Partial || draft.answer === Status.Partial) {
    return [
      Status.Partial,
      draft.explanation ||
        "The knowledge base answers only part of this question.",
    ];
  }
  return [Status.Keep, null];
}

/** `[answer cell, explanation cell]` values for the question's layout. */
function cellValues(
  question: Question,
  draft: Draft,
  status: Status,
  reason: string | null,
): [string | null, string | null] {
  const explanation = draft.premiseIssue
    ? `${draft.explanation} Premise: ${draft.premiseIssue}`.trim()
    : draft.explanation;

  if (status === Status.Keep) {
    return [draft.answer, question.explanationCell ? explanation : null];
  }
  if (status === Status.Partial && question.options === null) {
    // A free-text answer is still worth writing; the caveat goes wherever the layout has room.
    const caveat = explanation || (reason ?? "");
    return question.explanationCell
      ? [draft.answer, `Partial: ${caveat}`]
      : [`${draft.answer} (Partial: ${caveat})`, null];
  }
  if (status === Status.Partial)
    return statusCellValues(question, status, explanation.trim());
  // Without an explanation column the reason shares the answer cell, so it stays short.
  const note = question.explanationCell
    ? `${reason ?? ""} ${explanation}`
    : (reason ?? "");
  return statusCellValues(question, status, note.trim());
}

/**
 * Cells for an answer that shows its status instead of the draft: the status in the answer cell
 * and `note` in the explanation cell, or both in the answer cell when the layout has no
 * explanation column.
 */
function statusCellValues(
  question: Question,
  status: Status,
  note: string,
): [string | null, string | null] {
  if (question.options !== null) {
    return [
      dropdownStatus(question, status),
      question.explanationCell ? note : null,
    ];
  }
  return question.explanationCell
    ? [status, note]
    : [`${status}: ${note}`, null];
}

// A dropdown cell may only hold one of its options. When the status label is not one of them,
// the cell is left as it is and the `Answer review` sheet carries the status.
function dropdownStatus(question: Question, status: Status): string | null {
  return question.options?.includes(status) ? status : null;
}
