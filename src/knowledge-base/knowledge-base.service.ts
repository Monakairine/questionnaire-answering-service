import { createHash } from "node:crypto";
import { ConflictException, Inject, Injectable } from "@nestjs/common";
import { JobRepository } from "../jobs/job.repository.js";
import {
  classifyDocument,
  parseDocument,
  readKnowledgeFiles,
} from "../pipeline/ingestion/load-knowledge-base.js";
import type {
  DocumentKey,
  IngestResult,
  NewKnowledgeDocument,
} from "./knowledge-base.types.js";

@Injectable()
export class KnowledgeBaseService {
  constructor(
    @Inject(JobRepository) private readonly repository: JobRepository,
  ) {}

  /**
   * Hashes every file and parses only those not already stored under the same name and hash.
   * Files missing from `directory` are left out of the new version, so they can no longer be cited.
   */
  async ingest(directory: string): Promise<IngestResult> {
    const files = (await readKnowledgeFiles(directory)).map((file) => ({
      ...file,
      sha256: sha256(file.markdown),
    }));
    const stored = new Set(
      (await this.repository.storedDocuments(files)).map(documentKey),
    );
    const documents = files.map((file): DocumentKey | NewKnowledgeDocument =>
      stored.has(documentKey(file))
        ? { name: file.name, sha256: file.sha256 }
        : toNewDocument(file),
    );

    const previous = await this.repository.latestVersion();
    const before = previous
      ? await this.repository.versionDocuments(previous)
      : [];
    const version = knowledgeVersion(documents);
    await this.repository.saveKnowledge(version, documents);
    return { version, ...compare(before, documents) };
  }

  async resolveVersion(requested?: string): Promise<string> {
    const version =
      (requested?.trim() ? requested.trim() : undefined) ??
      (await this.repository.latestVersion());
    if (!version)
      throw new ConflictException(
        "Ingest the knowledge base before submitting questionnaires",
      );
    await this.repository.knowledge(version);
    return version;
  }

  async current() {
    const version = await this.resolveVersion();
    const corpus = await this.repository.knowledge(version);
    return {
      version,
      eligible_sections: corpus.sections.length,
      excluded_documents: corpus.excluded,
      warnings: corpus.warnings,
      documents: await this.repository.versionDocuments(version),
    };
  }
}

/** The version ID depends only on which files, by name and content, the version lists. */
export function knowledgeVersion(documents: DocumentKey[]): string {
  return sha256(documents.map(documentKey).join("\n"));
}

function toNewDocument(file: {
  name: string;
  markdown: string;
  sha256: string;
}): NewKnowledgeDocument {
  const parsed = parseDocument(file.name, file.markdown);
  return {
    name: file.name,
    sha256: file.sha256,
    title: parsed.title,
    status: parsed.metadata.get("status") ?? null,
    effective: parsed.metadata.get("effective") ?? null,
    replacedBy: parsed.metadata.get("replaced by") ?? null,
    entry: classifyDocument(parsed),
  };
}

function compare(before: DocumentKey[], after: DocumentKey[]) {
  const previous = new Map(before.map((document) => [document.name, document]));
  const names = new Set(after.map((document) => document.name));
  const result = {
    added: [] as string[],
    changed: [] as string[],
    unchanged: [] as string[],
    removed: before
      .filter((document) => !names.has(document.name))
      .map((document) => document.name),
  };
  for (const document of after) {
    const old = previous.get(document.name);
    if (!old) result.added.push(document.name);
    else if (old.sha256 === document.sha256)
      result.unchanged.push(document.name);
    else result.changed.push(document.name);
  }
  return result;
}

function documentKey(document: DocumentKey): string {
  return `${document.name}\0${document.sha256}`;
}

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}
