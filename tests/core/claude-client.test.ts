/** ClaudeClient request building and response handling, with the SDK call stubbed out. */
import Anthropic from "@anthropic-ai/sdk";
import { afterEach, describe, expect, test, vi } from "vitest";

import {
  ClaudeClient,
  DEFAULT_MODEL,
  FALLBACK_BETA,
  LLMConfigurationError,
  LLMError,
  type MessagesApi,
} from "../../src/pipeline/generation/claude-client.js";

type CreateParams = Anthropic.Beta.Messages.MessageCreateParamsNonStreaming;
type Message = Anthropic.Beta.Messages.BetaMessage;

const SCHEMA = { type: "object", properties: {}, additionalProperties: false };

/** Records each request and returns a canned response; only the fields the client reads. */
function stub(text: string, stopReason = "end_turn", servedBy?: string) {
  const requests: CreateParams[] = [];
  const messages: MessagesApi = {
    create(request) {
      requests.push(request);
      const response = {
        model: servedBy ?? request.model,
        stop_reason: stopReason,
        content: [{ type: "text", text }],
      };
      return Promise.resolve(response as unknown as Message);
    },
  };
  return { messages, requests };
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("ClaudeClient", () => {
  test("the request uses structured output and refusal fallbacks", async () => {
    vi.stubEnv("ANTHROPIC_MODEL", "");
    const { messages, requests } = stub('{"ok": true}');
    const client = new ClaudeClient({ messages });

    expect(await client.complete("system", "prompt", SCHEMA)).toEqual({
      text: '{"ok": true}',
      model: DEFAULT_MODEL,
    });

    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      model: DEFAULT_MODEL,
      system: "system",
      messages: [{ role: "user", content: "prompt" }],
      output_config: { format: { type: "json_schema", schema: SCHEMA } },
      betas: [FALLBACK_BETA],
      fallbacks: "default",
    });
  });

  test("the reply names the model that answered, which a refusal fallback can change", async () => {
    const { messages } = stub("{}", "end_turn", "claude-opus-5");
    const client = new ClaudeClient({ model: DEFAULT_MODEL, messages });

    expect((await client.complete("s", "p", SCHEMA)).model).toBe(
      "claude-opus-5",
    );
    expect(client.model).toBe(DEFAULT_MODEL);
  });

  test("the model comes from the environment", () => {
    vi.stubEnv("ANTHROPIC_MODEL", "claude-sonnet-5-5");

    expect(new ClaudeClient({ messages: stub("{}").messages }).model).toBe(
      "claude-sonnet-5-5",
    );
  });

  test("an explicit model wins over the environment", () => {
    vi.stubEnv("ANTHROPIC_MODEL", "claude-sonnet-5-5");

    const client = new ClaudeClient({
      model: "claude-opus-5-5",
      messages: stub("{}").messages,
    });
    expect(client.model).toBe("claude-opus-5-5");
  });

  test("Haiku requests have no fallbacks", async () => {
    const { messages, requests } = stub("{}");

    await new ClaudeClient({ model: "claude-haiku-5-5", messages }).complete(
      "s",
      "p",
      SCHEMA,
    );

    expect(requests[0]).not.toHaveProperty("fallbacks");
    expect(requests[0]).not.toHaveProperty("betas");
  });

  test.each([
    ["", "refusal", /declined/],
    ['{"partial', "max_tokens", /max_tokens/],
    ["   ", "end_turn", /no text/],
  ])(
    "an unusable response (%j, %s) throws LLMError",
    async (text, stopReason, message) => {
      const client = new ClaudeClient({
        model: DEFAULT_MODEL,
        messages: stub(text, stopReason).messages,
      });

      const call = client.complete("s", "p", SCHEMA);
      await expect(call).rejects.toThrow(LLMError);
      await expect(call).rejects.toThrow(message);
    },
  );
});

describe("API errors", () => {
  const raising = (error: unknown): MessagesApi => ({
    create: () =>
      Promise.reject(error instanceof Error ? error : new Error(String(error))),
  });
  const complete = (error: unknown) =>
    new ClaudeClient({
      model: DEFAULT_MODEL,
      messages: raising(error),
    }).complete("s", "p", SCHEMA);

  test.each([
    [
      "authentication",
      new Anthropic.AuthenticationError(
        401,
        undefined,
        "invalid x-api-key",
        new Headers(),
      ),
    ],
    [
      "permission",
      new Anthropic.PermissionDeniedError(
        403,
        undefined,
        "forbidden",
        new Headers(),
      ),
    ],
    [
      "unknown model",
      new Anthropic.NotFoundError(
        404,
        undefined,
        "model not found",
        new Headers(),
      ),
    ],
  ])("an %s error is a configuration error", async (_, error) => {
    const call = complete(error);

    await expect(call).rejects.toThrow(LLMConfigurationError);
    await expect(call).rejects.toThrow(
      /rejected the configuration \(40[134]\).*ANTHROPIC_API_KEY/,
    );
  });

  test("missing credentials are a configuration error", async () => {
    const call = complete(
      new Error("Could not resolve authentication method."),
    );

    await expect(call).rejects.toThrow(LLMConfigurationError);
    await expect(call).rejects.toThrow(
      /not configured: Could not resolve authentication/,
    );
  });

  test.each([
    [
      "connection",
      new Anthropic.APIConnectionError({ message: "Connection error." }),
    ],
    [
      "rate limit",
      new Anthropic.RateLimitError(
        429,
        undefined,
        "rate limited",
        new Headers(),
      ),
    ],
    [
      "server",
      new Anthropic.InternalServerError(
        500,
        undefined,
        "overloaded",
        new Headers(),
      ),
    ],
  ])("a %s error only fails this question", async (_, error) => {
    const call = complete(error);

    await expect(call).rejects.toThrow(LLMError);
    await expect(call).rejects.toThrow(/^Claude API error: /);
  });
});
