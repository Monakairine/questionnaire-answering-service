// Ask the LLM for a draft answer built only from the evidence sent for this question.
// The JSON schema limits citations to those sections and dropdown answers to the cell's options;
// citations are still validated afterwards, because a schema cannot tell whether a quote is real.
import { LLMError, type LLMClient } from "./claude-client.js";
import {
  Draft,
  Status,
  type Evidence,
  type JsonSchema,
  type Question,
} from "../types.js";
import { MIN_QUOTE_WORDS } from "../verification/validate-citations.js";
import type { AttemptTrace } from "../reporting/write-trace.js";

export const SYSTEM_PROMPT = `You answer one question from a customer security or vendor questionnaire on behalf of the
company, using ONLY the knowledge-base sections provided in the request.

Rules:
- Use only the provided sections. Never use outside knowledge, assumptions or typical
  industry practice. If the sections do not answer the question, say so.
- Every factual claim must be supported by a citation: the section ID exactly as given and a
  quote copied word for word from that section (a full sentence or a contiguous part of one,
  at least ${String(MIN_QUOTE_WORDS)} words).
- coverage:
  - "full": the sections answer every part of the question.
  - "partial": they answer some parts, or answer it with an important qualification, but leave
    something the question asks about unstated.
  - "none": they do not answer the question. Then give the answer the request specifies for
    missing evidence, explain the gap, and give no citations.
- confidence: "high" when the quotes state the answer directly; "medium" when it takes a
  small inference; "low" when the support is indirect or you are unsure.
- If the question assumes something the sections contradict (a false premise), answer
  according to the sections (for example "No") and describe the contradiction in
  premiseIssue. Otherwise leave premiseIssue empty.
- explanation: one to three sentences a reviewer can check against the quotes, including any
  qualification the customer should know.
- Reply with the JSON object only.
`;

export const FREE_TEXT_INSTRUCTION =
  "Answer in one to three plain sentences suitable for a questionnaire cell.";
export const NOT_STATED = "Not stated in the provided documents.";

/** This error message may be sent to the model in a repair prompt. */
export class DraftParseError extends Error {
  override name = "DraftParseError";
}

export interface Prompt {
  system: string;
  user: string;
  schema: JsonSchema;
}

export interface DraftResult {
  draft: Draft | null;
  error: string | null;
  attempts: AttemptTrace[];
  promptChars: number;
}

/**
 * Makes at most one repair attempt. An `LLMError` ends with no draft; any other error,
 * including `LLMConfigurationError`, is thrown and stops the run.
 */
export async function draftAnswer(
  llm: LLMClient,
  question: Question,
  evidence: Evidence[],
  k: number,
): Promise<DraftResult> {
  const prompt = buildPrompt(question, evidence);
  const promptChars = prompt.system.length + prompt.user.length;
  const sectionIds = evidence.map(({ section }) => section.id);
  const attempts: AttemptTrace[] = [];
  let current = prompt;
  for (const kind of ["draft", "repair"] as const) {
    let reply: string;
    let model: string;
    try {
      ({ text: reply, model } = await llm.complete(
        current.system,
        current.user,
        current.schema,
      ));
    } catch (error) {
      if (!(error instanceof LLMError)) throw error;
      attempts.push({
        kind,
        k,
        sectionIds,
        model: null,
        reply: null,
        error: error.message,
      });
      return {
        draft: null,
        error: `Model error: ${error.message}`,
        attempts,
        promptChars,
      };
    }
    try {
      const draft = parseDraft(reply);
      attempts.push({ kind, k, sectionIds, model, reply, error: null });
      return { draft, error: null, attempts, promptChars };
    } catch (error) {
      if (!(error instanceof DraftParseError)) throw error;
      attempts.push({
        kind,
        k,
        sectionIds,
        model,
        reply,
        error: error.message,
      });
      current = buildRepairPrompt(prompt, reply, error.message);
    }
  }
  return {
    draft: null,
    error: "The model did not return a valid draft after one repair attempt.",
    attempts,
    promptChars,
  };
}

export function buildPrompt(question: Question, evidence: Evidence[]): Prompt {
  const sectionIds = evidence.map(({ section }) => section.id);
  const answerFormat = answerInstruction(question.options);
  const sections =
    evidence.map(renderSection).join("\n\n") || "(no sections found)";
  const user =
    `Question ${question.id}: ${question.text}\n\n` +
    `${answerFormat}\n\n` +
    `Knowledge-base sections:\n\n${sections}`;
  return {
    system: SYSTEM_PROMPT,
    user,
    schema: draftSchema(question.options, sectionIds),
  };
}

// The no-evidence answer must be one the schema allows: a dropdown only accepts its options.
function answerInstruction(options: string[] | null): string {
  if (!options?.length) {
    return `${FREE_TEXT_INSTRUCTION} If the sections do not answer the question, answer "${NOT_STATED}"`;
  }
  const choice = `Answer with exactly one of: ${options.join(", ")}.`;
  return options.includes(Status.NeedsReview)
    ? `${choice} If the sections do not answer the question, answer "${Status.NeedsReview}".`
    : choice;
}

export function buildRepairPrompt(
  original: Prompt,
  invalidReply: string,
  error: string,
): Prompt {
  const user =
    `${original.user}\n\n` +
    `Your previous reply was not valid:\n${invalidReply}\n\n` +
    `Problem: ${error}\n` +
    "Reply again with only a JSON object that matches the schema.";
  return { ...original, user };
}

/** @throws {DraftParseError} If the reply is not JSON or does not match the draft schema. */
export function parseDraft(reply: string): Draft {
  let payload: unknown;
  try {
    payload = JSON.parse(stripCodeFence(reply));
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new DraftParseError(`reply is not valid JSON (${reason})`);
  }
  if (
    typeof payload !== "object" ||
    payload === null ||
    Array.isArray(payload)
  ) {
    throw new DraftParseError("reply must be a JSON object");
  }
  const fields: Record<string, unknown> = { ...payload };
  if (fields["premiseIssue"] === "") fields["premiseIssue"] = null;

  const result = Draft.safeParse(fields);
  if (!result.success) {
    const problems = result.error.issues
      .map((issue) => `${issue.path.join(".") || "reply"}: ${issue.message}`)
      .join("; ");
    throw new DraftParseError(
      `reply does not match the draft schema (${problems})`,
    );
  }
  return result.data;
}

/** JSON schema for the reply, limited to this question's options and the sections sent. */
export function draftSchema(
  options: string[] | null,
  sectionIds: string[],
): JsonSchema {
  const answer = options?.length
    ? { type: "string", enum: options }
    : { type: "string" };
  const citation = {
    type: "object",
    properties: {
      sectionId:
        sectionIds.length > 0
          ? { type: "string", enum: sectionIds }
          : { type: "string" },
      quote: { type: "string" },
    },
    required: ["sectionId", "quote"],
    additionalProperties: false,
  };
  const citations =
    sectionIds.length > 0
      ? { type: "array", items: citation }
      : { type: "array", items: citation, maxItems: 0 };
  return {
    type: "object",
    properties: {
      answer,
      explanation: { type: "string" },
      coverage: { type: "string", enum: ["full", "partial", "none"] },
      confidence: { type: "string", enum: ["high", "medium", "low"] },
      citations,
      premiseIssue: { type: "string" },
    },
    required: [
      "answer",
      "explanation",
      "coverage",
      "confidence",
      "citations",
      "premiseIssue",
    ],
    additionalProperties: false,
  };
}

function renderSection({ section }: Evidence): string {
  const title = section.docTitle ? ` (${section.docTitle})` : "";
  return `<section id="${section.id}">${title}\n${section.text}\n</section>`;
}

const FENCE = /^```(?:json)?\s*(?<body>[\s\S]*?)\s*```$/;

function stripCodeFence(reply: string): string {
  const text = reply.trim();
  return FENCE.exec(text)?.groups?.["body"] ?? text;
}
