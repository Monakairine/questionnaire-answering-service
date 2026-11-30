import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

import { ExcludedDocument, KnowledgeBase, Section } from "../types.js";

const CURRENT = "current";

const TITLE = /^#\s+(?<title>.+?)\s*$/;
const HEADING = /^##\s+(?<heading>.+?)\s*$/;
const METADATA = /^(?<key>[A-Za-z][A-Za-z ]*?)\s*:\s*(?<value>.+?)\s*$/;

export interface ParsedDocument {
  name: string;
  title: string | null;
  /** Header lines before the first `##`, keys lowercased (`status`, `replaced by`, …). */
  metadata: Map<string, string>;
  /** `[heading, verbatim text]` pairs, in document order. */
  sections: [string, string][];
  warnings: string[];
}

export interface KnowledgeFile {
  name: string;
  markdown: string;
}

export interface DocumentEntry {
  sections: Section[];
  excluded: ExcludedDocument | null;
  warnings: string[];
}

export async function loadKnowledgeBase(kbDir: string): Promise<KnowledgeBase> {
  const files = await readKnowledgeFiles(kbDir);
  return selectEligible(
    files.map(({ name, markdown }) => parseDocument(name, markdown)),
  );
}

/** Reads every `.md` file in `kbDir`, sorted by name. Throws when there is none. */
export async function readKnowledgeFiles(
  kbDir: string,
): Promise<KnowledgeFile[]> {
  const entries = await readdir(kbDir, { withFileTypes: true });
  const names = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
    .map((entry) => entry.name)
    .sort();
  if (names.length === 0)
    throw new Error(`no Markdown documents found in ${kbDir}`);

  return Promise.all(
    names.map(async (name) => ({
      name,
      markdown: await readFile(path.join(kbDir, name), "utf8"),
    })),
  );
}

export function parseDocument(name: string, markdown: string): ParsedDocument {
  let title: string | null = null;
  const metadata = new Map<string, string>();
  const sections: [string, string[]][] = [];
  const warnings: string[] = [];

  for (const line of markdown.split(/\r\n|\r|\n/)) {
    const heading = HEADING.exec(line)?.groups?.["heading"];
    if (heading !== undefined) {
      sections.push([heading, []]);
      continue;
    }
    const current = sections.at(-1);
    if (current) {
      current[1].push(line);
      continue;
    }
    const titleMatch: string | undefined =
      title === null ? TITLE.exec(line)?.groups?.["title"] : undefined;
    const meta = METADATA.exec(line)?.groups;
    if (titleMatch !== undefined) {
      title = titleMatch;
    } else if (meta?.["key"] && meta["value"]) {
      metadata.set(meta["key"].trim().toLowerCase(), meta["value"]);
    } else if (line.trim()) {
      warnings.push(
        `${name}: text before the first section is ignored: ${JSON.stringify(line.trim())}`,
      );
    }
  }

  return {
    name,
    title,
    metadata,
    sections: sections.map(([heading, lines]) => [
      heading,
      lines.join("\n").trim(),
    ]),
    warnings,
  };
}

/** Non-Current documents are dropped here, before any index exists, so they can never be cited. */
export function selectEligible(documents: ParsedDocument[]): KnowledgeBase {
  return combineDocuments(documents.map(classifyDocument));
}

/** Decides whether one document is citable. Excluded documents keep no sections. */
export function classifyDocument(document: ParsedDocument): DocumentEntry {
  const warnings = [...document.warnings];
  const status = document.metadata.get("status");
  if (status === undefined) {
    warnings.push(`${document.name}: no Status header; treated as Current`);
  } else if (status.toLowerCase() !== CURRENT) {
    const excluded = ExcludedDocument.parse({
      doc: document.name,
      status,
      replacedBy: document.metadata.get("replaced by") ?? null,
    });
    return { sections: [], excluded, warnings };
  }
  if (document.sections.length === 0) {
    warnings.push(`${document.name}: no '## ' sections; nothing to index`);
  }
  const sections = toSections(document, status ?? "Current", warnings);
  return { sections, excluded: null, warnings };
}

export function combineDocuments(entries: DocumentEntry[]): KnowledgeBase {
  return KnowledgeBase.parse({
    sections: entries.flatMap((entry) => entry.sections),
    excluded: entries.flatMap((entry) =>
      entry.excluded ? [entry.excluded] : [],
    ),
    warnings: entries.flatMap((entry) => entry.warnings),
  });
}

function toSections(
  document: ParsedDocument,
  status: string,
  warnings: string[],
): Section[] {
  const seen = new Set<string>();
  return document.sections.map(([original, text]) => {
    // Preserve every section while disambiguating duplicate citation IDs.
    let heading = original;
    for (let n = 2; seen.has(heading); n++)
      heading = `${original} (${String(n)})`;
    if (heading !== original) {
      warnings.push(
        `${document.name}: duplicate heading ${JSON.stringify(original)} renamed ${JSON.stringify(heading)}`,
      );
    }
    seen.add(heading);
    return Section.parse({
      id: `${document.name}#${heading}`,
      doc: document.name,
      docTitle: document.title,
      heading,
      text,
      docStatus: status,
      effective: document.metadata.get("effective") ?? null,
    });
  });
}
