/** Drafting with the LLM: the prompt, the reply parsing and the one repair attempt. */
import { beforeAll, describe, expect, test } from "vitest";

import {
  LLMConfigurationError,
  LLMError,
  type LLMClient,
} from "../../src/pipeline/generation/claude-client.js";
import {
  DraftParseError,
  buildPrompt,
  NOT_STATED,
  SYSTEM_PROMPT,
  buildRepairPrompt,
  draftAnswer,
  parseDraft,
} from "../../src/pipeline/generation/draft-answer.js";
import { Coverage, Question } from "../../src/pipeline/types.js";
import type { Bm25Retriever } from "../../src/pipeline/retrieval/retrieve-evidence.js";
import { FakeLLMClient, draftReply } from "./helpers/fakes.js";
import {
  questionById,
  suppliedRetriever,
  suppliedQuestions,
} from "./helpers/fixtures.js";

let retrieveEvidence: Bm25Retriever;
let questions: Map<string, Question>;
beforeAll(async () => {
  [retrieveEvidence, questions] = await Promise.all([
    suppliedRetriever(),
    suppliedQuestions(),
  ]);
});

/** The schema's `properties`, typed loosely enough to inspect in assertions. */
function properties(schema: object): Record<string, Record<string, unknown>> {
  return (schema as { properties: Record<string, Record<string, unknown>> })
    .properties;
}

/** The section IDs the schema allows the model to cite. */
function citableIds(schema: object): unknown {
  const citations = properties(schema)["citations"] as {
    items: { properties: { sectionId: { enum?: string[] } } };
  };
  return citations.items.properties.sectionId.enum;
}

const SSO = Question.parse({
  id: "Q1",
  sheet: "S",
  text: "Is SSO available?",
  answerCell: "C2",
});
const NONE = draftReply("Not stated in the provided documents.", "none");

describe("buildPrompt", () => {
  test("the prompt contains only the retrieved sections", () => {
    const question = questionById(questions, "B08");
    const retrieved = retrieveEvidence(question.text);

    const prompt = buildPrompt(question, retrieved);

    expect(citableIds(prompt.schema)).toEqual(
      retrieved.map((hit) => hit.section.id),
    );
    for (const hit of retrieved)
      expect(prompt.user).toContain(`<section id="${hit.section.id}">`);
    expect(prompt.user.split("<section id=")).toHaveLength(
      retrieved.length + 1,
    );
    // The current policy's Scope section names the archived file; its text must not be sent.
    expect(prompt.user).not.toContain(
      '<section id="data-retention-2025-archived.md',
    );
    expect(prompt.user).not.toContain(
      "within 30 days of subscription termination",
    );
  });

  test("a dropdown prompt constrains the answer and the section IDs", () => {
    const question = questionById(questions, "B10");
    const retrieved = retrieveEvidence(question.text);

    const prompt = buildPrompt(question, retrieved);
    const props = properties(prompt.schema);

    expect(props["answer"]).toEqual({ type: "string", enum: question.options });
    expect(props["citations"]).toMatchObject({
      items: {
        properties: {
          sectionId: { enum: retrieved.map((hit) => hit.section.id) },
        },
      },
    });
    expect(prompt.schema["additionalProperties"]).toBe(false);
    expect(prompt.user).toContain(
      "Answer with exactly one of: Yes, No, Partial, Needs review.",
    );
  });

  test("missing evidence has one answer per layout, allowed by the schema", () => {
    const dropdown = questionById(questions, "B11");
    const freeText = questionById(questions, "A22");

    const dropdownPrompt = buildPrompt(
      dropdown,
      retrieveEvidence(dropdown.text),
    );
    const freeTextPrompt = buildPrompt(
      freeText,
      retrieveEvidence(freeText.text),
    );

    expect(SYSTEM_PROMPT).not.toContain(NOT_STATED);
    expect(dropdownPrompt.user).toContain(
      'do not answer the question, answer "Needs review".',
    );
    expect(dropdownPrompt.user).not.toContain(NOT_STATED);
    expect(properties(dropdownPrompt.schema)["answer"]?.["enum"]).toContain(
      "Needs review",
    );
    expect(freeTextPrompt.user).toContain(
      `do not answer the question, answer "${NOT_STATED}"`,
    );
  });

  test("a dropdown without a Needs review option gets no no-evidence answer", () => {
    const question = Question.parse({
      id: "Q2",
      sheet: "S",
      text: "Is SSO available?",
      answerCell: "C2",
      options: ["Yes", "No"],
    });

    expect(buildPrompt(question, []).user).not.toContain(
      "do not answer the question",
    );
  });

  test("a free-text prompt does not restrict the answer", () => {
    const question = questionById(questions, "A21");

    const prompt = buildPrompt(question, retrieveEvidence(question.text));

    expect(properties(prompt.schema)["answer"]).toEqual({ type: "string" });
    expect(prompt.user).toContain("plain sentences");
  });

  test("a prompt without sections allows no citations", () => {
    const question = Question.parse({
      id: "Q1",
      sheet: "S",
      text: "Unrelated?",
      answerCell: "C2",
    });

    const prompt = buildPrompt(question, []);

    expect(prompt.user).toContain("(no sections found)");
    expect(properties(prompt.schema)["citations"]).toMatchObject({
      maxItems: 0,
    });
  });

  test("the repair prompt keeps the request and explains the problem", () => {
    const question = questionById(questions, "B09");
    const prompt = buildPrompt(question, retrieveEvidence(question.text));

    const repair = buildRepairPrompt(prompt, "Yes!", "reply is not valid JSON");

    expect(repair.user.startsWith(prompt.user)).toBe(true);
    expect(repair.user).toContain("Yes!");
    expect(repair.user).toContain("reply is not valid JSON");
    expect([repair.system, repair.schema]).toEqual([
      prompt.system,
      prompt.schema,
    ]);
  });
});

describe("parseDraft", () => {
  test("accepts a schema reply", () => {
    const reply = draftReply("No", "full", [
      [
        "assurance-and-privacy.md#Certifications",
        "Northstar is not ISO 27001 certified.",
      ],
    ]);

    const draft = parseDraft(reply);

    expect(draft.answer).toBe("No");
    expect(draft.coverage).toBe(Coverage.Full);
    expect(draft.premiseIssue).toBeNull(); // "" becomes null
  });

  test("accepts code-fenced JSON", () => {
    const reply =
      "```json\n" +
      draftReply("Not stated in the provided documents.", "none") +
      "\n```";

    expect(parseDraft(reply).coverage).toBe(Coverage.None);
  });

  test.each([
    ["Yes, they are certified.", /not valid JSON/],
    ["[1, 2]", /must be a JSON object/],
    ["null", /must be a JSON object/],
    [JSON.stringify({ answer: "Yes" }), /coverage: /],
    [draftReply("Yes", "mostly"), /coverage/],
    [
      draftReply("Yes", "full").replace(
        '"premiseIssue"',
        '"status": "Keep", "x',
      ),
      /JSON/,
    ],
    [
      JSON.stringify({
        ...JSON.parse(draftReply("Yes", "full")),
        status: "Keep",
      }),
      /status/,
    ],
  ])("rejects %j", (reply, message) => {
    expect(() => parseDraft(reply)).toThrow(DraftParseError);
    expect(() => parseDraft(reply)).toThrow(message);
  });
});

describe("draftAnswer", () => {
  test("a valid first reply takes one call", async () => {
    const llm = new FakeLLMClient([NONE]);

    const result = await draftAnswer(llm, SSO, [], 5);

    expect(result.draft?.coverage).toBe(Coverage.None);
    expect(result.error).toBeNull();
    expect(result.attempts).toEqual([
      {
        kind: "draft",
        k: 5,
        sectionIds: [],
        model: "fake-model",
        reply: NONE,
        error: null,
      },
    ]);
    expect(llm.calls).toHaveLength(1);
    const prompt = buildPrompt(SSO, []);
    expect(result.promptChars).toBe(prompt.system.length + prompt.user.length);
  });

  test("an invalid reply is repaired once with the error explained", async () => {
    const llm = new FakeLLMClient(["Yes!", NONE]);

    const result = await draftAnswer(llm, SSO, [], 5);

    expect(result.draft).not.toBeNull();
    expect(result.attempts.map((a) => [a.kind, a.error === null])).toEqual([
      ["draft", false],
      ["repair", true],
    ]);
    expect(llm.calls[1]?.prompt).toContain(
      "Your previous reply was not valid:\nYes!",
    );
  });

  test("two invalid replies give no draft", async () => {
    const result = await draftAnswer(
      new FakeLLMClient(["nope", "still nope"]),
      SSO,
      [],
      5,
    );

    expect(result.draft).toBeNull();
    expect(result.error).toBe(
      "The model did not return a valid draft after one repair attempt.",
    );
    expect(result.attempts).toHaveLength(2);
  });

  test("an LLMError gives no draft and is recorded", async () => {
    const llm: LLMClient = {
      model: "fake",
      complete: () => Promise.reject(new LLMError("fake declined the request")),
    };

    const result = await draftAnswer(llm, SSO, [], 10);

    expect(result.error).toBe("Model error: fake declined the request");
    expect(result.attempts).toEqual([
      {
        kind: "draft",
        k: 10,
        sectionIds: [],
        model: null,
        reply: null,
        error: "fake declined the request",
      },
    ]);
  });

  test("a configuration error is not caught", async () => {
    const llm: LLMClient = {
      model: "fake",
      complete: () => Promise.reject(new LLMConfigurationError("bad key")),
    };

    await expect(draftAnswer(llm, SSO, [], 5)).rejects.toThrow(
      LLMConfigurationError,
    );
  });
});
