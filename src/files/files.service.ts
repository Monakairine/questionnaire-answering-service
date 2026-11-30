import { Injectable } from "@nestjs/common";
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fromBuffer, type Entry } from "yauzl";

export const UPLOAD_LIMIT = 10 * 1024 * 1024;
const EXPANDED_LIMIT = 100 * 1024 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class InvalidWorkbookError extends Error {}

@Injectable()
export class FilesService {
  private readonly root = path.resolve(process.env["DATA_DIR"] ?? "data");

  directory(id: string): string {
    if (!UUID.test(id)) throw new InvalidWorkbookError("Invalid job ID");
    return path.join(this.root, id.toLowerCase());
  }

  input(id: string, filename: string): string {
    if (
      filename.length > 200 ||
      path.basename(filename) !== filename ||
      filename.includes("\\") ||
      /\p{Cc}/u.test(filename) ||
      !filename.toLowerCase().endsWith(".xlsx")
    ) {
      throw new InvalidWorkbookError("Expected a plain .xlsx filename");
    }
    return path.join(this.directory(id), "input", filename);
  }

  output(id: string): string {
    return path.join(this.directory(id), "output");
  }

  async saveUpload(
    id: string,
    filename: string,
    buffer: Buffer,
  ): Promise<string> {
    const destination = this.input(id, filename);
    if (buffer.length > UPLOAD_LIMIT)
      throw new InvalidWorkbookError("Workbook exceeds the 10 MB upload limit");
    await validateArchive(buffer);
    await mkdir(path.dirname(destination), { recursive: true });
    await writeFile(destination, buffer, { flag: "wx" });
    return destination;
  }

  async remove(id: string): Promise<void> {
    await rm(this.directory(id), { recursive: true, force: true });
  }
}

function validateArchive(buffer: Buffer): Promise<void> {
  return new Promise((resolve, reject) => {
    fromBuffer(buffer, { lazyEntries: true }, (error, archive) => {
      if (error) {
        reject(new InvalidWorkbookError("Invalid Excel archive"));
        return;
      }
      let size = 0;
      let hasContentTypes = false;
      let hasWorkbook = false;
      archive.on("error", () => {
        reject(new InvalidWorkbookError("Invalid Excel archive"));
      });
      archive.on("entry", (entry: Entry) => {
        size += entry.uncompressedSize;
        if (size > EXPANDED_LIMIT) {
          archive.close();
          reject(new InvalidWorkbookError("Expanded workbook exceeds 100 MB"));
          return;
        }
        hasContentTypes ||= entry.fileName === "[Content_Types].xml";
        hasWorkbook ||= entry.fileName === "xl/workbook.xml";
        archive.readEntry();
      });
      archive.on("end", () => {
        if (!hasContentTypes || !hasWorkbook)
          reject(new InvalidWorkbookError("Not an Excel workbook"));
        else resolve();
      });
      archive.readEntry();
    });
  });
}
