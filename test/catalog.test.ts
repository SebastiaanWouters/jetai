import assert from "node:assert/strict";
import test from "node:test";
import { parseCatalog } from "../src/catalog.js";

test("parses OpenAI model catalogs", () => {
  assert.deepEqual(parseCatalog({ data: [
    { id: "gpt-5.4", name: "GPT 5.4", provider: "openai" },
    { id: "claude-sonnet-4-6", provider: "anthropic" },
  ] }), [
    { id: "openai/gpt-5.4", name: "GPT 5.4", description: undefined },
    { id: "anthropic/claude-sonnet-4-6", name: "claude-sonnet-4-6", description: undefined },
  ]);
});

test("filters staged all-zero-price models from provider-native catalogs", () => {
  assert.deepEqual(parseCatalog({ data: [
    { id: "grok-4.5", owned_by: "xai", aliases: ["grok-latest"], prompt_text_token_price: 20_000, completion_text_token_price: 60_000 },
    { id: "grok-4.6", owned_by: "xai", aliases: [], prompt_text_token_price: 0, completion_text_token_price: 0 },
  ] }), [
    { id: "grok/grok-4.5", name: "grok-4.5", description: undefined },
  ]);
});

test("does not mistake omitted pricing or an aliased free model for a placeholder", () => {
  assert.deepEqual(parseCatalog({ data: [
    { id: "grok-preview", owned_by: "xai" },
    { id: "grok-free", owned_by: "xai", aliases: ["grok-free-latest"], input_price: 0, output_price: 0 },
  ] }), [
    { id: "grok/grok-preview", name: "grok-preview", description: undefined },
    { id: "grok/grok-free", name: "grok-free", description: undefined },
  ]);
});

test("parses nested profile catalogs and de-duplicates models", () => {
  const models = parseCatalog({ profiles: [
    { provider: "Google", models: [{ modelId: "gemini-pro", displayName: "Gemini Pro" }] },
    { backend: "google", primaryModel: { id: "gemini-pro" } },
    { family: "xai", options: [{ alias: "grok", description: "Stable Grok alias" }] },
  ] });
  assert.deepEqual(models, [
    { id: "google/gemini-pro", name: "Gemini Pro", description: undefined },
    { id: "grok/grok", name: "grok", description: "Stable Grok alias" },
  ]);
});
