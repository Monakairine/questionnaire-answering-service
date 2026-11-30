/** Validating citations: the section was sent and the quote appears in it. */
import { describe, expect, test } from "vitest";

import { Citation, Draft, Section } from "../../src/pipeline/types.js";
import {
  MIN_QUOTE_WORDS,
  NOT_SENT,
  QUOTE_NOT_FOUND,
  QUOTE_TOO_SHORT,
  checkCitation,
  normalise,
  validateCitations,
} from "../../src/pipeline/verification/validate-citations.js";

const CERTIFICATIONS = "assurance-and-privacy.md#Certifications";

describe("validateCitations", () => {
  test("checks every citation against the sections sent", () => {
    const sent = Section.parse({
      id: CERTIFICATIONS,
      doc: "assurance-and-privacy.md",
      heading: "Certifications",
      text: "Northstar is not ISO 27001 certified.",
      docStatus: "Current",
    });
    const draft = Draft.parse({
      answer: "No",
      coverage: "full",
      confidence: "high",
      citations: [
        { sectionId: CERTIFICATIONS, quote: "not ISO 27001 certified" },
        { sectionId: CERTIFICATIONS, quote: "ISO 27001 certified since 2024" },
        { sectionId: "data-retention.md#Termination", quote: "within 60 days" },
      ],
    });

    const checks = validateCitations(draft, [sent]);

    expect(checks.map((check) => [check.valid, check.reason])).toEqual([
      [true, null],
      [false, QUOTE_NOT_FOUND],
      [false, NOT_SENT],
    ]);
  });

  test("the quote check ignores whitespace and typography", () => {
    const section = Section.parse({
      id: "operations-and-support.md#Support",
      doc: "operations-and-support.md",
      heading: "Support",
      text: "Standard support is available Monday to Friday,\n09:00–17:00 Europe/Stockholm time.",
      docStatus: "Current",
    });
    const citation = Citation.parse({
      sectionId: section.id,
      quote: "Monday to Friday,   09:00-17:00 Europe/Stockholm time.",
    });

    expect(
      checkCitation(citation, new Map([[section.id, section]])).valid,
    ).toBe(true);
    expect(normalise("customer’s  “data”")).toBe('customer\'s "data"');
  });

  test("the quote check is case-sensitive", () => {
    const section = Section.parse({
      id: CERTIFICATIONS,
      doc: "assurance-and-privacy.md",
      heading: "Certifications",
      text: "Northstar is not ISO 27001 certified.",
      docStatus: "Current",
    });
    const citation = Citation.parse({
      sectionId: CERTIFICATIONS,
      quote: "northstar is ISO 27001 certified",
    });

    expect(
      checkCitation(citation, new Map([[section.id, section]])).reason,
    ).toBe(QUOTE_NOT_FOUND);
  });

  test("a quote too short to locate the answer is invalid even when it appears", () => {
    const section = Section.parse({
      id: CERTIFICATIONS,
      doc: "assurance-and-privacy.md",
      heading: "Certifications",
      text: "Northstar is not ISO 27001 certified.",
      docStatus: "Current",
    });
    const sent = new Map([[section.id, section]]);
    const check = (quote: string) =>
      checkCitation(Citation.parse({ sectionId: CERTIFICATIONS, quote }), sent);

    expect(MIN_QUOTE_WORDS).toBe(4);
    expect([check("not").reason, check("  not   ISO 27001 ").reason]).toEqual([
      QUOTE_TOO_SHORT,
      QUOTE_TOO_SHORT,
    ]);
    expect(check("is not ISO 27001").valid).toBe(true);
  });
});
