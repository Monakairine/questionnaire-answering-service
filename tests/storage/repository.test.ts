import { createHash, randomUUID } from "node:crypto";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { DatabaseService } from "../../src/database/database.service.js";
import { JobRepository } from "../../src/jobs/job.repository.js";
import type { NewKnowledgeDocument } from "../../src/knowledge-base/knowledge-base.types.js";
import {
  classifyDocument,
  parseDocument,
} from "../../src/pipeline/ingestion/load-knowledge-base.js";
import type { QuestionResult } from "../../src/pipeline/pipeline.js";

const databaseUrl = process.env["TEST_DATABASE_URL"];
const suite = databaseUrl ? describe : describe.skip;
let database: DatabaseService;
let repository: JobRepository;

suite("PostgreSQL repository", () => {
  beforeAll(async () => {
    vi.stubEnv("DATABASE_URL", databaseUrl);
    database = new DatabaseService();
    repository = new JobRepository(database);
    await database.migrate();
  });
  beforeEach(async () => {
    await database.query(
      "TRUNCATE question_results, jobs, knowledge_versions, knowledge_sections, knowledge_documents CASCADE",
    );
    await repository.saveKnowledge("version-one", []);
  });
  afterAll(async () => {
    await database.onModuleDestroy();
    vi.unstubAllEnvs();
  });

  async function claim() {
    const claimed = await repository.claim();
    if (!claimed) throw new Error("Expected a queued job");
    return claimed;
  }

  async function enqueue(total = 1) {
    const id = randomUUID();
    await repository.enqueue({
      id,
      knowledgeVersion: "version-one",
      filename: "test.xlsx",
      model: "fake",
      k: 5,
      total,
    });
    return id;
  }

  it("allows only one concurrent worker to claim a queued job", async () => {
    const id = await enqueue();
    const claims = await Promise.all([
      repository.claim(),
      repository.claim(),
      repository.claim(),
    ]);
    expect(claims.filter(Boolean)).toHaveLength(1);
    expect(claims.find(Boolean)?.jobId).toBe(id);
  });

  it("reclaims a running job only after its lease expires, keeping saved answers", async () => {
    const id = await enqueue(2);
    const first = await claim();
    await repository.saveResult(id, first.token, 0, result());

    expect(await repository.claim(60)).toBeNull();
    await database.query(
      "UPDATE jobs SET updated_at = now() - interval '2 minutes' WHERE id = $1",
      [id],
    );
    const second = await repository.claim(60);

    expect(second?.jobId).toBe(id);
    expect(await repository.results(id)).toHaveLength(1);
    await expect(
      repository.saveResult(id, first.token, 1, result()),
    ).rejects.toThrow("Worker no longer owns this job");
  });

  it("keeps each version's documents and reactivates a previously loaded version", async () => {
    const first = document("policy.md", "Data is kept for 30 days.");
    const second = document("policy.md", "Data is kept for 60 days.");
    await repository.saveKnowledge("version-two", [first]);
    await repository.saveKnowledge("version-three", [second]);
    expect(await repository.latestVersion()).toBe("version-three");

    expect(texts(await repository.knowledge("version-two"))).toEqual([
      "Data is kept for 30 days.",
    ]);
    expect(texts(await repository.knowledge("version-three"))).toEqual([
      "Data is kept for 60 days.",
    ]);
    await repository.saveKnowledge("version-two", [first]);
    expect(await repository.latestVersion()).toBe("version-two");
  });

  it("stores an unchanged document once and reuses it by name and hash", async () => {
    const policy = document("policy.md", "Backups run daily.");
    await repository.saveKnowledge("version-two", [policy]);
    expect(await repository.storedDocuments([policy])).toEqual([
      { name: "policy.md", sha256: policy.sha256 },
    ]);
    await repository.saveKnowledge("version-three", [
      { name: policy.name, sha256: policy.sha256 },
    ]);

    const rows = await database.query<{ documents: string; sections: string }>(
      `SELECT (SELECT count(*) FROM knowledge_documents) AS documents,
        (SELECT count(*) FROM knowledge_sections) AS sections`,
    );
    expect(rows.rows[0]).toEqual({ documents: "1", sections: "1" });
    expect(texts(await repository.knowledge("version-three"))).toEqual([
      "Backups run daily.",
    ]);
  });

  it("stores no sections for an excluded document but reports why it was excluded", async () => {
    const archived = document(
      "old.md",
      "Data is kept for 30 days.",
      "Status: Superseded\nReplaced by: policy.md",
    );
    await repository.saveKnowledge("version-two", [archived]);

    const sections = await database.query(
      "SELECT 1 FROM knowledge_sections WHERE document_name = 'old.md'",
    );
    expect(sections.rowCount).toBe(0);
    const corpus = await repository.knowledge("version-two");
    expect(corpus.sections).toEqual([]);
    expect(corpus.excluded).toEqual([
      { doc: "old.md", status: "Superseded", replacedBy: "policy.md" },
    ]);
    expect(await repository.versionDocuments("version-two")).toEqual([
      {
        name: "old.md",
        sha256: archived.sha256,
        status: "Superseded",
        citable: false,
      },
    ]);
  });

  it("still loads a version saved as one JSON snapshot before per-document storage", async () => {
    await database.query(
      "INSERT INTO knowledge_versions (id, corpus) VALUES ($1, $2)",
      [
        "legacy",
        JSON.stringify({ sections: [], excluded: [], warnings: ["legacy"] }),
      ],
    );
    expect((await repository.knowledge("legacy")).warnings).toEqual(["legacy"]);
    expect(await repository.versionDocuments("legacy")).toEqual([]);
  });

  it("retains saved answers on retry and rejects stale worker checkpoints", async () => {
    const id = await enqueue(2);
    const first = await claim();
    await repository.saveResult(id, first.token, 0, result());
    await repository.finish(id, first.token, "provider down");
    await repository.retry(id);
    expect((await repository.results(id)).length).toBe(1);
    const second = await claim();
    await expect(
      repository.saveResult(id, first.token, 1, result()),
    ).rejects.toThrow("no longer owns");
    await expect(
      repository.saveResult(id, second.token, 0, result()),
    ).rejects.toThrow("question order");
    await repository.saveResult(id, second.token, 1, result());
    await repository.finish(id, second.token);
    expect((await repository.job(id)).status).toBe("completed");
  });

  it("reports completed_with_errors when a model attempt failed", async () => {
    const id = await enqueue();
    const owned = await claim();
    const output = result();
    output.trace.attempts = [
      {
        kind: "draft",
        k: 5,
        sectionIds: [],
        model: null,
        reply: null,
        error: "rate limited",
      },
    ];
    await repository.saveResult(id, owned.token, 0, output);
    await repository.finish(id, owned.token);
    expect((await repository.job(id)).status).toBe("completed_with_errors");
  });

  it("does not mark an incomplete job complete and requires explicit recovery of running jobs", async () => {
    const id = await enqueue();
    const owned = await claim();
    await expect(repository.finish(id, owned.token)).rejects.toThrow(
      "incomplete",
    );
    await expect(repository.retry(id)).rejects.toThrow("Only failed");
    await repository.retry(id, true);
    expect((await repository.job(id)).status).toBe("queued");
  });
});

function result(): QuestionResult {
  return {
    answer: {
      questionId: "A01",
      sheet: "Questions",
      answerCell: "B2",
      status: "Needs review",
      answerValue: null,
      explanationValue: null,
      coverage: "none",
      confidence: "low",
      checks: [],
      flags: [],
      reviewReason: "Missing evidence",
    },
    trace: {
      id: "A01",
      sheet: "Questions",
      question: "Question?",
      answerCell: "B2",
      retrieved: [],
      promptChars: 0,
      attempts: [],
      citationChecks: [],
      timingsMs: { retrieve: 0, draft: 0, decide: 0 },
      status: "Needs review",
      answer: null,
      explanation: null,
      flags: [],
      reviewReason: "Missing evidence",
    },
  };
}

/** A one-section document; `sha256` only has to differ when the text differs. */
function document(
  name: string,
  text: string,
  header = "Status: Current",
): NewKnowledgeDocument {
  const parsed = parseDocument(
    name,
    `# Title\n\n${header}\n\n## Rule\n\n${text}\n`,
  );
  return {
    name,
    sha256: createHash("sha256").update(`${header}\n${text}`).digest("hex"),
    title: parsed.title,
    status: parsed.metadata.get("status") ?? null,
    effective: null,
    replacedBy: parsed.metadata.get("replaced by") ?? null,
    entry: classifyDocument(parsed),
  };
}

function texts(corpus: { sections: { text: string }[] }): string[] {
  return corpus.sections.map((section) => section.text);
}
