import { Inject, Injectable } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { DatabaseService } from "../database/database.service.js";
import type {
  DocumentKey,
  NewKnowledgeDocument,
  StoredDocument,
} from "../knowledge-base/knowledge-base.types.js";
import {
  combineDocuments,
  type DocumentEntry,
} from "../pipeline/ingestion/load-knowledge-base.js";
import {
  Answer,
  ExcludedDocument,
  KnowledgeBase,
  Section,
} from "../pipeline/types.js";
import type { QuestionResult } from "../pipeline/pipeline.js";
import type { JobRecord, NewJob } from "./job.types.js";

interface DocumentRow {
  name: string;
  title: string | null;
  status: string | null;
  effective: string | null;
  replacedBy: string | null;
  citable: boolean;
  warnings: string[];
  sections: { heading: string; text: string }[];
}

/** Default 15 minutes: far longer than one question, including its repair and wider retry. */
const DEFAULT_LEASE_SECONDS = 15 * 60;

/** How long a `running` job may go without a checkpoint before another worker reclaims it. */
export function jobLeaseSeconds(): number {
  const value = Number(process.env["JOB_LEASE_SECONDS"]);
  return Number.isInteger(value) && value > 0 ? value : DEFAULT_LEASE_SECONDS;
}

export class RepositoryNotFoundError extends Error {}
export class RepositoryConflictError extends Error {}

const JOB_COLUMNS = `id, knowledge_version AS "knowledgeVersion", filename, model, k, total,
  status, completed, question_errors AS "questionErrors", error,
  created_at AS "createdAt", updated_at AS "updatedAt"`;

@Injectable()
export class JobRepository {
  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
  ) {}

  async storedDocuments(keys: DocumentKey[]): Promise<DocumentKey[]> {
    if (keys.length === 0) return [];
    const result = await this.database.query<DocumentKey>(
      `SELECT name, sha256 FROM knowledge_documents
      WHERE (name, sha256) IN (SELECT * FROM unnest($1::text[], $2::text[]))`,
      [keys.map((key) => key.name), keys.map((key) => key.sha256)],
    );
    return result.rows;
  }

  /**
   * Records `version` as the ordered list of `documents` and makes it active. Documents already
   * stored under the same name and hash are left untouched, and an existing version is only reactivated.
   */
  async saveKnowledge(
    version: string,
    documents: (DocumentKey | NewKnowledgeDocument)[],
  ): Promise<void> {
    await this.database.transaction(async (client) => {
      for (const document of documents) {
        if ("entry" in document) await insertDocument(client, document);
      }
      const created = await client.query<{ inserted: boolean }>(
        `INSERT INTO knowledge_versions (id) VALUES ($1)
        ON CONFLICT (id) DO UPDATE SET activated_at = clock_timestamp()
        RETURNING (xmax = 0) AS inserted`,
        [version],
      );
      if (!created.rows[0]?.inserted) return;
      await client.query(
        `INSERT INTO knowledge_version_documents (version_id, position, document_name, document_sha256)
        SELECT $1, position - 1, name, sha256
        FROM unnest($2::text[], $3::text[]) WITH ORDINALITY AS listed(name, sha256, position)`,
        [
          version,
          documents.map((document) => document.name),
          documents.map((document) => document.sha256),
        ],
      );
    });
  }

  /** Empty for a version saved as one JSON snapshot before per-document storage. */
  async versionDocuments(version: string): Promise<StoredDocument[]> {
    const result = await this.database.query<StoredDocument>(
      `SELECT d.name, d.sha256, d.status, d.citable
      FROM knowledge_version_documents v
      JOIN knowledge_documents d ON d.name = v.document_name AND d.sha256 = v.document_sha256
      WHERE v.version_id = $1 ORDER BY v.position`,
      [version],
    );
    return result.rows;
  }

  async latestVersion(): Promise<string | null> {
    const result = await this.database.query<{ id: string }>(
      "SELECT id FROM knowledge_versions ORDER BY activated_at DESC, id DESC LIMIT 1",
    );
    return result.rows[0]?.id ?? null;
  }

  async knowledge(version: string): Promise<KnowledgeBase> {
    const result = await this.database.query<{ corpus: unknown }>(
      "SELECT corpus FROM knowledge_versions WHERE id = $1",
      [version],
    );
    if (!result.rows[0])
      throw new RepositoryNotFoundError("Knowledge-base version not found");
    // Versions ingested before per-document storage kept the whole corpus in this column.
    if (result.rows[0].corpus !== null)
      return KnowledgeBase.parse(result.rows[0].corpus);

    const documents = await this.database.query<DocumentRow>(
      `SELECT d.name, d.title, d.status, d.effective, d.replaced_by AS "replacedBy", d.citable,
        d.warnings,
        COALESCE(
          jsonb_agg(jsonb_build_object('heading', s.heading, 'text', s.text) ORDER BY s.position)
            FILTER (WHERE s.position IS NOT NULL),
          '[]'
        ) AS sections
      FROM knowledge_version_documents v
      JOIN knowledge_documents d ON d.name = v.document_name AND d.sha256 = v.document_sha256
      LEFT JOIN knowledge_sections s
        ON s.document_name = d.name AND s.document_sha256 = d.sha256
      WHERE v.version_id = $1
      GROUP BY v.position, d.name, d.sha256
      ORDER BY v.position`,
      [version],
    );
    return combineDocuments(documents.rows.map(toEntry));
  }

  async enqueue(job: NewJob): Promise<void> {
    await this.database.query(
      `INSERT INTO jobs (id, knowledge_version, filename, model, k, total)
      VALUES ($1, $2, $3, $4, $5, $6)`,
      [job.id, job.knowledgeVersion, job.filename, job.model, job.k, job.total],
    );
  }

  async job(id: string): Promise<JobRecord> {
    const result = await this.database.query<JobRecord>(
      `SELECT ${JOB_COLUMNS} FROM jobs WHERE id = $1`,
      [id],
    );
    if (!result.rows[0]) throw new RepositoryNotFoundError("Job not found");
    return result.rows[0];
  }

  async jobs(): Promise<JobRecord[]> {
    const result = await this.database.query<JobRecord>(
      `SELECT ${JOB_COLUMNS} FROM jobs ORDER BY created_at DESC LIMIT 100`,
    );
    return result.rows;
  }

  /**
   * Claims the oldest queued job, or a `running` job whose worker has not checkpointed for
   * `leaseSeconds` (it most likely died). The new claim token makes the old worker's later
   * checkpoints fail, so saved answers are kept and only unfinished questions run again.
   */
  async claim(
    leaseSeconds = jobLeaseSeconds(),
  ): Promise<{ jobId: string; token: string } | null> {
    const token = randomUUID();
    const result = await this.database.query<{ id: string }>(
      `WITH candidate AS (
      SELECT id FROM jobs
      WHERE status = 'queued'
        OR (status = 'running' AND updated_at < now() - make_interval(secs => $2))
      ORDER BY created_at, id FOR UPDATE SKIP LOCKED LIMIT 1
    ) UPDATE jobs SET status = 'running', claim_token = $1, error = NULL, updated_at = now()
      FROM candidate WHERE jobs.id = candidate.id RETURNING jobs.id`,
      [token, leaseSeconds],
    );
    return result.rows[0] ? { jobId: result.rows[0].id, token } : null;
  }

  async results(id: string): Promise<QuestionResult[]> {
    const result = await this.database.query<QuestionResult>(
      "SELECT answer, trace FROM question_results WHERE job_id = $1 ORDER BY position",
      [id],
    );
    return result.rows.map((row) => ({
      answer: Answer.parse(row.answer),
      trace: row.trace,
    }));
  }

  async saveResult(
    id: string,
    token: string,
    position: number,
    result: QuestionResult,
  ): Promise<void> {
    await this.database.transaction(async (client) => {
      const rows = await client.query<{ completed: number; total: number }>(
        `SELECT completed, total FROM jobs
        WHERE id = $1 AND status = 'running' AND claim_token = $2 FOR UPDATE`,
        [id, token],
      );
      const job = rows.rows[0];
      if (!job)
        throw new RepositoryConflictError("Worker no longer owns this job");
      if (job.completed !== position || position >= job.total)
        throw new RepositoryConflictError(
          "Results must be saved in question order",
        );
      await client.query(
        "INSERT INTO question_results(job_id, position, answer, trace) VALUES ($1, $2, $3, $4)",
        [
          id,
          position,
          JSON.stringify(result.answer),
          JSON.stringify(result.trace),
        ],
      );
      const hasError = result.trace.attempts.some((attempt) =>
        Boolean(attempt.error),
      );
      await client.query(
        `UPDATE jobs SET completed = completed + 1, question_errors = question_errors + $2, updated_at = now() WHERE id = $1`,
        [id, hasError ? 1 : 0],
      );
    });
  }

  async finish(id: string, token: string, error?: string): Promise<void> {
    const result = await this.database.query(
      `UPDATE jobs SET status = CASE
      WHEN $3::text IS NOT NULL THEN 'failed' WHEN question_errors > 0 THEN 'completed_with_errors' ELSE 'completed' END,
      error = $3, claim_token = NULL, updated_at = now()
      WHERE id = $1 AND claim_token = $2 AND status = 'running'
        AND ($3::text IS NOT NULL OR completed = total)`,
      [id, token, error ?? null],
    );
    if (!result.rowCount)
      throw new RepositoryConflictError(
        "Job is incomplete or worker no longer owns it",
      );
  }

  /** Recover a running job only after its original worker has stopped. Saved answers are retained. */
  async retry(id: string, recoverRunning = false): Promise<void> {
    await this.database.transaction(async (client) => {
      const result = await client.query<{ status: string }>(
        "SELECT status FROM jobs WHERE id = $1 FOR UPDATE",
        [id],
      );
      if (!result.rows[0]) throw new RepositoryNotFoundError("Job not found");
      const allowed = recoverRunning ? ["failed", "running"] : ["failed"];
      if (!allowed.includes(result.rows[0].status))
        throw new RepositoryConflictError("Only failed jobs can be retried");
      await client.query(
        "UPDATE jobs SET status = 'queued', error = NULL, claim_token = NULL, updated_at = now() WHERE id = $1",
        [id],
      );
    });
  }
}

/** Inserts a document and its sections, unless the same name and hash is already stored. */
async function insertDocument(
  client: PoolClient,
  document: NewKnowledgeDocument,
): Promise<void> {
  const citable = document.entry.excluded === null;
  const inserted = await client.query(
    `INSERT INTO knowledge_documents
      (name, sha256, title, status, effective, replaced_by, citable, warnings)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
    ON CONFLICT (name, sha256) DO NOTHING`,
    [
      document.name,
      document.sha256,
      document.title,
      document.status,
      document.effective,
      document.replacedBy,
      citable,
      JSON.stringify(document.entry.warnings),
    ],
  );
  if (!inserted.rowCount || !citable) return;
  await client.query(
    `INSERT INTO knowledge_sections (document_name, document_sha256, position, heading, text)
    SELECT $1, $2, position - 1, heading, text
    FROM unnest($3::text[], $4::text[]) WITH ORDINALITY AS listed(heading, text, position)`,
    [
      document.name,
      document.sha256,
      document.entry.sections.map((section) => section.heading),
      document.entry.sections.map((section) => section.text),
    ],
  );
}

/** Rebuilds what `classifyDocument` returned when the document was ingested. */
function toEntry(row: DocumentRow): DocumentEntry {
  if (!row.citable) {
    const excluded = ExcludedDocument.parse({
      doc: row.name,
      status: row.status,
      replacedBy: row.replacedBy,
    });
    return { sections: [], excluded, warnings: row.warnings };
  }
  const sections = row.sections.map(({ heading, text }) =>
    Section.parse({
      id: `${row.name}#${heading}`,
      doc: row.name,
      docTitle: row.title,
      heading,
      text,
      docStatus: row.status ?? "Current",
      effective: row.effective,
    }),
  );
  return { sections, excluded: null, warnings: row.warnings };
}
