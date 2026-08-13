import assert from "node:assert/strict";
import test from "node:test";
import { BACKENDS, inferBackend, splitModelId } from "../src/backends.js";

test("routes provider-prefixed and inferred model ids", () => {
  assert.deepEqual(splitModelId("openai/gpt-5.4"), { backend: "openai", wireModel: "gpt-5.4" });
  assert.deepEqual(splitModelId("anthropic/sonnet"), { backend: "anthropic", wireModel: "sonnet" });
  assert.deepEqual(splitModelId("xai/grok-4"), { backend: "grok", wireModel: "grok-4" });
  assert.deepEqual(splitModelId("gemini-3-pro"), { backend: "google", wireModel: "gemini-3-pro" });
  assert.throws(() => splitModelId("default"), /Cannot determine/);
});

test("infers a backend from catalog vendor fields and model ids", () => {
  assert.equal(inferBackend("Anthropic"), "anthropic");
  assert.equal(inferBackend("xai"), "grok");
  assert.equal(inferBackend("claude-opus-5"), "anthropic");
  assert.equal(inferBackend("something-unknown"), undefined);
  assert.equal(inferBackend(42), undefined);
});

test("routes every backend to a provider-native protocol", () => {
  assert.deepEqual(
    Object.fromEntries(Object.entries(BACKENDS).map(([id, spec]) => [id, `${spec.api}${spec.path}`])),
    {
      openai: "openai-responses/v1",
      anthropic: "anthropic-messages",
      google: "google-generative-ai/v1beta",
      grok: "openai-responses/v1",
    },
  );
});
