import type { DocumentEntry } from "../pipeline/ingestion/load-knowledge-base.js";

export interface DocumentKey {
  name: string;
  /** Hex sha256 of the file's UTF-8 text. */
  sha256: string;
}

export interface NewKnowledgeDocument extends DocumentKey {
  title: string | null;
  status: string | null;
  effective: string | null;
  replacedBy: string | null;
  entry: DocumentEntry;
}

export interface StoredDocument extends DocumentKey {
  status: string | null;
  citable: boolean;
}

/** How a newly ingested version differs from the version that was active before it. */
export interface IngestResult {
  version: string;
  added: string[];
  changed: string[];
  unchanged: string[];
  removed: string[];
}
