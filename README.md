# Questionnaire Answering Service (TypeScript + NestJS)

Upload an Excel questionnaire, follow its progress and download a completed copy with an **Answer review** sheet and a JSON trace. Answers use only current documents from the knowledge base. The original workbook is preserved.

It runs a versioned knowledge base, a PostgreSQL job queue, a separate worker and per-question checkpoints. It is a local, single-tenant demonstration, not a production deployment.

[questionnaire-answerer-langgraph](https://github.com/Monakairine/questionnaire-answerer-langgraph) solves the same problem as a study of LangGraph. It is a CLI in which each question runs as a LangGraph graph, and it adds an evaluation set of 20 hand-written questions that measures answer quality.

## Architecture

```text
                         ┌──────────────────────────────┐
           user  ──────► │  API  (NestJS, :8001)        │
      (Swagger / curl)   │  upload .xlsx → create job   │
                         │  progress + download         │
                         └───────┬──────────────┬───────┘
                                 │              │
                     save .xlsx  │              │ insert job
                                 ▼              ▼
                 ┌──────────────────┐   ┌──────────────────────────┐
                 │  files volume    │   │  PostgreSQL              │
                 │  upload,         │   │  jobs, question_results  │
                 │  answered .xlsx, │   │  knowledge base by doc   │
                 │  trace .json     │   │  (sha256, sections,      │
                 └────────▲─────────┘   │   versions)              │
                          │             └───▲──────────────▲───────┘
                          │                 │              │
                          │   claim job,    │              │ migrate +
                          │   save answers  │              │ ingest .md
                          │                 │              │
                 ┌────────┴─────────────────┴───┐   ┌──────┴────────────┐
                 │  Worker                      │   │  Init (runs once) │
                 │  BM25 in memory → draft →    │   │  knowledgebase/   │
                 │  check citations → status    │   │  → hash per file  │
                 └──────────────┬───────────────┘   └───────────────────┘
                                │
                                │ /v1/messages
                                ▼
                         ┌──────────────────┐
                         │  Claude API      │  ── external
                         └──────────────────┘

  Docker Compose runs db, init, api and worker.
```

1. **Init** runs once at startup: it applies the migrations and stores `knowledgebase/` in PostgreSQL, with a sha256 per file.
2. The **API** saves the uploaded workbook, queues a job pinned to the active knowledge-base version and returns immediately.
3. The **worker** claims the job and builds BM25 from that version's sections. For each question it calls Claude, checks the citations, decides the status and saves the answer.
4. The worker then writes the answered workbook and trace to the files volume, and the API serves them for download.

## Run with Docker

Requirements: Docker Desktop running. No local Node installation is needed for this route.

```bash
cp -n .env.example .env
# Set ANTHROPIC_API_KEY in .env before processing a real questionnaire.
docker compose up -d --build
```

- API and interactive Swagger: http://localhost:8001/docs
- Health: http://localhost:8001/health (checks the database, not worker availability)
- PostgreSQL: localhost:5432, database `database`, user `postgres`, password `postgres` (set `POSTGRES_PASSWORD` in `.env` to change it; it applies when the database volume is first created).

The API uses port 8001; PostgreSQL uses its standard port 5432. This database port must be free on your machine. The `init` container applies the migration and ingests `knowledgebase/` before the API and worker start. No paid model requests occur until you submit a questionnaire.

```bash
docker compose ps
docker compose logs -f worker
docker compose down
```

`down` preserves database and file volumes. The database, API and worker restart automatically unless you stop them. If the database is briefly unavailable, the worker logs the error and polls again instead of exiting. Set `API_TOKEN` to require `Authorization: Bearer <token>` on data endpoints; `/health` stays public. Swagger's **Authorize** button accepts this token. This token does not provide per-user access control. Without `API_TOKEN`, the API logs a warning at startup.

The containers run as the unprivileged `node` user.

## Try a questionnaire

In Swagger, open **POST /questionnaires → Try it out**, select `questionnaires/security-questionnaire.xlsx` or `questionnaires/vendor-questionnaire.xlsx`, leave `k` at 5 and `knowledge_version` empty, then execute. Submission validates the workbook and queues a job; it does not wait for Claude.

Copy the returned `job_id` into **GET /jobs/{id}**. Once its status is `completed` or `completed_with_errors`, use `/download` for Excel and `/trace` for JSON. `/answers` shows checkpointed answers while the job runs.

```bash
curl -F 'file=@questionnaires/security-questionnaire.xlsx' http://localhost:8001/questionnaires
curl http://localhost:8001/jobs
```

| Method | Endpoint              | Purpose                                                                                        |
| ------ | --------------------- | ---------------------------------------------------------------------------------------------- |
| GET    | `/health`             | Database connectivity                                                                          |
| GET    | `/knowledge-base`     | Active version, its documents with their sha256, eligible section count and excluded documents |
| POST   | `/questionnaires`     | Validate upload and enqueue a job                                                              |
| GET    | `/jobs`               | Most recent jobs                                                                               |
| GET    | `/jobs/{id}`          | Status, progress and errors                                                                    |
| GET    | `/jobs/{id}/answers`  | Saved answers and per-question traces                                                          |
| GET    | `/jobs/{id}/download` | Completed Excel copy                                                                           |
| GET    | `/jobs/{id}/trace`    | Full JSON trace                                                                                |
| POST   | `/jobs/{id}/retry`    | Resume a failed job from its saved answers                                                     |

## Run Node locally

Use Node 24 or newer and npm. Run PostgreSQL in Docker, with the API and worker on your machine:

```bash
npm ci
cp -n .env.example .env
# Set ANTHROPIC_API_KEY in .env.
docker compose up -d db
npm run build
npm run db:migrate
npm run kb:ingest -- knowledgebase
npm start
```

In a second terminal in the same folder:

```bash
npm run worker
```

`npm run start:dev` watches TypeScript, rebuilds it and restarts the API when compiled files change. Rebuild and restart the worker after editing its code. API and worker load `.env` separately. `npm run worker -- --once` processes at most one queued job.

To load changed policies, run `npm run kb:ingest -- knowledgebase`. For containers, rebuild the image and rerun init: `docker compose up -d --build`. The command prints which documents were added, changed or removed since the active version; files whose name and sha256 are already stored are not parsed again. Existing jobs keep the immutable version selected at submission; new jobs use the most recently ingested version. Re-ingesting unchanged files reactivates the existing version.

## Reading the code

```text
src/
  main.ts                     starts the HTTP application and Swagger
  app.module.ts               connects HTTP feature modules
  service.module.ts           shares storage and knowledge-base providers
  commands.ts                 migration, ingestion and manual recovery commands
  questionnaires/             upload controller and submission service
  jobs/                       job endpoints, service and database repository
  knowledge-base/              ingestion/version service and metadata endpoint
  database/                   PostgreSQL connection and versioned SQL migrations
  files/                      workbook validation and local artifact paths
  config/                     HTTP authentication/error handling
  worker/                     separate entry point and background job execution
  pipeline/
    pipeline.ts               calls the steps in order
    types.ts                  shared types and runtime schemas
    ingestion/                read Markdown, filter Current, split by heading
    retrieval/                BM25 evidence selection
    generation/               Claude client, prompt, schema and repair attempt
    verification/             citation checks and final status rules
    workbook/                 Excel reading and export
    reporting/                trace generation
```

Follow this request path:

```text
main → AppModule → QuestionnairesController → QuestionnairesService
     → JobRepository.enqueue → HTTP 202

worker/main → WorkerService.runOnce → JobRepository.claim
     → load the job's knowledge snapshot and build/reuse BM25
     → runPrepared → for each unfinished question:
          retrieve → draft (and retry if needed) → validate → decide
          → save answer + trace in PostgreSQL
     → export Excel + trace → mark job complete
```

The organization follows common NestJS conventions: feature modules, thin HTTP entry points, constructor-injected services, a repository for persistence and an explicit orchestration method. It leaves out a message broker, GraphQL and a generic task-runner abstraction because this workflow does not need them.

Nest owns application wiring and HTTP. The business steps stay ordinary functions: the pipeline is readable without understanding decorators. Zod validates untrusted model output and persisted domain values; TypeScript types alone cannot validate data at runtime.

References: [Nest modules](https://docs.nestjs.com/modules), [providers](https://docs.nestjs.com/providers), [standalone applications](https://docs.nestjs.com/standalone-applications).

## Persistence and recovery

PostgreSQL stores the knowledge base, `jobs`, `question_results` and `schema_migrations`. Files are stored in a shared Docker volume, separated by generated job UUID. No vector database or Redis is required: retrieval is BM25, and PostgreSQL also owns the job queue.

The knowledge base is stored per document:

| Table                         | One row per                        | Holds                                                                              |
| ----------------------------- | ---------------------------------- | ---------------------------------------------------------------------------------- |
| `knowledge_documents`         | Markdown file and content sha256   | title, `Status`, `Effective`, `Replaced by`, whether it is citable, parse warnings |
| `knowledge_sections`          | `##` section of a citable document | heading, verbatim text and the citation ID `<file>.md#<Heading>`                   |
| `knowledge_versions`          | ingested version                   | activation time; ID is a sha256 of the listed file names and hashes                |
| `knowledge_version_documents` | document in a version              | which document rows the version lists, in file-name order                          |

Document rows are never updated. A changed file becomes a new row, so a pinned version still returns the text its jobs were answered from, and an unchanged file is stored once however many versions list it. Sections are stored only for Current documents: archived text never enters `knowledge_sections`. A file deleted from `knowledgebase/` is left out of the next version. Versions ingested before this layout keep their single JSON snapshot in `knowledge_versions.corpus` and still load.

Workers claim jobs with `FOR UPDATE SKIP LOCKED`. Claim tokens prevent an old worker from checkpointing after ownership changes. Results are saved in order, one transaction per question. A resumed job skips saved questions and can regenerate final artifacts without asking those questions again.

- `completed`: finished without recorded attempt errors; it may still contain Partial/Needs review answers.
- `completed_with_errors`: output exists, but at least one model/formatting attempt recorded an error, even if a later attempt recovered.
- `failed`: the run stopped, for example because configuration or storage failed. Its saved results remain available.

A `running` job whose worker has not saved a checkpoint for 15 minutes (`JOB_LEASE_SECONDS`) is reclaimed by the next free worker, which resumes after the saved answers. A worker that is alive but slower than the lease loses ownership: its later checkpoints are rejected. To resume a job sooner, **stop the original worker first**, then run:

```bash
npm run jobs:recover -- JOB_ID
# Docker equivalent, after stopping the original worker:
docker compose run --rm worker node dist/commands.js recover JOB_ID
docker compose up -d worker
```

This preserves saved answers, but does not guarantee exactly-once model calls: a crash after Claude replies but before the checkpoint commits may repeat that question. HTTP retry accepts only `failed` jobs; manual recovery also accepts `running` jobs.

## Answer guarantees and limits

- Both example workbook layouts are supported. Original files remain untouched; formulas, formatting and dropdowns are preserved by the existing export implementation.
- Non-Current documents are excluded at ingestion, before their sections are stored or indexed. A missing status currently counts as Current with a warning, matching the original workflow.
- Sections retain original text and IDs built from filename and heading. BM25 is built once per cached knowledge version in each worker.
- Each question sends the top 5 sections, with one wider search up to 10 if the draft reports no coverage. Invalid structured responses get one repair attempt.
- Code validates that every citation belongs to a current section sent to the model and that its quote appears there (with whitespace/typographic normalization), with at least four words. This proves provenance, **not that the quote logically supports the answer**.
- Full coverage and valid citations → Keep; partial coverage and valid citations → Partial; missing evidence or invalid citations → Needs review. Low confidence adds Check to surviving answers. Explicit “not stated” responses are never kept.
- The trace records retrieval, prompt size, attempts, citations, status, stage timings and the pinned knowledge version.

Known limits: parsed documents are reused by name and sha256, so a change to the Markdown parser or to which statuses are citable applies only to files whose content changed; document rows that no version lists are never deleted; header detection is rule-based; BM25 can miss paraphrases; dropdown Partial represents evidence coverage as in the original project; review-sheet detail is inherited from the TypeScript exporter, with full drafts in the trace. The service has no tenant isolation, object storage, cost budget, rate-limit scheduler or semantic entailment judge. Questions are sequential within each job. Uploads are limited to 10 MB compressed and 100 MB declared expanded ZIP size. Shared-volume storage assumes API and workers can access the same filesystem.

## Verification

```bash
npm run check
```

Core tests are offline. PostgreSQL-backed service tests run when `TEST_DATABASE_URL` points to a **dedicated test database**; they clear test tables. CI supplies its own PostgreSQL service:

```bash
TEST_DATABASE_URL=postgresql://postgres:postgres@localhost:5432/database_test npm run check
```

Never point integration tests at a database containing work you want to keep. See [verification results](docs/verification.md) for the checks run on this implementation. `npm run eval` is the opt-in, paid Claude evaluation inherited from the original TypeScript project; it is not part of CI.
