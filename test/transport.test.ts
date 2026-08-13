import assert from "node:assert/strict";
import test from "node:test";
import type { Api, Context, Model, SimpleStreamOptions } from "@earendil-works/pi-ai";
import { API_ID, streamIngrazzio } from "../src/transport.js";

interface CapturedRequest {
  url: string;
  headers: Headers;
  body: Record<string, unknown>;
}

const CONTEXT: Context = {
  systemPrompt: "Be useful",
  messages: [{ role: "user", content: "hello", timestamp: 1 }],
  tools: [],
};

function model(id: string): Model<Api> {
  return {
    id,
    name: id,
    api: API_ID,
    provider: "jetbrains-ai",
    baseUrl: "https://unused.invalid",
    reasoning: true,
    thinkingLevelMap: { high: "high" },
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 200_000,
    maxTokens: 16_000,
  };
}

/** Run one request against a stub upstream and return what went over the wire. */
async function capture(
  id: string,
  options: SimpleStreamOptions,
  errorBody: unknown = { error: { message: "test stop" } },
): Promise<CapturedRequest> {
  let captured: CapturedRequest | undefined;
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = input instanceof Request ? input : new Request(input, init);
    captured = {
      url: request.url,
      headers: request.headers,
      body: JSON.parse(await request.clone().text()) as Record<string, unknown>,
    };
    return new Response(JSON.stringify(errorBody), {
      status: 400,
      headers: { "content-type": "application/json" },
    });
  };

  const stream = streamIngrazzio(model(id), CONTEXT, { fetch, maxRetries: 0, ...options });
  for await (const _event of stream) { /* consume terminal error */ }
  assert.ok(captured, "no upstream request was made");
  return captured;
}

test("routes direct OpenAI traffic with JetBrains auth, effort, and cache identity", async () => {
  const request = await capture("openai/gpt-5.4", {
    apiKey: "perm-test",
    reasoning: "high",
    sessionId: "stable-session",
  });

  assert.match(request.url, /\/v1\/responses$/);
  assert.equal(request.headers.get("authorization"), "Bearer perm-test");
  assert.equal(request.headers.get("x-llm-model"), "openai");
  assert.equal(request.headers.get("x-keep-path"), "true");
  assert.equal(request.body.model, "gpt-5.4");
  assert.deepEqual(request.body.reasoning, { effort: "high", summary: "auto" });
  assert.equal(request.body.prompt_cache_key, "stable-session");
});

test("uses adaptive Anthropic thinking for Claude models that reject budget thinking", async () => {
  const request = await capture(
    "anthropic/claude-opus-5",
    { apiKey: "perm-test", reasoning: "high", sessionId: "stable-session" },
    { type: "error", error: { type: "invalid_request_error", message: "test stop" } },
  );

  assert.match(request.url, /\/v1\/messages$/);
  assert.equal(request.headers.get("x-llm-model"), "anthropic");
  assert.equal(request.body.model, "claude-opus-5");
  assert.deepEqual(request.body.thinking, { type: "adaptive", display: "summarized" });
  assert.deepEqual(request.body.output_config, { effort: "high" });
});

test("keeps budget thinking for Claude models that still support it", async () => {
  const request = await capture(
    "anthropic/claude-sonnet-4-6",
    { apiKey: "perm-test", reasoning: "medium" },
    { type: "error", error: { type: "invalid_request_error", message: "test stop" } },
  );

  assert.equal(request.body.model, "claude-sonnet-4-6");
  assert.equal((request.body.thinking as { type: string }).type, "enabled");
  assert.equal(request.body.output_config, undefined);
});

test("preserves top-level Ingrazzio error messages through the OpenAI adapter", async () => {
  let errorMessage: string | undefined;
  const fetch: typeof globalThis.fetch = async () => new Response(
    JSON.stringify({ message: "Unsupported model type grok-4.6 for provider grok" }),
    { status: 400, headers: { "content-type": "application/json" } },
  );

  const stream = streamIngrazzio(model("grok/grok-4.6"), CONTEXT, { apiKey: "perm-test", fetch, maxRetries: 0 });
  for await (const event of stream) {
    if (event.type === "error") errorMessage = event.error.errorMessage;
  }

  assert.match(errorMessage ?? "", /Unsupported model type grok-4\.6 for provider grok/);
});
