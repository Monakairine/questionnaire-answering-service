import "reflect-metadata";
import type { Server } from "node:http";
import { randomUUID } from "node:crypto";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { Pool } from "pg";
import request from "supertest";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import { AppModule } from "../../src/app.module.js";
import { DatabaseService } from "../../src/database/database.service.js";
import { JobRepository } from "../../src/jobs/job.repository.js";
import { KnowledgeBaseService } from "../../src/knowledge-base/knowledge-base.service.js";
import { loadKnowledgeBase } from "../../src/pipeline/ingestion/load-knowledge-base.js";
import {
  LLMConfigurationError,
  LLMError,
  type LLMClient,
} from "../../src/pipeline/generation/claude-client.js";
import { WorkerModule } from "../../src/worker/worker.module.js";
import {
  LLM_CLIENT_FACTORY,
  WorkerService,
} from "../../src/worker/worker.service.js";
import {
  QuestionRoutedFakeLLMClient,
  draftReply,
} from "../core/helpers/fakes.js";

const NONE = draftReply("Not stated in the provided documents.", "none");
const ROOT = path.resolve(import.meta.dirname, "../..");
const databaseUrl = process.env["TEST_DATABASE_URL"];

describe.skipIf(!databaseUrl)("Nest API and persisted worker", () => {
  let app: INestApplication<Server>;
  let database: DatabaseService;
  let repository: JobRepository;
  let knowledge: KnowledgeBaseService;
  let worker: WorkerService;
  let admin: Pool;
  let directory: string;
  let llm: LLMClient;
  let version: string;
  const schema = `api_${randomUUID().replaceAll("-", "")}`;

  beforeAll(async () => {
    directory = await mkdtemp(path.join(tmpdir(), "mona-api-"));
    admin = new Pool({ connectionString: databaseUrl });
    await admin.query(`CREATE SCHEMA ${schema}`);
    const url = new URL(databaseUrl ?? "");
    url.searchParams.set("options", `-c search_path=${schema}`);
    vi.stubEnv("DATABASE_URL", url.toString());
    vi.stubEnv("DATA_DIR", directory);
    vi.stubEnv("API_TOKEN", "");
    const module = await Test.createTestingModule({
      imports: [AppModule, WorkerModule],
    })
      .overrideProvider(LLM_CLIENT_FACTORY)
      .useValue(() => llm)
      .compile();
    app = module.createNestApplication();
    app.useLogger(false);
    await app.init();
    database = app.get(DatabaseService);
    repository = app.get(JobRepository);
    knowledge = app.get(KnowledgeBaseService);
    worker = app.get(WorkerService);
    await database.migrate();
  });

  beforeEach(async () => {
    vi.stubEnv("API_TOKEN", "");
    await database.query(
      "TRUNCATE question_results, jobs, knowledge_versions, knowledge_sections, knowledge_documents CASCADE",
    );
    version = (await knowledge.ingest(path.join(ROOT, "knowledgebase")))
      .version;
    llm = new QuestionRoutedFakeLLMClient({}, NONE);
  });

  afterAll(async () => {
    await app.close();
    await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin.end();
    if (directory) await rm(directory, { recursive: true, force: true });
    vi.unstubAllEnvs();
  });

  async function submit(
    filename = "security-questionnaire.xlsx",
  ): Promise<string> {
    const response = await request(app.getHttpServer())
      .post("/questionnaires")
      .attach("file", path.join(ROOT, "questionnaires", filename))
      .expect(202);
    return (response.body as { job_id: string }).job_id;
  }

  test.each(["security-questionnaire.xlsx", "vendor-questionnaire.xlsx"])(
    "uploads, processes and exports %s",
    async (filename) => {
      llm = new QuestionRoutedFakeLLMClient(
        {
          B08: [
            draftReply("No", "full", [
              [
                "data-retention.md#Termination",
                "Customer documents, saved AI drafts and workflow records are deleted from production within 60 days of subscription termination.",
              ],
            ]),
          ],
          B10: [
            draftReply(
              "Partial",
              "partial",
              [
                [
                  "assurance-and-privacy.md#Penetration testing",
                  "The latest test was completed in May 2026.",
                ],
              ],
              { explanation: "Findings resolution is not stated." },
            ),
          ],
        },
        NONE,
      );
      const original = await readFile(
        path.join(ROOT, "questionnaires", filename),
      );
      const id = await submit(filename);
      await request(app.getHttpServer())
        .get(`/jobs/${id}/download`)
        .expect(409);
      expect(await worker.runOnce()).toBe(true);
      expect(await worker.runOnce()).toBe(false);
      const job = await request(app.getHttpServer())
        .get(`/jobs/${id}`)
        .expect(200);
      expect((job.body as { status: string }).status).toBe("completed");
      expect((job.body as { completed: number }).completed).toBe(
        filename.startsWith("security") ? 12 : 24,
      );
      const results = await repository.results(id);
      if (filename.startsWith("security")) {
        expect(
          results.find(({ answer }) => answer.questionId === "B08")?.answer
            .answerValue,
        ).toBe("No");
        expect(
          results.find(({ answer }) => answer.questionId === "B10")?.answer
            .status,
        ).toBe("Partial");
        expect(
          results.find(({ answer }) => answer.questionId === "B11")?.answer
            .status,
        ).toBe("Needs review");
      }
      await request(app.getHttpServer()).get(`/jobs/${id}/answers`).expect(200);
      const trace = await request(app.getHttpServer())
        .get(`/jobs/${id}/trace`)
        .expect(200);
      expect(
        (trace.body as { knowledgeBase: { version: string } }).knowledgeBase
          .version,
      ).toBe(version);
      expect((trace.body as { questions: unknown[] }).questions).toHaveLength(
        results.length,
      );
      await request(app.getHttpServer())
        .get(`/jobs/${id}/download`)
        .expect(200)
        .expect("Content-Type", /spreadsheetml/);
      expect(
        await readFile(path.join(ROOT, "questionnaires", filename)),
      ).toEqual(original);
    },
  );

  test("retries failed jobs from the saved question, without repeating it", async () => {
    const first = new QuestionRoutedFakeLLMClient({}, NONE);
    llm = {
      model: "fake",
      complete(system, prompt, schema) {
        if (!prompt.startsWith("Question B01:"))
          throw new LLMConfigurationError("Invalid test key");
        return first.complete(system, prompt, schema);
      },
    };
    const id = await submit();
    await worker.runOnce();
    expect((await repository.job(id)).status).toBe("failed");
    expect((await repository.job(id)).completed).toBe(1);
    const resumed = new QuestionRoutedFakeLLMClient({}, NONE);
    llm = resumed;
    await request(app.getHttpServer()).post(`/jobs/${id}/retry`).expect(202);
    await worker.runOnce();
    expect(resumed.callsFor("B01")).toHaveLength(0);
    expect((await repository.job(id)).status).toBe("completed");
    await request(app.getHttpServer()).post(`/jobs/${id}/retry`).expect(409);
  });

  test("reports question-level model failures in the job status", async () => {
    llm = {
      model: "fake",
      complete() {
        throw new LLMError("Provider unavailable");
      },
    };
    const id = await submit();
    await worker.runOnce();
    const job = await repository.job(id);
    expect(job.status).toBe("completed_with_errors");
    expect(job.questionErrors).toBe(job.total);
  });

  test("validates uploads, versions and k before queuing", async () => {
    await request(app.getHttpServer()).post("/questionnaires").expect(422);
    await request(app.getHttpServer())
      .post("/questionnaires")
      .attach("file", Buffer.from("bad"), "bad.xlsx")
      .expect(422);
    await request(app.getHttpServer())
      .post("/questionnaires")
      .field("k", "0")
      .attach(
        "file",
        path.join(ROOT, "questionnaires/security-questionnaire.xlsx"),
      )
      .expect(422);
    await request(app.getHttpServer())
      .post("/questionnaires")
      .field("knowledge_version", "missing")
      .attach(
        "file",
        path.join(ROOT, "questionnaires/security-questionnaire.xlsx"),
      )
      .expect(404);
    expect(await repository.jobs()).toHaveLength(0);
  });

  test("protects endpoints when a token is configured, while health remains public", async () => {
    vi.stubEnv("API_TOKEN", "test-secret");
    await request(app.getHttpServer()).get("/jobs").expect(401);
    await request(app.getHttpServer()).get("/health").expect(200);
    await request(app.getHttpServer())
      .get("/jobs")
      .set("Authorization", "Bearer test-secret")
      .expect(200);
    await request(app.getHttpServer())
      .get(`/jobs/${randomUUID()}`)
      .set("Authorization", "Bearer test-secret")
      .expect(404);
    await request(app.getHttpServer())
      .get("/jobs/not-a-uuid")
      .set("Authorization", "Bearer test-secret")
      .expect(400);
  });

  test("exposes current corpus metadata and fails clearly when no corpus exists", async () => {
    const response = await request(app.getHttpServer())
      .get("/knowledge-base")
      .expect(200);
    expect(
      (
        response.body as { excluded_documents: { doc: string }[] }
      ).excluded_documents.at(0)?.doc,
    ).toBe("data-retention-2025-archived.md");
    await database.query("DELETE FROM knowledge_versions");
    await request(app.getHttpServer()).get("/knowledge-base").expect(409);
    await request(app.getHttpServer())
      .post("/questionnaires")
      .attach(
        "file",
        path.join(ROOT, "questionnaires/security-questionnaire.xlsx"),
      )
      .expect(409);
  });
  test("a stored version returns the same knowledge base as reading the files", async () => {
    expect(await repository.knowledge(version)).toEqual(
      await loadKnowledgeBase(path.join(ROOT, "knowledgebase")),
    );
  });

  test("re-ingesting parses only changed files and keeps the previous version intact", async () => {
    const kb = await mkdtemp(path.join(tmpdir(), "mona-kb-"));
    try {
      await cp(path.join(ROOT, "knowledgebase"), kb, { recursive: true });
      const unchanged = await knowledge.ingest(kb);
      expect(unchanged).toMatchObject({ version, added: [], changed: [] });
      expect(unchanged.unchanged).toHaveLength(8);

      const policy = path.join(kb, "data-retention.md");
      await writeFile(
        policy,
        (await readFile(policy, "utf8")).replace(
          "within 60 days",
          "within 90 days",
        ),
      );
      await rm(path.join(kb, "operations-and-support.md"));
      const next = await knowledge.ingest(kb);

      expect(next).toMatchObject({
        added: [],
        changed: ["data-retention.md"],
        removed: ["operations-and-support.md"],
      });
      expect(next.unchanged).toHaveLength(6);
      expect(next.version).not.toBe(version);
      const termination =
        (id: string) =>
        (corpus: Awaited<ReturnType<typeof repository.knowledge>>) =>
          corpus.sections.find((section) => section.id === id)?.text;
      const retention = termination("data-retention.md#Termination");
      expect(retention(await repository.knowledge(version))).toContain(
        "within 60 days",
      );
      expect(retention(await repository.knowledge(next.version))).toContain(
        "within 90 days",
      );
      expect(
        (await repository.knowledge(next.version)).sections.some(
          (section) => section.doc === "operations-and-support.md",
        ),
      ).toBe(false);
      expect((await repository.knowledge(next.version)).excluded).toEqual([
        {
          doc: "data-retention-2025-archived.md",
          status: "Superseded",
          replacedBy: "data-retention.md",
        },
      ]);
    } finally {
      await rm(kb, { recursive: true, force: true });
    }
  });
});
