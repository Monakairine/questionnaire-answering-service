/** Loading the knowledge base: eligibility, metadata and section splitting. */
import { describe, expect } from "vitest";

import {
  loadKnowledgeBase,
  parseDocument,
  selectEligible,
} from "../../src/pipeline/ingestion/load-knowledge-base.js";
import { test } from "./helpers/fixtures.js";

const ARCHIVED = "data-retention-2025-archived.md";

describe("supplied knowledge base", () => {
  test("archived policy is excluded and recorded", async ({
    knowledgebaseDir,
  }) => {
    const kb = await loadKnowledgeBase(knowledgebaseDir);

    expect(kb.sections.map((s) => s.doc)).not.toContain(ARCHIVED);
    expect(kb.excluded).toEqual([
      { doc: ARCHIVED, status: "Superseded", replacedBy: "data-retention.md" },
    ]);
    expect(kb.sections.some((s) => s.text.includes("within 30 days"))).toBe(
      false,
    );
  });

  test("loads without warnings", async ({ knowledgebaseDir }) => {
    const kb = await loadKnowledgeBase(knowledgebaseDir);

    expect(kb.warnings).toEqual([]);
    expect(new Set(kb.sections.map((s) => s.doc)).size).toBe(7);
    expect(kb.sections).toHaveLength(25);
    expect(new Set(kb.sections.map((s) => s.id)).size).toBe(25);
  });

  test("sections keep id, title, status and verbatim text", async ({
    knowledgebaseDir,
  }) => {
    const kb = await loadKnowledgeBase(knowledgebaseDir);
    const sections = new Map(kb.sections.map((s) => [s.id, s]));
    const termination = sections.get("data-retention.md#Termination");

    expect(termination).toMatchObject({
      docTitle: "Customer data retention",
      docStatus: "Current",
      effective: "2026-07-01",
      text:
        "Customer documents, saved AI drafts and workflow records are deleted from production " +
        "within 60 days of subscription termination. Customers should export their data before " +
        "termination.",
    });
    expect(sections.has("assurance-and-privacy.md#Penetration testing")).toBe(
      true,
    );
  });

  test("an empty directory throws", async ({ tmpDir }) => {
    await expect(loadKnowledgeBase(tmpDir)).rejects.toThrow(
      /no Markdown documents/,
    );
  });
});

describe("eligibility", () => {
  test("a missing Status counts as Current with a warning", () => {
    const document = parseDocument(
      "notes.md",
      "# Notes\n\nOwner: Ops\n\n## Hours\nOpen 9-5.\n",
    );

    const kb = selectEligible([document]);

    expect(kb.sections.map((s) => s.id)).toEqual(["notes.md#Hours"]);
    expect(kb.sections[0]?.docStatus).toBe("Current");
    expect(kb.warnings).toEqual([
      "notes.md: no Status header; treated as Current",
    ]);
  });

  test.each(["Superseded", "Draft", "archived"])(
    "status %s is excluded",
    (status) => {
      const document = parseDocument(
        "old.md",
        `# Old\n\nStatus: ${status}\n\n## Policy\nText.\n`,
      );

      const kb = selectEligible([document]);

      expect(kb.sections).toEqual([]);
      expect(kb.excluded[0]?.status).toBe(status);
    },
  );

  test("the status match ignores case", () => {
    const document = parseDocument(
      "a.md",
      "# A\n\nstatus: CURRENT\n\n## One\nText.\n",
    );

    expect(selectEligible([document]).sections).toHaveLength(1);
  });
});

describe("parsing", () => {
  test("duplicate headings keep their text under unique ids", () => {
    const markdown =
      "# A\n\nStatus: Current\n\n## Notes\nFirst.\n\n## Notes\nSecond.\n";

    const kb = selectEligible([parseDocument("a.md", markdown)]);

    expect(kb.sections.map((s) => [s.id, s.text])).toEqual([
      ["a.md#Notes", "First."],
      ["a.md#Notes (2)", "Second."],
    ]);
    expect(kb.warnings[0]).toContain('duplicate heading "Notes"');
  });

  test("text before the first section is reported", () => {
    const document = parseDocument(
      "a.md",
      "# A\n\nStatus: Current\nLoose paragraph.\n\n## One\nx\n",
    );

    expect(document.warnings).toEqual([
      'a.md: text before the first section is ignored: "Loose paragraph."',
    ]);
  });

  test("a document without sections is warned about", () => {
    const kb = selectEligible([
      parseDocument("a.md", "# A\n\nStatus: Current\n"),
    ]);

    expect(kb.sections).toEqual([]);
    expect(kb.warnings).toEqual(["a.md: no '## ' sections; nothing to index"]);
  });

  test("Windows line endings parse the same", () => {
    const document = parseDocument(
      "a.md",
      "# A\r\n\r\nStatus: Current\r\n\r\n## One\r\nText.\r\n",
    );

    expect(document.sections).toEqual([["One", "Text."]]);
    expect(document.metadata.get("status")).toBe("Current");
  });
});
