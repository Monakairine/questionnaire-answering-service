/** Writing answers to a copy of each workbook without disturbing anything else. */
import { readFile } from "node:fs/promises";
import path from "node:path";
import ExcelJS from "exceljs";
import JSZip from "jszip";
import { describe, expect } from "vitest";

import {
  Answer,
  Confidence,
  Coverage,
  Flag,
  Question,
  Status,
} from "../../src/pipeline/types.js";
import {
  REVIEW_COLUMNS,
  REVIEW_SHEET,
  compactValidations,
  exportWorkbook,
} from "../../src/pipeline/workbook/export-workbook.js";
import {
  loadWorkbook,
  readQuestionnaire,
} from "../../src/pipeline/workbook/read-questionnaire.js";
import {
  SECURITY_WORKBOOK,
  VENDOR_WORKBOOK,
  test,
} from "./helpers/fixtures.js";

const PEN_TEST = "assurance-and-privacy.md#Penetration testing";
const DROPDOWN_FORMULA = '"Yes,No,Partial,Needs review"';

function answerFor(question: Question, status: Status = Status.Keep): Answer {
  return Answer.parse({
    questionId: question.id,
    sheet: question.sheet,
    answerCell: question.answerCell,
    status,
    answerValue: question.options ? "Partial" : `Answer to ${question.id}`,
    explanationValue: question.explanationCell
      ? `Explanation for ${question.id}`
      : null,
    coverage: status === Status.Partial ? Coverage.Partial : Coverage.Full,
    confidence: Confidence.Low,
    checks: [
      {
        citation: {
          sectionId: PEN_TEST,
          quote: "The latest test was completed in May 2026.",
        },
        valid: true,
      },
    ],
    flags: [Flag.Check],
    reviewReason:
      status === Status.Keep ? null : "Findings status is not stated.",
  });
}

async function writeAll(
  source: string,
  destination: string,
): Promise<Question[]> {
  const questions = await readQuestionnaire(source);
  await exportWorkbook(
    source,
    destination,
    questions,
    questions.map((q) => answerFor(q)),
  );
  return questions;
}

/** Every cell covered by a `<dataValidation sqref=…>` in a sheet's XML, once per occurrence. */
async function validatedCells(
  file: string,
  sheetXml: string,
): Promise<string[]> {
  const zip = await JSZip.loadAsync(await readFile(file));
  const xml = (await zip.file(sheetXml)?.async("string")) ?? "";
  return [...xml.matchAll(/<dataValidation [^>]*sqref="([^"]+)"/g)].flatMap(
    (match) => (match[1] ?? "").split(/\s+/).flatMap(expandRange),
  );
}

function expandRange(ref: string): string[] {
  const [start = "", end = start] = ref.split(":");
  const col = start.replace(/\d+/g, "");
  const from = Number(start.replace(/\D+/g, ""));
  const to = Number(end.replace(/\D+/g, ""));
  return Array.from(
    { length: to - from + 1 },
    (_, i) => `${col}${String(from + i)}`,
  );
}

async function sheetOf(file: string, name: string) {
  const sheet = (await loadWorkbook(file)).getWorksheet(name);
  if (!sheet) throw new Error(`missing sheet ${name}`);
  return sheet;
}

describe("exportWorkbook", () => {
  test("security answers fill the response and explanation cells", async ({
    securityWorkbook,
    tmpDir,
  }) => {
    const destination = path.join(tmpDir, "out", "answered.xlsx");
    const questions = await writeAll(securityWorkbook, destination);

    const sheet = await sheetOf(destination, "Supplier review");
    for (const question of questions) {
      expect(sheet.getCell(question.answerCell).value).toBe("Partial");
      expect(sheet.getCell(question.explanationCell ?? "").value).toBe(
        `Explanation for ${question.id}`,
      );
    }
    expect(sheet.getCell("C19").text).toMatch(
      /^Has an independent penetration test/,
    );
    expect(sheet.getCell("F19").value).toBe("Standard");
  });

  test("vendor answers fill the answer column and add no columns", async ({
    vendorWorkbook,
    tmpDir,
  }) => {
    const destination = path.join(tmpDir, "answered.xlsx");
    await writeAll(vendorWorkbook, destination);

    const sheet = await sheetOf(destination, "Questionnaire");
    expect(sheet.getCell("C2").value).toBe("Answer to A01");
    expect(sheet.getCell("C25").value).toBe("Answer to A24");
    expect(sheet.columnCount).toBe(3);
  });

  test("routes a partial set of answers by sheet and cell when refs repeat", async ({
    tmpDir,
  }) => {
    const source = path.join(tmpDir, "source.xlsx");
    const destination = path.join(tmpDir, "answered.xlsx");
    const workbook = new ExcelJS.Workbook();
    for (const name of ["Security", "Privacy"]) {
      const sheet = workbook.addWorksheet(name);
      sheet.addRow(["ID", "Question", "Answer"]);
      sheet.addRow(["Q1", `First question in ${name}?`]);
      sheet.addRow(["Q1", `Second question in ${name}?`]);
    }
    await workbook.xlsx.writeFile(source);

    const questions = await readQuestionnaire(source);
    const answers = questions
      .filter(
        ({ sheet, answerCell }) => sheet === "Privacy" || answerCell === "C3",
      )
      .reverse()
      .map((question) => ({
        ...answerFor(question),
        answerValue: `Answer for ${question.sheet} ${question.answerCell}`,
      }));
    await exportWorkbook(source, destination, questions, answers);

    const copy = await loadWorkbook(destination);
    const security = copy.getWorksheet("Security");
    const privacy = copy.getWorksheet("Privacy");
    expect(security?.getCell("C2").value).toBeNull();
    expect(security?.getCell("C3").value).toBe("Answer for Security C3");
    expect(privacy?.getCell("C2").value).toBe("Answer for Privacy C2");
    expect(privacy?.getCell("C3").value).toBe("Answer for Privacy C3");
    const review = copy.getWorksheet(REVIEW_SHEET);
    expect(
      ["B2", "B3", "B4"].map((cell) => review?.getCell(cell).value),
    ).toEqual(["Q1", "Q1", "Q1"]);
  });

  test("formula, validations, merges and styles survive", async ({
    securityWorkbook,
    tmpDir,
  }) => {
    const destination = path.join(tmpDir, "answered.xlsx");
    await writeAll(securityWorkbook, destination);

    const [original, copy] = await Promise.all([
      loadWorkbook(securityWorkbook),
      loadWorkbook(destination),
    ]);
    expect(copy.worksheets.map((sheet) => sheet.name)).toEqual([
      "Read first",
      "Supplier review",
      REVIEW_SHEET,
    ]);
    expect(copy.getWorksheet("Read first")?.getCell("D8").formula).toBe(
      "COUNTA('Supplier review'!B7:B22)-2",
    );
    for (const name of ["Read first", "Supplier review"]) {
      const before = original.getWorksheet(name);
      const after = copy.getWorksheet(name);
      expect(after?.model.merges.slice().sort()).toEqual(
        before?.model.merges.slice().sort(),
      );
      expect(after?.views).toEqual(before?.views);
      expect(after?.columns.map((column) => column.width)).toEqual(
        before?.columns.map((column) => column.width),
      );
    }
    const review = copy.getWorksheet("Supplier review");
    for (const question of await readQuestionnaire(securityWorkbook)) {
      expect(review?.getCell(question.answerCell).dataValidation).toMatchObject(
        {
          type: "list",
          formulae: [DROPDOWN_FORMULA],
        },
      );
    }
    expect(review?.getCell("D8").fill).toEqual(
      original.getWorksheet("Supplier review")?.getCell("D8").fill,
    );
  });

  test("each dropdown cell is validated exactly once in the written XML", async ({
    securityWorkbook,
    tmpDir,
  }) => {
    const destination = path.join(tmpDir, "answered.xlsx");
    const questions = await writeAll(securityWorkbook, destination);

    const cells = await validatedCells(destination, "xl/worksheets/sheet2.xml");
    expect([...cells].sort()).toEqual(
      questions.map((q) => q.answerCell).sort(),
    );
  });

  test("the original workbooks stay byte-identical", async ({
    securityWorkbook,
    vendorWorkbook,
    tmpDir,
  }) => {
    for (const source of [securityWorkbook, vendorWorkbook]) {
      const before = await readFile(source);
      await writeAll(
        source,
        path.join(tmpDir, `answered-${path.basename(source)}`),
      );
      expect(await readFile(source)).toEqual(before);
    }
    expect(await readFile(SECURITY_WORKBOOK)).toEqual(
      await readFile(securityWorkbook),
    );
    expect(await readFile(VENDOR_WORKBOOK)).toEqual(
      await readFile(vendorWorkbook),
    );
  });

  test("the review sheet lists every answer with its evidence", async ({
    securityWorkbook,
    tmpDir,
  }) => {
    const destination = path.join(tmpDir, "answered.xlsx");
    const questions = await readQuestionnaire(securityWorkbook);
    const b10 = questions.find((q) => q.id === "B10");
    if (!b10) throw new Error("no B10");
    await exportWorkbook(securityWorkbook, destination, questions, [
      answerFor(b10, Status.Partial),
    ]);

    const sheet = await sheetOf(destination, REVIEW_SHEET);
    const values = (row: number) =>
      (sheet.getRow(row).values as unknown[]).slice(1);
    expect(values(1)).toEqual(REVIEW_COLUMNS.map(([header]) => header));
    expect(values(2)).toEqual([
      "Supplier review",
      "B10",
      b10.text,
      "Partial",
      "Partial",
      "partial",
      "low",
      PEN_TEST,
      "“The latest test was completed in May 2026.”",
      "valid",
      "Check",
      "Findings status is not stated.",
    ]);
    expect(sheet.views[0]).toMatchObject({ state: "frozen", ySplit: 1 });
    expect(sheet.getRow(1).font).toMatchObject({ bold: true });
  });

  test("an answer without a value leaves the cell as it is", async ({
    securityWorkbook,
    tmpDir,
  }) => {
    const destination = path.join(tmpDir, "answered.xlsx");
    const questions = await readQuestionnaire(securityWorkbook);
    const b11 = questions.find((q) => q.id === "B11");
    if (!b11) throw new Error("no B11");
    const blank = Answer.parse({
      questionId: b11.id,
      sheet: b11.sheet,
      answerCell: b11.answerCell,
      status: Status.NeedsReview,
      answerValue: null,
      explanationValue: "No DPO is named.",
      coverage: Coverage.None,
      confidence: Confidence.Low,
      reviewReason: "No DPO is named.",
    });

    await exportWorkbook(securityWorkbook, destination, questions, [blank]);

    const sheet = await sheetOf(destination, "Supplier review");
    expect(sheet.getCell(b11.answerCell).value).toBeNull();
    expect(sheet.getCell(b11.explanationCell ?? "").value).toBe(
      "No DPO is named.",
    );
    const review = await sheetOf(destination, REVIEW_SHEET);
    expect(review.getCell("D2").value).toBe("(cell left blank)");
  });

  test("an existing review sheet is not replaced", async ({
    vendorWorkbook,
    tmpDir,
  }) => {
    const withSheet = path.join(tmpDir, "with-sheet.xlsx");
    const workbook = await loadWorkbook(vendorWorkbook);
    workbook.addWorksheet(REVIEW_SHEET).getCell("A1").value = "customer notes";
    await workbook.xlsx.writeFile(withSheet);

    const destination = path.join(tmpDir, "answered.xlsx");
    await writeAll(withSheet, destination);

    const copy = await loadWorkbook(destination);
    expect(copy.getWorksheet(REVIEW_SHEET)?.getCell("A1").value).toBe(
      "customer notes",
    );
    expect(copy.getWorksheet(`${REVIEW_SHEET} (2)`)).toBeDefined();
  });

  test("refuses to overwrite the original", async ({ vendorWorkbook }) => {
    const questions = await readQuestionnaire(vendorWorkbook);

    await expect(
      exportWorkbook(vendorWorkbook, vendorWorkbook, questions, []),
    ).rejects.toThrow(/overwrite the original/);
  });

  test("rejects answers for unknown questions", async ({
    vendorWorkbook,
    tmpDir,
  }) => {
    const stranger = Question.parse({
      id: "Z99",
      sheet: "Questionnaire",
      text: "?",
      answerCell: "C99",
    });

    await expect(
      exportWorkbook(
        vendorWorkbook,
        path.join(tmpDir, "out.xlsx"),
        await readQuestionnaire(vendorWorkbook),
        [answerFor(stranger)],
      ),
    ).rejects.toThrow(/unknown questions: Z99/);
  });
});

describe("compactValidations", () => {
  test("groups equal validations into non-overlapping column runs", () => {
    const sheet = new ExcelJS.Workbook().addWorksheet("S");
    const list = { type: "list" as const, formulae: ['"Yes,No"'] };
    const other = { type: "list" as const, formulae: ['"A,B"'] };
    for (const address of ["D8", "D9", "D10", "D11", "D13", "E8", "E9"]) {
      sheet.getCell(address).dataValidation = list;
    }
    sheet.getCell("D12").dataValidation = other;

    compactValidations(sheet);

    const model = (
      sheet as unknown as {
        dataValidations: { model: Record<string, unknown> };
      }
    ).dataValidations.model;
    expect(Object.keys(model).sort()).toEqual([
      "D12:D12",
      "D13:D13",
      "D8:D11",
      "E8:E9",
    ]);
    expect(model["D12:D12"]).toEqual(other);
  });
});
