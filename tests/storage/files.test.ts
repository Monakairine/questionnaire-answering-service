import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import JSZip from "jszip";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  FilesService,
  InvalidWorkbookError,
  UPLOAD_LIMIT,
} from "../../src/files/files.service.js";

let directory: string;
let files: FilesService;
beforeEach(async () => {
  directory = await mkdtemp(path.join(tmpdir(), "mona-files-"));
  vi.stubEnv("DATA_DIR", directory);
  files = new FilesService();
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(directory, { recursive: true, force: true });
});

describe("uploaded workbooks", () => {
  it("saves an original workbook without changing its bytes", async () => {
    const buffer = await readFile("questionnaires/security-questionnaire.xlsx");
    const saved = await files.saveUpload(randomUUID(), "security.xlsx", buffer);
    expect(await readFile(saved)).toEqual(buffer);
  });

  it.each([
    "../file.xlsx",
    "folder/file.xlsx",
    "folder\\file.xlsx",
    "file.pdf",
    "file\0.xlsx",
  ])("rejects unsafe filename %s", (filename) => {
    expect(() => files.input(randomUUID(), filename)).toThrow(
      InvalidWorkbookError,
    );
  });

  it("rejects malformed job ids and non-Excel archives", async () => {
    expect(() => files.output("../escape")).toThrow(InvalidWorkbookError);
    await expect(
      files.saveUpload(randomUUID(), "file.xlsx", Buffer.from("no zip")),
    ).rejects.toThrow("Invalid Excel archive");
    const archive = await new JSZip()
      .file("hello.txt", "hello")
      .generateAsync({ type: "nodebuffer" });
    await expect(
      files.saveUpload(randomUUID(), "file.xlsx", archive),
    ).rejects.toThrow("Not an Excel workbook");
  });

  it("rejects uploads above the compressed limit", async () => {
    await expect(
      files.saveUpload(
        randomUUID(),
        "file.xlsx",
        Buffer.alloc(UPLOAD_LIMIT + 1),
      ),
    ).rejects.toThrow("10 MB");
  });

  it("checks expanded size from the central directory before Excel parses the file", async () => {
    const zip = new JSZip()
      .file("[Content_Types].xml", "<Types/>")
      .file("xl/workbook.xml", "<workbook/>");
    const archive = await zip.generateAsync({
      type: "nodebuffer",
      compression: "DEFLATE",
    });
    const header = archive.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    archive.writeUInt32LE(101 * 1024 * 1024, header + 24);
    await expect(
      files.saveUpload(randomUUID(), "file.xlsx", archive),
    ).rejects.toThrow("100 MB");
  });
});
