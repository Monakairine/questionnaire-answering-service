/** Test doubles. Nothing here touches the network. */
import {
  LLMError,
  type Completion,
  type LLMClient,
} from "../../../src/pipeline/generation/claude-client.js";
import type { JsonSchema } from "../../../src/pipeline/types.js";

export interface Call {
  system: string;
  prompt: string;
  schema: JsonSchema;
}

/** `LLMClient` that replays scripted replies in order and records every call. */
export class FakeLLMClient implements LLMClient {
  model: string;
  calls: Call[] = [];
  #replies: string[];

  constructor(replies: string[], model = "fake-model") {
    this.#replies = [...replies];
    this.model = model;
  }

  complete(
    system: string,
    prompt: string,
    schema: JsonSchema,
  ): Promise<Completion> {
    this.calls.push({ system, prompt, schema });
    const reply = this.#replies.shift();
    if (reply === undefined)
      throw new Error("FakeLLMClient ran out of scripted replies");
    return Promise.resolve({ text: reply, model: this.model });
  }
}

/**
 * `LLMClient` that answers by question ID (read from the prompt).
 *
 * `scripts[id]` is a list of replies consumed in order; an item that is an `LLMError` is
 * thrown instead of returned. Questions without a script (or with an exhausted one) get
 * `fallback`.
 */
export class QuestionRoutedFakeLLMClient implements LLMClient {
  model = "fake-model";
  calls: Call[] = [];
  #scripts: Map<string, (string | LLMError)[]>;
  #fallback: string;

  constructor(
    scripts: Record<string, (string | LLMError)[]>,
    fallback: string,
  ) {
    this.#scripts = new Map(
      Object.entries(scripts).map(([id, replies]) => [id, [...replies]]),
    );
    this.#fallback = fallback;
  }

  complete(
    system: string,
    prompt: string,
    schema: JsonSchema,
  ): Promise<Completion> {
    this.calls.push({ system, prompt, schema });
    const id = /^Question (?<id>\S+):/.exec(prompt)?.groups?.["id"];
    if (id === undefined)
      throw new Error("prompt does not start with the question ID");
    const reply = this.#scripts.get(id)?.shift() ?? this.#fallback;
    return reply instanceof LLMError
      ? Promise.reject(reply)
      : Promise.resolve({ text: reply, model: this.model });
  }

  callsFor(questionId: string): Call[] {
    return this.calls.filter((call) =>
      call.prompt.startsWith(`Question ${questionId}:`),
    );
  }
}

export interface DraftReplyOptions {
  explanation?: string;
  confidence?: string;
  premiseIssue?: string;
}

/** JSON a well-behaved model would return for the draft schema. */
export function draftReply(
  answer: string,
  coverage: string,
  citations: [string, string][] = [],
  {
    explanation = "",
    confidence = "high",
    premiseIssue = "",
  }: DraftReplyOptions = {},
): string {
  return JSON.stringify({
    answer,
    explanation,
    coverage,
    confidence,
    citations: citations.map(([sectionId, quote]) => ({ sectionId, quote })),
    premiseIssue,
  });
}
