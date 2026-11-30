/** Validation behaviour of the shared types. */
import { describe, expect, test } from "vitest";

import {
  Answer,
  CitationCheck,
  Citation,
  Confidence,
  Coverage,
  Draft,
  ExcludedDocument,
  Flag,
  KnowledgeBase,
  Question,
  Evidence,
  Section,
  Status,
} from "../../src/pipeline/types.js";

const PEN_TEST_ID = "assurance-and-privacy.md#Penetration testing";
const DROPDOWN = ["Yes", "No", "Partial", "Needs review"];

function draftJson(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    answer: "Partial",
    explanation: "Pen test completed May 2026; findings status not stated.",
    coverage: "partial",
    confidence: "high",
    citations: [
      {
        sectionId: PEN_TEST_ID,
        quote: "The latest test was completed in May 2026.",
      },
    ],
    premiseIssue: null,
    ...overrides,
  });
}

function parseDraft(json: string) {
  return Draft.safeParse(JSON.parse(json));
}

describe("Draft", () => {
  test("parses LLM JSON", () => {
    const draft = Draft.parse(JSON.parse(draftJson()));

    expect(draft.coverage).toBe(Coverage.Partial);
    expect(draft.confidence).toBe(Confidence.High);
    expect(draft.citations).toEqual([
      {
        sectionId: PEN_TEST_ID,
        quote: "The latest test was completed in May 2026.",
      },
    ]);
  });

  test("fills defaults for optional fields", () => {
    const draft = Draft.parse({
      answer: "No",
      coverage: "none",
      confidence: "low",
    });

    expect(draft).toEqual({
      answer: "No",
      explanation: "",
      coverage: "none",
      confidence: "low",
      citations: [],
      premiseIssue: null,
    });
  });

  test.each(["coverage", "confidence"])(
    "rejects an unknown %s value",
    (field) => {
      expect(parseDraft(draftJson({ [field]: "mostly" })).success).toBe(false);
    },
  );

  test("rejects unexpected fields", () => {
    expect(parseDraft(draftJson({ status: "Keep" })).success).toBe(false);
  });

  test("rejects a snake_case citation key", () => {
    const citations = [{ section_id: PEN_TEST_ID, quote: "May 2026" }];
    expect(parseDraft(draftJson({ citations })).success).toBe(false);
  });

  test("rejects missing coverage", () => {
    const payload = JSON.parse(draftJson()) as Record<string, unknown>;
    delete payload["coverage"];

    expect(Draft.safeParse(payload).success).toBe(false);
  });

  test("rejects a blank answer", () => {
    expect(parseDraft(draftJson({ answer: "   " })).success).toBe(false);
  });
});

describe("Citation", () => {
  test.each([
    "",
    "assurance-and-privacy.md",
    "Penetration testing",
    "notes.txt#Heading",
    "a.md#b#c",
    " a.md#Heading",
  ])("rejects malformed section id %j", (sectionId) => {
    expect(Citation.safeParse({ sectionId, quote: "text" }).success).toBe(
      false,
    );
  });

  test("rejects an empty quote", () => {
    expect(
      Citation.safeParse({ sectionId: PEN_TEST_ID, quote: "  " }).success,
    ).toBe(false);
  });
});

describe("Section", () => {
  test("id must match doc and heading", () => {
    const section = Section.parse({
      id: PEN_TEST_ID,
      doc: "assurance-and-privacy.md",
      heading: "Penetration testing",
      text: "An independent firm performs a penetration test annually.",
      docStatus: "Current",
    });
    expect(section.effective).toBeNull();

    const mismatched = Section.safeParse({
      id: "assurance-and-privacy.md#Privacy",
      doc: "assurance-and-privacy.md",
      heading: "Penetration testing",
      text: "",
      docStatus: "Current",
    });
    expect(mismatched.success).toBe(false);
  });
});

describe("knowledge base models", () => {
  const section = {
    id: PEN_TEST_ID,
    doc: "assurance-and-privacy.md",
    heading: "Penetration testing",
    text: "",
    docStatus: "Current",
  };

  test("defaults: no title, nothing excluded, no warnings", () => {
    const kb = KnowledgeBase.parse({ sections: [section] });

    expect(kb.sections[0]?.docTitle).toBeNull();
    expect([kb.excluded, kb.warnings]).toEqual([[], []]);
    expect(
      ExcludedDocument.parse({ doc: "a.md", status: "Draft" }).replacedBy,
    ).toBeNull();
  });

  test.each([Number.NaN, Number.POSITIVE_INFINITY])(
    "a retrieved score of %s is rejected",
    (score) => {
      expect(Evidence.safeParse({ section, score }).success).toBe(false);
    },
  );
});

describe("Question", () => {
  test("supports both layouts", () => {
    const freeText = Question.parse({
      id: "A21",
      sheet: "Questionnaire",
      text: "When was the last pen test?",
      answerCell: "C23",
    });
    const dropdown = Question.parse({
      id: "B10",
      sheet: "Supplier review",
      text: "Has an independent penetration test been completed?",
      answerCell: "D19",
      explanationCell: "E19",
      options: DROPDOWN,
    });

    expect(freeText.explanationCell).toBeNull();
    expect(freeText.options).toBeNull();
    expect(dropdown.options).toEqual(DROPDOWN);
  });

  test.each(["19", "d19", "D0", "D 19", "Supplier review!D19"])(
    "rejects malformed cell reference %j",
    (answerCell) => {
      const result = Question.safeParse({
        id: "B10",
        sheet: "Supplier review",
        text: "Q?",
        answerCell,
      });
      expect(result.success).toBe(false);
    },
  );
});

describe("CitationCheck", () => {
  test("an invalid check requires a reason", () => {
    const citation = {
      sectionId: PEN_TEST_ID,
      quote: "All findings are resolved.",
    };

    expect(CitationCheck.safeParse({ citation, valid: false }).success).toBe(
      false,
    );
    expect(
      CitationCheck.safeParse({ citation, valid: false, reason: " " }).success,
    ).toBe(false);
    const check = CitationCheck.parse({
      citation,
      valid: false,
      reason: "quote not found",
    });
    expect(check.reason).toBe("quote not found");
  });

  test("a valid check needs no reason", () => {
    const citation = { sectionId: PEN_TEST_ID, quote: "May 2026" };

    expect(CitationCheck.parse({ citation, valid: true }).reason).toBeNull();
  });
});

describe("Answer", () => {
  const common = {
    questionId: "B11",
    sheet: "Supplier review",
    answerCell: "D20",
    answerValue: "Needs review",
    coverage: Coverage.None,
    confidence: Confidence.Low,
  };

  test("a flagged answer requires a review reason", () => {
    expect(
      Answer.safeParse({ ...common, status: Status.NeedsReview }).success,
    ).toBe(false);
    expect(
      Answer.safeParse({ ...common, status: Status.Partial }).success,
    ).toBe(false);

    const answer = Answer.parse({
      ...common,
      status: Status.NeedsReview,
      reviewReason: "The knowledge base does not name a DPO.",
      flags: [Flag.Check, Flag.Check],
    });
    expect(answer.flags).toEqual([Flag.Check]);
  });

  test("only flagged answers may leave the answer cell blank", () => {
    const keep = {
      ...common,
      answerValue: null,
      coverage: Coverage.Full,
      status: Status.Keep,
    };
    const flagged = {
      ...keep,
      status: Status.NeedsReview,
      reviewReason: "No DPO is named.",
    };

    expect(Answer.safeParse(keep).success).toBe(false);
    expect(Answer.parse(flagged).answerValue).toBeNull();
  });

  test("a Keep answer needs no review reason", () => {
    const answer = Answer.parse({
      ...common,
      answerValue: "No",
      coverage: Coverage.Full,
      status: Status.Keep,
    });

    expect(answer.reviewReason).toBeNull();
    expect(answer.flags).toEqual([]);
  });

  test("rejects an unknown status", () => {
    expect(
      Answer.safeParse({ ...common, status: "Maybe", reviewReason: "x" })
        .success,
    ).toBe(false);
  });
});

test("flagged statuses are valid dropdown values", () => {
  expect(DROPDOWN).toContain(Status.Partial);
  expect(DROPDOWN).toContain(Status.NeedsReview);
});
