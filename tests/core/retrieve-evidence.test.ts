/** BM25 retrieval over the eligible knowledge base. */
import { beforeAll, describe, expect, test } from "vitest";

import { loadKnowledgeBase } from "../../src/pipeline/ingestion/load-knowledge-base.js";
import { Section } from "../../src/pipeline/types.js";
import {
  DEFAULT_K,
  createBm25Retriever,
  stem,
  tokenize,
  type Bm25Retriever,
} from "../../src/pipeline/retrieval/retrieve-evidence.js";
import { readQuestionnaire } from "../../src/pipeline/workbook/read-questionnaire.js";
import { EXPECTED } from "../../evals/expected-answers.js";
import {
  KNOWLEDGEBASE_DIR,
  SECURITY_WORKBOOK,
  VENDOR_WORKBOOK,
} from "./helpers/fixtures.js";

// Every section a question depends on must be in the default top-k. A23 (cyber insurance) has
// no relevant section and is left out.
const EXPECTED_SECTIONS = Object.fromEntries(
  Object.entries(EXPECTED)
    .filter(([, expected]) => expected.sections.length > 0)
    .map(([ref, expected]) => [ref, expected.sections]),
);

// Reading never writes, so the originals are safe to read here.
const QUESTIONS = new Map(
  [
    ...(await readQuestionnaire(VENDOR_WORKBOOK)),
    ...(await readQuestionnaire(SECURITY_WORKBOOK)),
  ].map((q) => [q.id, q.text]),
);
const question = (ref: string): string => {
  const text = QUESTIONS.get(ref);
  if (text === undefined) throw new Error(`no question ${ref}`);
  return text;
};

const section = (heading: string, text: string) =>
  Section.parse({
    id: `a.md#${heading}`,
    doc: "a.md",
    heading,
    text,
    docStatus: "Current",
  });

let retrieveEvidence: Bm25Retriever;
let sectionCount: number;
beforeAll(async () => {
  const { sections } = await loadKnowledgeBase(KNOWLEDGEBASE_DIR);
  retrieveEvidence = createBm25Retriever(sections);
  sectionCount = sections.length;
});

describe("supplied questionnaires", () => {
  test.each(Object.entries(EXPECTED_SECTIONS))(
    "%s: expected sections are in the default top-k",
    (ref, expected) => {
      const retrieved = retrieveEvidence(question(ref)).map(
        (hit) => hit.section.id,
      );

      expect(retrieved.length).toBeLessThanOrEqual(DEFAULT_K);
      for (const id of expected)
        expect(retrieved, `${ref}: ${id}`).toContain(id);
    },
  );

  test("all 36 questions are covered except A23", () => {
    expect(
      [...QUESTIONS.keys()].filter((ref) => !(ref in EXPECTED_SECTIONS)),
    ).toEqual(["A23"]);
  });

  test.each(["A17", "B08"])(
    "%s: the archived policy is never retrieved",
    (ref) => {
      const hits = retrieveEvidence(question(ref), sectionCount);

      expect(hits[0]?.section.id).toBe("data-retention.md#Termination");
      expect(hits.every((hit) => !hit.section.doc.includes("archived"))).toBe(
        true,
      );
    },
  );

  test.each([
    ["B09", "assurance-and-privacy.md#Certifications"],
    ["B10", "assurance-and-privacy.md#Penetration testing"],
    ["B11", "assurance-and-privacy.md#Privacy"],
  ])("%s ranks %s first", (ref, top) => {
    expect(retrieveEvidence(question(ref))[0]?.section.id).toBe(top);
  });

  test("results are sorted and scored", () => {
    const hits = retrieveEvidence(question("A15"), 10);
    const scores = hits.map((hit) => hit.score);

    expect(scores).toEqual([...scores].sort((a, b) => b - a));
    expect(scores.every((score) => score > 0)).toBe(true);
  });

  test("ranking is deterministic", () => {
    expect(retrieveEvidence(question("B04"))).toEqual(
      retrieveEvidence(question("B04")),
    );
  });

  test("a question with only stopwords returns nothing", () => {
    expect(retrieveEvidence("What is it?")).toEqual([]);
  });
});

describe("index", () => {
  test("only indexed sections can be returned", () => {
    // Three sections: with only two, BM25 Okapi gives a term found in one of them zero weight.
    const sections = [
      section("One", "SCIM provisioning"),
      section("Two", "Backups"),
      section("Three", "Encryption"),
    ];

    const hits = createBm25Retriever(sections)("Is SCIM supported?", 5);

    expect(hits.map((hit) => hit.section.id)).toEqual(["a.md#One"]);
  });

  test("invalid inputs throw", () => {
    expect(() => createBm25Retriever([])).toThrow(/without sections/);
    const one = createBm25Retriever([section("One", "x")]);
    expect(() => one("x", 0)).toThrow(/k must be/);
    expect(() => one("x", 1.5)).toThrow(/k must be/);
  });
});

describe("tokenize", () => {
  test("lowercases, drops stopwords and keeps negations", () => {
    expect(tokenize("Northstar is NOT ISO 27001 certified.")).toEqual([
      "northstar",
      "not",
      "iso",
      "27001",
      "certifi",
    ]);
  });

  test.each([
    ["provisioned", "provisioning"],
    ["processes", "processing"],
    ["drafts", "drafting"],
  ])("stem joins %s and %s", (left, right) => {
    expect(stem(left)).toBe(stem(right));
  });

  test("stem leaves short words and double s alone", () => {
    expect(["sso", "data", "access", "address"].map(stem)).toEqual([
      "sso",
      "data",
      "access",
      "address",
    ]);
  });
});
