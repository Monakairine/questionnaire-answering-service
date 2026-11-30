# Verification — 2026-11-18 (per-document knowledge base)

`TEST_DATABASE_URL=postgresql://…/database_test npm run check` passed against PostgreSQL 17 in Docker:

- ESLint, Prettier, strict TypeScript and production build.
- **252 tests passed across 18 files** (247 on `develop` before this change), none skipped.
- A version loaded from the database equals the knowledge base read from `knowledgebase/`.
- Re-ingesting unchanged files keeps the same version and parses nothing; changing `data-retention.md` and deleting `operations-and-support.md` reports one changed and one removed document, while the earlier version still returns the 60-day text.
- The archived retention policy is stored as a non-citable document with no sections and is still reported as excluded.
- Both supplied workbook layouts still process end to end through the API and worker (B08, B10 Partial, B11 Needs review).

Upgrade path, checked by hand on a new database: migration 001 only, plus a JSON-snapshot version and a job pinned to it, then `node dist/commands.js migrate` and `ingest knowledgebase` twice. Migration 002 applied, the old version kept its snapshot, the first ingest added 8 documents (25 sections, none from the archived file) and the second reported 8 unchanged with the same version ID.

Not run for this change: `docker compose up`, and the paid `npm run eval`.

# Verification — 2026-11-15

`TEST_DATABASE_URL=postgresql://…/mona_storage_test npm run check` passed:

- ESLint, Prettier, strict TypeScript and production build.
- **241 tests passed across 17 files**, including actual PostgreSQL and Nest HTTP tests.
- Both supplied workbook layouts: read, process, export and download; original files preserved. Existing core checks cover formulas, dropdowns and review sheets.
- Archived retention policy excluded; B08 answers No using the current policy; B10 remains Partial; B11 is Needs review.
- Per-question checkpoints, failed-job retry without repeating saved questions, concurrent claim ownership, stale-worker rejection, immutable knowledge snapshots and reactivation.
- Optional bearer authentication, invalid uploads, missing jobs, and artifact readiness.
- Question-level provider failures are visible as completed_with_errors.

`docker compose build` and `docker compose up -d` passed with Node 24 and PostgreSQL 17. The migration and ingestion container exited successfully. API and worker remained running. Live local GET requests to `/health`, `/knowledge-base` and `/docs-json` returned successfully; the OpenAPI document contains all nine route paths.

Model responses in tests are fakes. No paid Anthropic request or live evaluation was made for this change. This validates deterministic behavior and integration, not real-model answer quality.

The dependency audit reports moderate findings inherited through ExcelJS/uuid (production) and development tooling. The production uuid advisory concerns buffer handling in v3/v5/v6; this application uses Node's randomUUID for job ownership. No forced dependency downgrade was applied. Review dependencies before external deployment.

Uploads have a ZIP preflight based on declared uncompressed sizes. It is not a sandbox or an independently enforced decompression byte budget. The service is documented and bound as a local, single-tenant demonstration.
