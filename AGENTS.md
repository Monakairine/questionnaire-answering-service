# Questionnaire answering service

Read [README.md](README.md) for the service.

## Architecture

- Keep controllers thin, coordinate requests in services, and keep SQL in the job repository.
- Keep the questionnaire steps as functions under `src/pipeline/`; Nest wires the API and worker.
- API submission queues work; only the worker calls the model. Pin each job to a knowledge-base version and checkpoint each answer.
- Use a dedicated PostgreSQL test database for integration tests; never clear application data.
- Run `npm run check` before a PR. Tests using `TEST_DATABASE_URL` must run for persistence/API changes.

## Questionnaire workflow

- Support both example Excel layouts. Preserve the original workbooks and write answers to a copy. Preserve existing sheets, formulas, formatting, and dropdowns.
- Use `knowledgebase/` as the only source for questionnaire answers.
- Keep citations traceable to the original document and section. Use current policies and flag missing or partial evidence for review. Make clear what each citation check verifies.
- When changing the workflow, exercise both workbook layouts and check a case with an archived policy, a partial answer, and an unanswered question. Report which checks ran and their results.

## Code comments

- Prefer clear names and small functions. Use comments for business rules, compatibility workarounds, and consequences that are hard to infer from the code.
- Write one or two short sentences in plain English. Describe the current constraint so the comment makes sense to someone new to the code.
- Add JSDoc when callers need to know about a side effect, an exception, or a parameter's unit or constraint. Use names and types for information already visible in the signature.

## Git and review

- Land every change through a pull request. Never commit or push directly to `main`: work on a topic branch named `<type>/<short-topic>`, then open a PR. Merge only when the user asks.
- Keep commits scoped to one logical change. Use an imperative subject in the form `<type>(<scope>): <outcome>` and explain the motivation when it helps the reviewer.
- For local commits, follow the [commit workflow](.claude/skills/commit/SKILL.md). For pull requests, follow the [PR workflow](.claude/skills/pr-create/SKILL.md).
- In pull requests, explain the outcome, why the change matters, and how it was verified. Describe trade-offs and limitations when they affect the review.
