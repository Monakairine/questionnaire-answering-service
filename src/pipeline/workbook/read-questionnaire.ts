import { readFile } from "node:fs/promises";
import path from "node:path";
import ExcelJS from "exceljs";
import JSZip from "jszip";

import { Question } from "../types.js";

const ID_LABELS = new Set(["id", "ref", "reference"]);
const QUESTION_LABELS = new Set(["question"]);
const ANSWER_LABELS = new Set(["answer", "response"]);
const EXPLANATION_LABELS = new Set(["explanation", "comment", "comments"]);

export const MAX_HEADER_ROW = 30;

const SPREADSHEETML_PREFIX =
  'xmlns:x="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
const RANGE_REF =
  /^=?(?:'?(?<sheet>[^'!]+)'?!)?(?<start>\$?[A-Z]+\$?\d+)(?::(?<end>\$?[A-Z]+\$?\d+))?$/;
const CELL_REF = /^\$?(?<col>[A-Z]+)\$?(?<row>\d+)$/;

export class QuestionnaireLayoutError extends Error {
  override name = "QuestionnaireLayoutError";
}

/** Row and column numbers are 1-based, as in Excel. */
export interface HeaderRow {
  row: number;
  idCol: number;
  questionCol: number;
  answerCol: number;
  explanationCol: number | null;
}

/** @throws {QuestionnaireLayoutError} If no sheet has a recognised header. */
/** The sheet this tool adds to its output; `export-workbook.ts` re-exports it. */
export const REVIEW_SHEET = "Answer review";
const REVIEW_SHEET_NAME = /^Answer review(?: \(\d+\))?$/;

/**
 * The tool's own review sheet (`Answer review`, or `Answer review (2)`… when a name was taken)
 * has Ref/Question/Answer headers too. Re-submitting an answered copy must not read it as
 * questions, which would double the model calls and write answers into the review sheet.
 */
export function isReviewSheet(name: string): boolean {
  return REVIEW_SHEET_NAME.test(name);
}

export async function readQuestionnaire(file: string): Promise<Question[]> {
  const workbook = await loadWorkbook(file);
  const questions = workbook.worksheets.flatMap((sheet) => {
    if (isReviewSheet(sheet.name)) return [];
    const header = findHeader(sheet);
    return header ? readSheet(workbook, sheet, header) : [];
  });

  if (questions.length === 0) {
    const sheets = workbook.worksheets.map((sheet) => sheet.name).join(", ");
    throw new QuestionnaireLayoutError(
      `${path.basename(file)}: no sheet has a header row with ID/Ref, Question and ` +
        `Answer/Response columns and at least one question (sheets: ${sheets})`,
    );
  }
  return questions;
}

export async function loadWorkbook(file: string): Promise<ExcelJS.Workbook> {
  const workbook = new ExcelJS.Workbook();
  // exceljs types its input as its own Buffer alias; Node's Buffer is what it reads at runtime.
  await workbook.xlsx.load(
    (await normalizeNamespaces(
      await readFile(file),
    )) as unknown as ExcelJS.Buffer,
  );
  return workbook;
}

// ExcelJS expects the default SpreadsheetML namespace. The supplied files use an x: prefix.
export async function normalizeNamespaces(xlsx: Buffer): Promise<Buffer> {
  const zip = await JSZip.loadAsync(xlsx);
  let changed = false;
  for (const file of Object.values(zip.files)) {
    if (file.dir || !file.name.endsWith(".xml")) continue;
    const xml = await file.async("string");
    if (!xml.includes(SPREADSHEETML_PREFIX)) continue;
    zip.file(
      file.name,
      xml
        .replace(/^\uFEFF/, "")
        .replace(/<(\/?)x:/g, "<$1")
        .replaceAll(
          SPREADSHEETML_PREFIX,
          SPREADSHEETML_PREFIX.replace("xmlns:x=", "xmlns="),
        ),
    );
    changed = true;
  }
  return changed ? zip.generateAsync({ type: "nodebuffer" }) : xlsx;
}

export function findHeader(sheet: ExcelJS.Worksheet): HeaderRow | null {
  const lastRow = Math.min(sheet.rowCount, MAX_HEADER_ROW);
  for (let row = 1; row <= lastRow; row++) {
    const roles = new Map<string, number>();
    for (let col = 1; col <= sheet.columnCount; col++) {
      const label = cellText(sheet.getCell(row, col)).toLowerCase();
      for (const [role, labels] of ROLE_LABELS) {
        if (labels.has(label) && !roles.has(role)) roles.set(role, col);
      }
    }
    const idCol = roles.get("id");
    const questionCol = roles.get("question");
    const answerCol = roles.get("answer");
    if (idCol && questionCol && answerCol) {
      const explanationCol = roles.get("explanation") ?? null;
      return { row, idCol, questionCol, answerCol, explanationCol };
    }
  }
  return null;
}

const ROLE_LABELS: [string, Set<string>][] = [
  ["id", ID_LABELS],
  ["question", QUESTION_LABELS],
  ["answer", ANSWER_LABELS],
  ["explanation", EXPLANATION_LABELS],
];

/** Supports inline lists (`"Yes,No"`) and cell ranges (`'Lists'!A1:A4`); returns `[]` otherwise. */
export function parseListOptions(
  formula: string | undefined,
  workbook: ExcelJS.Workbook,
  sheet: ExcelJS.Worksheet,
): string[] {
  const trimmed = formula?.trim() ?? "";
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed
      .slice(1, -1)
      .split(",")
      .map((option) => option.trim())
      .filter(Boolean);
  }

  const match = RANGE_REF.exec(trimmed)?.groups;
  if (!match?.["start"]) return [];
  const source = match["sheet"] ? workbook.getWorksheet(match["sheet"]) : sheet;
  const start = parseCellRef(match["start"]);
  const end = parseCellRef(match["end"] ?? match["start"]);
  if (!source || !start || !end) return [];

  const options: string[] = [];
  for (let row = start.row; row <= end.row; row++) {
    for (let col = start.col; col <= end.col; col++) {
      const text = cellText(source.getCell(row, col));
      if (text) options.push(text);
    }
  }
  return options;
}

export function parseCellRef(ref: string): { row: number; col: number } | null {
  const match = CELL_REF.exec(ref)?.groups;
  if (!match?.["col"] || !match["row"]) return null;
  let col = 0;
  for (const letter of match["col"])
    col = col * 26 + (letter.charCodeAt(0) - 64);
  return { row: Number(match["row"]), col };
}

function readSheet(
  workbook: ExcelJS.Workbook,
  sheet: ExcelJS.Worksheet,
  header: HeaderRow,
): Question[] {
  const questions: Question[] = [];
  for (let row = header.row + 1; row <= sheet.rowCount; row++) {
    const id = cellText(sheet.getCell(row, header.idCol));
    const text = cellText(sheet.getCell(row, header.questionCol));
    if (!id || !text) continue; // blank, section title or note row

    const answerCell = sheet.getCell(row, header.answerCol);
    const options = dropdownOptions(answerCell, workbook, sheet);
    questions.push(
      Question.parse({
        id,
        sheet: sheet.name,
        text,
        answerCell: answerCell.address,
        explanationCell:
          header.explanationCol === null
            ? null
            : sheet.getCell(row, header.explanationCol).address,
        options: options.length > 0 ? options : null,
      }),
    );
  }
  return questions;
}

function dropdownOptions(
  cell: ExcelJS.Cell,
  workbook: ExcelJS.Workbook,
  sheet: ExcelJS.Worksheet,
): string[] {
  // exceljs types `dataValidation` as always present; cells without one return undefined.
  const validation = cell.dataValidation as ExcelJS.DataValidation | undefined;
  if (validation?.type !== "list") return [];
  return parseListOptions(
    validation.formulae[0] as string | undefined,
    workbook,
    sheet,
  );
}

// ExcelJS repeats a merged cell’s anchor value. Skip non-anchor cells to avoid duplicate text.
function cellText(cell: ExcelJS.Cell): string {
  if (cell.isMerged && cell.master.address !== cell.address) return "";
  return cell.text.split(/\s+/).filter(Boolean).join(" ");
}
