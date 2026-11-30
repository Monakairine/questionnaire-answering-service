/** Smoke tests for the project setup and the workbook-copy fixtures. */
import { readdir, readFile } from "node:fs/promises";
import { describe, expect } from "vitest";

import {
  KNOWLEDGEBASE_DIR,
  REPO_ROOT,
  SECURITY_WORKBOOK,
  VENDOR_WORKBOOK,
  test,
} from "./helpers/fixtures.js";

describe("setup", () => {
  test("fixtures are copies outside the repo", async ({
    securityWorkbook,
    vendorWorkbook,
  }) => {
    const pairs = [
      [securityWorkbook, SECURITY_WORKBOOK],
      [vendorWorkbook, VENDOR_WORKBOOK],
    ] as const;
    for (const [copy, original] of pairs) {
      expect(copy).not.toBe(original);
      expect(copy.startsWith(REPO_ROOT)).toBe(false);
      expect(await readFile(copy)).toEqual(await readFile(original));
    }
  });

  test("knowledgebase has eight Markdown documents", async ({
    knowledgebaseDir,
  }) => {
    expect(knowledgebaseDir).toBe(KNOWLEDGEBASE_DIR);
    const docs = (await readdir(knowledgebaseDir)).filter((name) =>
      name.endsWith(".md"),
    );
    expect(docs).toHaveLength(8);
  });
});
