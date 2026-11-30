/** Reading questions from both supplied layouts and from small synthetic workbooks. */
import { readFile } from "node:fs/promises";
import path from "node:path";
import ExcelJS from "exceljs";
import { describe, expect } from "vitest";

import { needsReview } from "../../src/pipeline/verification/decide-status.js";
import { exportWorkbook } from "../../src/pipeline/workbook/export-workbook.js";
import {
  QuestionnaireLayoutError,
  REVIEW_SHEET,
  findHeader,
  isReviewSheet,
  loadWorkbook,
  parseListOptions,
  readQuestionnaire,
} from "../../src/pipeline/workbook/read-questionnaire.js";
import { SECURITY_WORKBOOK, test } from "./helpers/fixtures.js";

const DROPDOWN = ["Yes", "No", "Partial", "Needs review"];
const ids = (prefix: string, count: number) =>
  Array.from(
    { length: count },
    (_, i) => `${prefix}${String(i + 1).padStart(2, "0")}`,
  );

describe("supplied layouts", () => {
  // The supplied files use an `x:` XML namespace prefix; `loadWorkbook` normalises it first.
  test("exceljs cannot read the supplied files without the namespace fix", async () => {
    const workbook = new ExcelJS.Workbook();
    const raw = (await readFile(
      SECURITY_WORKBOOK,
    )) as unknown as ExcelJS.Buffer;

    await expect(workbook.xlsx.load(raw)).rejects.toThrow();
  });

  test("vendor layout reads 24 free-text questions", async ({
    vendorWorkbook,
  }) => {
    const questions = await readQuestionnaire(vendorWorkbook);

    expect(questions.map((q) => q.id)).toEqual(ids("A", 24));
    expect(new Set(questions.map((q) => q.sheet))).toEqual(
      new Set(["Questionnaire"]),
    );
    expect(
      questions.every((q) => q.options === null && q.explanationCell === null),
    ).toBe(true);
    expect(questions[0]?.answerCell).toBe("C2");
    expect(questions.at(-1)?.answerCell).toBe("C25");
  });

  test("security layout reads 12 dropdown questions", async ({
    securityWorkbook,
  }) => {
    const questions = await readQuestionnaire(securityWorkbook);

    expect(questions.map((q) => q.id)).toEqual(ids("B", 12));
    expect(new Set(questions.map((q) => q.sheet))).toEqual(
      new Set(["Supplier review"]),
    );
    for (const question of questions)
      expect(question.options).toEqual(DROPDOWN);
  });

  test("security layout skips the cover sheet and merged section rows", async ({
    securityWorkbook,
  }) => {
    const questions = await readQuestionnaire(securityWorkbook);
    const texts = new Set(questions.map((q) => q.text));

    expect(questions.map((q) => q.sheet)).not.toContain("Read first");
    expect(texts).not.toContain("Access and data protection");
    expect(texts).not.toContain("Assurance and service");
    // Section rows 7 and 15 are merged across B:F; B06 is row 13 and B07 is row 16.
    const rows = questions.map((q) => Number(q.answerCell.slice(1)));
    expect(rows).not.toContain(7);
    expect(rows).not.toContain(14);
    expect(rows).not.toContain(15);
  });

  test("known cases target the right cells", async ({
    securityWorkbook,
    vendorWorkbook,
  }) => {
    const b10 = (await readQuestionnaire(securityWorkbook)).find(
      (q) => q.id === "B10",
    );
    const a21 = (await readQuestionnaire(vendorWorkbook)).find(
      (q) => q.id === "A21",
    );

    expect(b10?.text).toMatch(
      /^Has an independent penetration test been completed/,
    );
    expect([b10?.answerCell, b10?.explanationCell]).toEqual(["D19", "E19"]);
    expect(a21?.text).toBe(
      "When was the last penetration test, and have all findings been resolved?",
    );
    expect(a21?.answerCell).toBe("C22");
  });

  test("reading leaves the file unchanged", async ({ securityWorkbook }) => {
    const before = await readFile(securityWorkbook);

    await readQuestionnaire(securityWorkbook);

    expect(await readFile(securityWorkbook)).toEqual(before);
  });

  test("supplied security workbook still has its validations", async ({
    securityWorkbook,
  }) => {
    // Guards the fixture: the dropdown test is only meaningful if validations exist.
    const sheet = (await loadWorkbook(securityWorkbook)).getWorksheet(
      "Supplier review",
    );
    const answerCells = ["D8", "D9", "D10", "D11", "D12", "D13"].concat([
      "D16",
      "D17",
      "D18",
      "D19",
      "D20",
      "D21",
    ]);

    for (const address of answerCells) {
      expect(sheet?.getCell(address).dataValidation, address).toMatchObject({
        type: "list",
      });
    }
  });
});

describe("synthetic workbooks", () => {
  async function save(
    workbook: ExcelJS.Workbook,
    dir: string,
    name: string,
  ): Promise<string> {
    const file = path.join(dir, name);
    await workbook.xlsx.writeFile(file);
    return file;
  }

  test("a workbook without a question sheet throws a clear error", async ({
    tmpDir,
  }) => {
    const workbook = new ExcelJS.Workbook();
    workbook.addWorksheet("Notes").getCell("A1").value =
      "Nothing to answer here";
    const file = await save(workbook, tmpDir, "notes.xlsx");

    const reading = readQuestionnaire(file);
    await expect(reading).rejects.toThrow(QuestionnaireLayoutError);
    await expect(reading).rejects.toThrow(/notes\.xlsx.*sheets: Notes/);
  });

  test("the header is found by labels in any case and position", () => {
    const sheet = new ExcelJS.Workbook().addWorksheet("Sheet1");
    sheet.getRow(4).values = [
      undefined,
      undefined,
      " REF ",
      "question",
      "Response",
      "Comments",
    ];
    sheet.getRow(5).values = [undefined, undefined, "Q1", "Is SSO available?"];

    expect(findHeader(sheet)).toEqual({
      row: 4,
      idCol: 3,
      questionCol: 4,
      answerCol: 5,
      explanationCol: 6,
    });
  });

  test("dropdown options can come from a cell range", async ({ tmpDir }) => {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet("Sheet1");
    const lists = workbook.addWorksheet("Lists");
    ["Yes", "No", "N/A"].forEach(
      (option, i) => (lists.getCell(i + 1, 1).value = option),
    );
    sheet.addRow(["ID", "Question", "Answer"]);
    sheet.addRow(["Q1", "Is SSO available?"]);
    sheet.getCell("C2").dataValidation = {
      type: "list",
      formulae: ["'Lists'!$A$1:$A$3"],
    };
    const file = await save(workbook, tmpDir, "range.xlsx");

    const questions = await readQuestionnaire(file);

    expect(questions).toHaveLength(1);
    expect(questions[0]?.options).toEqual(["Yes", "No", "N/A"]);
  });
});

describe("parseListOptions", () => {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Sheet1");

  test.each([
    ['"Yes,No,Partial,Needs review"', DROPDOWN],
    ['" Yes , No ,"', ["Yes", "No"]],
    [undefined, []],
    ['"', []],
    ["=INDIRECT(A1)", []],
    ["'Missing'!A1:A3", []],
  ])("%j → %j", (formula, expected) => {
    expect(parseListOptions(formula, workbook, sheet)).toEqual(expected);
  });
});

describe("the tool's own review sheet", () => {
  test("an answered copy is read with its original questions only", async ({
    vendorWorkbook,
    tmpDir,
  }) => {
    const questions = await readQuestionnaire(vendorWorkbook);
    const answered = path.join(tmpDir, "answered.xlsx");
    await exportWorkbook(
      vendorWorkbook,
      answered,
      questions,
      questions.map((question) => needsReview(question, "No evidence.")),
    );

    const reread = await readQuestionnaire(answered);

    expect(reread).toHaveLength(24);
    expect(new Set(reread.map((question) => question.sheet))).toEqual(
      new Set(["Questionnaire"]),
    );
  });

  test("recognises the review sheet and its numbered copies only", () => {
    expect(isReviewSheet(REVIEW_SHEET)).toBe(true);
    expect(isReviewSheet(`${REVIEW_SHEET} (2)`)).toBe(true);
    expect(isReviewSheet("Answer review notes")).toBe(false);
    expect(isReviewSheet("Supplier review")).toBe(false);
  });
});
