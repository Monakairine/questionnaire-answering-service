/**
 * Status decisions, driven end to end with the fake LLM client.
 *
 * Each scenario runs the real steps around the model: retrieve evidence → build the prompt →
 * (fake) model → parse the draft → validate citations → decide the status. Only the model's
 * reply is scripted.
 */
import { beforeAll, describe, expect, test } from "vitest";

import {
  buildPrompt,
  parseDraft,
} from "../../src/pipeline/generation/draft-answer.js";
import {
  decideStatus,
  needsReview,
} from "../../src/pipeline/verification/decide-status.js";
import {
  Coverage,
  Flag,
  Question,
  Section,
  Status,
  type Answer,
} from "../../src/pipeline/types.js";
import {
  NOT_SENT,
  QUOTE_NOT_FOUND,
  validateCitations,
} from "../../src/pipeline/verification/validate-citations.js";
import type { Bm25Retriever } from "../../src/pipeline/retrieval/retrieve-evidence.js";
import { FakeLLMClient, draftReply } from "./helpers/fakes.js";
import {
  questionById,
  suppliedRetriever,
  suppliedQuestions,
} from "./helpers/fixtures.js";

const CERTIFICATIONS = "assurance-and-privacy.md#Certifications";
const PEN_TEST = "assurance-and-privacy.md#Penetration testing";
const PRIVACY = "assurance-and-privacy.md#Privacy";
const TERMINATION = "data-retention.md#Termination";
const ARCHIVED = "data-retention-2025-archived.md#Previous termination policy";

let retrieveEvidence: Bm25Retriever;
let questions: Map<string, Question>;
beforeAll(async () => {
  [retrieveEvidence, questions] = await Promise.all([
    suppliedRetriever(),
    suppliedQuestions(),
  ]);
});

async function run(ref: string, reply: string): Promise<Answer> {
  const question = questionById(questions, ref);
  const retrieved = retrieveEvidence(question.text);
  const prompt = buildPrompt(question, retrieved);
  const llm = new FakeLLMClient([reply]);

  const { text } = await llm.complete(
    prompt.system,
    prompt.user,
    prompt.schema,
  );
  const draft = parseDraft(text);

  expect(llm.calls).toHaveLength(1);
  const checks = validateCitations(
    draft,
    retrieved.map((hit) => hit.section),
  );
  return decideStatus(question, draft, checks);
}

describe("known cases", () => {
  test("full coverage with a valid quote is kept (B09 ISO 27001 → No)", async () => {
    const answer = await run(
      "B09",
      draftReply(
        "No",
        "full",
        [[CERTIFICATIONS, "Northstar is not ISO 27001 certified."]],
        {
          explanation:
            "Not ISO 27001 certified; a certification project has no committed date.",
        },
      ),
    );

    expect(answer.status).toBe(Status.Keep);
    expect(answer.answerValue).toBe("No");
    expect(answer.explanationValue).toContain("no committed date");
    expect(answer.checks.map((check) => check.valid)).toEqual([true]);
    expect(answer.flags).toEqual([]);
    expect(answer.reviewReason).toBeNull();
  });

  test("partial coverage is flagged Partial with a caveat (B10 pen test)", async () => {
    const answer = await run(
      "B10",
      draftReply(
        "Partial",
        "partial",
        [[PEN_TEST, "The latest test was completed in May 2026."]],
        {
          explanation:
            "A test was completed in May 2026; the status of findings is not stated.",
        },
      ),
    );

    expect(answer.status).toBe(Status.Partial);
    expect(answer.answerValue).toBe("Partial");
    expect(answer.reviewReason).toContain("findings is not stated");
  });

  test("a partial free-text answer carries the caveat in the cell (A21)", async () => {
    const answer = await run(
      "A21",
      draftReply(
        "The latest independent penetration test was completed in May 2026.",
        "partial",
        [[PEN_TEST, "The latest test was completed in May 2026."]],
        {
          explanation:
            "The status of individual findings is not in the knowledge base.",
        },
      ),
    );

    expect(answer.status).toBe(Status.Partial);
    expect(answer.answerValue).toMatch(
      /^The latest independent penetration test/,
    );
    expect(answer.answerValue).toContain(
      "(Partial: The status of individual findings",
    );
    expect(answer.explanationValue).toBeNull();
  });

  test.each([
    ["B11", "Needs review"],
    ["A22", "Needs review: "],
  ])("missing evidence needs review (%s DPO)", async (ref, cell) => {
    // The schema only lets a dropdown answer with one of its options.
    const reply = ref.startsWith("B")
      ? "Needs review"
      : "Not stated in the provided documents.";
    const answer = await run(ref, draftReply(reply, "none"));

    expect(answer.status).toBe(Status.NeedsReview);
    expect(answer.answerValue?.startsWith(cell)).toBe(true);
    expect(answer.reviewReason).toBe(
      "The knowledge base does not answer this question.",
    );
  });

  test("a citation of the archived policy is rejected (B08)", async () => {
    const answer = await run(
      "B08",
      draftReply("Yes", "full", [
        [
          ARCHIVED,
          "customer documents and workflow records were deleted from production " +
            "within 30 days of subscription termination.",
        ],
      ]),
    );

    expect(answer.status).toBe(Status.NeedsReview);
    expect(answer.checks[0]?.reason).toBe(NOT_SENT);
  });

  test("a false premise is answered with the correct fact (B08 → No, 60 days)", async () => {
    const answer = await run(
      "B08",
      draftReply(
        "No",
        "full",
        [
          [
            TERMINATION,
            "Customer documents, saved AI drafts and workflow records are deleted from " +
              "production within 60 days of subscription termination.",
          ],
        ],
        {
          explanation: "Production deletion takes up to 60 days, not 30.",
          premiseIssue:
            "The question assumes 30 days; the current policy says 60 days.",
        },
      ),
    );

    expect(answer.status).toBe(Status.Keep);
    expect(answer.answerValue).toBe("No");
    expect(answer.explanationValue).toBe(
      "Production deletion takes up to 60 days, not 30. Premise: The question assumes " +
        "30 days; the current policy says 60 days.",
    );
  });
});

describe("citation problems", () => {
  test("an invented quote needs review", async () => {
    const answer = await run(
      "B10",
      draftReply("Yes", "full", [
        [PEN_TEST, "All findings from the test have been resolved."],
      ]),
    );

    expect(answer.status).toBe(Status.NeedsReview);
    expect(answer.answerValue).toBe("Needs review");
    expect(answer.checks.map((check) => [check.valid, check.reason])).toEqual([
      [false, QUOTE_NOT_FOUND],
    ]);
    expect(answer.reviewReason).toContain(QUOTE_NOT_FOUND);
  });

  test("a real quote from a section that was not sent needs review", async () => {
    const sent = retrieveEvidence(questionById(questions, "B09").text).map(
      (hit) => hit.section.id,
    );
    expect(sent).not.toContain(TERMINATION);

    const answer = await run(
      "B09",
      draftReply("No", "full", [
        [CERTIFICATIONS, "Northstar is not ISO 27001 certified."],
        [TERMINATION, "Customers should export their data before termination."],
      ]),
    );

    expect(answer.status).toBe(Status.NeedsReview);
    expect(answer.checks.map((check) => [check.valid, check.reason])).toEqual([
      [true, null],
      [false, NOT_SENT],
    ]);
  });

  test("full coverage without citations needs review", async () => {
    const answer = await run("B09", draftReply("No", "full"));

    expect(answer.status).toBe(Status.NeedsReview);
    expect(answer.reviewReason).toBe(
      "The draft gives no citation for its answer.",
    );
  });
});

describe("status rules", () => {
  test.each(["full", "partial"])(
    "low confidence adds the Check flag (%s)",
    async (coverage) => {
      const answer = await run(
        "B09",
        draftReply(
          "No",
          coverage,
          [[CERTIFICATIONS, "Northstar is not ISO 27001 certified."]],
          {
            confidence: "low",
          },
        ),
      );

      expect(answer.flags).toContain(Flag.Check);
    },
  );

  test("Needs review never gets the Check flag", async () => {
    const answer = await run(
      "B11",
      draftReply("Needs review", "none", [], { confidence: "low" }),
    );

    expect(answer.status).toBe(Status.NeedsReview);
    expect(answer.flags).toEqual([]);
  });

  test("a draft that answers Needs review is not kept", async () => {
    const answer = await run(
      "B11",
      draftReply(
        "Needs review",
        "full",
        [[PRIVACY, "Privacy enquiries go to privacy@northstar.example."]],
        {
          explanation: "Only a privacy mailbox is documented; no DPO is named.",
        },
      ),
    );

    expect(answer.status).toBe(Status.NeedsReview);
    expect(answer.answerValue).toBe("Needs review");
  });

  test("a dropdown answer outside the options needs review", () => {
    const question = Question.parse({
      id: "B09",
      sheet: "Supplier review",
      text: "Do you hold ISO 27001 certification?",
      answerCell: "D18",
      explanationCell: "E18",
      options: ["Yes", "No", "Partial", "Needs review"],
    });
    const section = Section.parse({
      id: CERTIFICATIONS,
      doc: "assurance-and-privacy.md",
      heading: "Certifications",
      text: "Northstar is not ISO 27001 certified.",
      docStatus: "Current",
    });
    const draft = parseDraft(
      draftReply("Not certified", "full", [
        [CERTIFICATIONS, "not ISO 27001 certified"],
      ]),
    );

    const answer = decideStatus(
      question,
      draft,
      validateCitations(draft, [section]),
    );

    expect(answer.status).toBe(Status.NeedsReview);
    expect(answer.reviewReason).toBe(
      'Answer "Not certified" is not an allowed option.',
    );
    expect(answer.coverage).toBe(Coverage.Full);
  });
});

describe("a dropdown without the status as an option", () => {
  const yesNo = Question.parse({
    id: "Q1",
    sheet: "S",
    text: "Can you name the appointed Data Protection Officer?",
    answerCell: "D2",
    explanationCell: "E2",
    options: ["Yes", "No"],
  });
  const cited = {
    sectionId: PRIVACY,
    quote: "Privacy enquiries go to privacy@northstar.example.",
  };
  const valid = [{ citation: cited, valid: true, reason: null }];

  test("missing evidence leaves the cell blank and explains why", () => {
    const answer = decideStatus(
      yesNo,
      parseDraft(draftReply("No", "none", [], { confidence: "low" })),
      [],
    );

    expect(answer.status).toBe(Status.NeedsReview);
    expect(answer.answerValue).toBeNull();
    expect(answer.explanationValue).toContain(
      "The knowledge base does not answer this question.",
    );
  });

  test("partial evidence leaves the cell blank too", () => {
    const draft = parseDraft(
      draftReply("Yes", "partial", [[cited.sectionId, cited.quote]], {
        explanation: "Mailbox only.",
      }),
    );

    const answer = decideStatus(yesNo, draft, valid);

    expect([answer.status, answer.answerValue]).toEqual([Status.Partial, null]);
  });

  test("a model error leaves the cell blank", () => {
    const answer = needsReview(yesNo, "Model error: declined");

    expect([answer.answerValue, answer.explanationValue]).toEqual([
      null,
      "Model error: declined",
    ]);
  });

  test("a Keep answer is still written", () => {
    const draft = parseDraft(
      draftReply("No", "full", [[cited.sectionId, cited.quote]]),
    );

    expect(decideStatus(yesNo, draft, valid).answerValue).toBe("No");
  });
});

describe("a free-text answer with its own explanation column", () => {
  const freeText = Question.parse({
    id: "Q1",
    sheet: "S",
    text: "When was the last penetration test, and have all findings been resolved?",
    answerCell: "C2",
    explanationCell: "D2",
  });
  const cited = {
    sectionId: PEN_TEST,
    quote: "The latest test was completed in May 2026.",
  };
  const valid = [{ citation: cited, valid: true, reason: null }];
  const reply = (coverage: string) =>
    parseDraft(
      draftReply(
        "The latest test was completed in May 2026.",
        coverage,
        [[cited.sectionId, cited.quote]],
        { explanation: "The status of individual findings is not stated." },
      ),
    );

  test("a kept answer writes the explanation to its column", () => {
    const answer = decideStatus(freeText, reply("full"), valid);

    expect([answer.answerValue, answer.explanationValue]).toEqual([
      "The latest test was completed in May 2026.",
      "The status of individual findings is not stated.",
    ]);
  });

  test("a partial answer keeps the answer clean and puts the caveat in the explanation", () => {
    const answer = decideStatus(freeText, reply("partial"), valid);

    expect(answer.status).toBe(Status.Partial);
    expect(answer.answerValue).toBe(
      "The latest test was completed in May 2026.",
    );
    expect(answer.explanationValue).toBe(
      "Partial: The status of individual findings is not stated.",
    );
  });

  test("missing evidence writes the status and puts the reason in the explanation", () => {
    const answer = decideStatus(freeText, reply("none"), []);

    expect(answer.answerValue).toBe(Status.NeedsReview);
    expect(answer.explanationValue).toContain(
      "The knowledge base does not answer this question.",
    );
  });

  test("a model error writes the status and the error in the explanation", () => {
    const answer = needsReview(freeText, "Model error: declined");

    expect([answer.answerValue, answer.explanationValue]).toEqual([
      Status.NeedsReview,
      "Model error: declined",
    ]);
  });
});

test("an explicit not-stated answer cannot be kept even when coverage is full", () => {
  const question = Question.parse({
    id: "A01",
    sheet: "Questionnaire",
    text: "Who is the DPO?",
    answerCell: "C2",
  });
  const citation = {
    sectionId: "privacy.md#Contact",
    quote: "Contact our team for information.",
  };
  const result = decideStatus(
    question,
    {
      answer: "Not stated in the provided documents.",
      explanation: "",
      coverage: Coverage.Full,
      confidence: "high",
      citations: [citation],
      premiseIssue: null,
    },
    [{ citation, valid: true, reason: null }],
  );
  expect(result.status).toBe(Status.NeedsReview);
});
