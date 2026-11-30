import Anthropic from "@anthropic-ai/sdk";

import type { JsonSchema } from "../types.js";

export const DEFAULT_MODEL = "claude-opus-5-5";
export const FALLBACK_BETA = "server-side-fallback-2026-07-01";

type CreateParams = Anthropic.Beta.Messages.MessageCreateParamsNonStreaming;
type Message = Anthropic.Beta.Messages.BetaMessage;

export interface MessagesApi {
  create(request: CreateParams): PromiseLike<Message>;
}

/** A request error lets the pipeline flag the affected question and continue. */
export class LLMError extends Error {
  override name = "LLMError";
}

/** A configuration error stops the run. */
export class LLMConfigurationError extends Error {
  override name = "LLMConfigurationError";
}

/** A model reply and the model that wrote it, which can differ from the one requested. */
export interface Completion {
  text: string;
  model: string;
}

export interface LLMClient {
  /** The model requested; a refusal fallback may answer with another one. */
  model: string;
  complete(
    system: string,
    prompt: string,
    schema: JsonSchema,
  ): Promise<Completion>;
}

export interface ClaudeClientOptions {
  model?: string;
  /** Defaults to the SDK's own credential lookup (`ANTHROPIC_API_KEY`, …). */
  apiKey?: string;
  maxTokens?: number;
  messages?: MessagesApi;
}

export class ClaudeClient implements LLMClient {
  model: string;
  #maxTokens: number;
  #messages: MessagesApi;

  constructor(options: ClaudeClientOptions = {}) {
    this.model =
      nonEmpty(options.model) ??
      nonEmpty(process.env["ANTHROPIC_MODEL"]) ??
      DEFAULT_MODEL;
    this.#maxTokens = options.maxTokens ?? 16000;
    this.#messages =
      options.messages ??
      new Anthropic(options.apiKey ? { apiKey: options.apiKey } : {}).beta
        .messages;
  }

  async complete(
    system: string,
    prompt: string,
    schema: JsonSchema,
  ): Promise<Completion> {
    const request: CreateParams = {
      model: this.model,
      max_tokens: this.#maxTokens,
      system,
      messages: [{ role: "user", content: prompt }],
      output_config: { format: { type: "json_schema", schema: { ...schema } } },
      ...(supportsFallbacks(this.model)
        ? { betas: [FALLBACK_BETA], fallbacks: "default" }
        : {}),
    };

    const response = await this.#send(request);

    if (response.stop_reason === "refusal") {
      throw new LLMError(`${this.model} declined the request`);
    }
    if (response.stop_reason === "max_tokens") {
      throw new LLMError(
        `${this.model} hit max_tokens (${String(this.#maxTokens)}) before finishing`,
      );
    }
    const text = response.content
      .flatMap((block) => (block.type === "text" ? [block.text] : []))
      .join("");
    if (!text.trim()) throw new LLMError(`${this.model} returned no text`);
    return { text, model: response.model };
  }

  async #send(request: CreateParams): Promise<Message> {
    try {
      return await this.#messages.create(request);
    } catch (error) {
      if (
        error instanceof Anthropic.AuthenticationError ||
        error instanceof Anthropic.PermissionDeniedError ||
        error instanceof Anthropic.NotFoundError
      ) {
        throw new LLMConfigurationError(
          `Claude API rejected the configuration (${String(error.status)}): ${error.message}. ` +
            "Check ANTHROPIC_API_KEY and ANTHROPIC_MODEL.",
          { cause: error },
        );
      }
      if (error instanceof Anthropic.APIError) {
        // Connection, rate-limit and server errors were already retried by the SDK.
        throw new LLMError(`Claude API error: ${error.message}`, {
          cause: error,
        });
      }
      // The SDK can report missing credentials without an API error.
      const reason = error instanceof Error ? error.message : String(error);
      throw new LLMConfigurationError(
        `Claude client is not configured: ${reason}. Check ANTHROPIC_API_KEY and ANTHROPIC_MODEL.`,
        { cause: error },
      );
    }
  }
}

function nonEmpty(value: string | undefined): string | undefined {
  return value?.trim() ? value.trim() : undefined;
}

/** Haiku has no server-side fallback: a `fallbacks` value there is a 400. */
function supportsFallbacks(model: string): boolean {
  return !model.startsWith("claude-haiku");
}
