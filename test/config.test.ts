import assert from "node:assert/strict";
import test from "node:test";
import { loadConfig } from "../src/config.js";

test("loads and validates provider configuration in one module", () => {
  const config = loadConfig({
    PI_JETBRAINS_BASE_URL: "https://example.test/",
    PI_JETBRAINS_CONTEXT_WINDOW: "123456",
    PI_JETBRAINS_MAX_TOKENS: "not-a-number",
    PI_JETBRAINS_ACCEPT_RELEASE_LICENSE: "no",
    PI_JETBRAINS_ACCEPT_EAP_LICENSE: "yes",
    PI_JETBRAINS_DEBUG: "1",
  });

  assert.equal(config.baseUrl, "https://example.test");
  assert.equal(config.contextWindow, 123_456);
  assert.equal(config.maxTokens, 64_000);
  assert.equal(config.acceptReleaseLicense, false);
  assert.equal(config.acceptEapLicense, true);
  assert.equal(config.debug, true);
});

test("reads model fallbacks and OAuth endpoints from one place", () => {
  const defaults = loadConfig({});
  assert.equal(defaults.oauthBaseUrl, "https://oauth.account.jetbrains.com");
  assert.ok(defaults.fallbackModelIds.includes("anthropic/opus"));

  const overridden = loadConfig({
    PI_JETBRAINS_OAUTH_BASE: "https://oauth.test/",
    PI_JETBRAINS_MODELS: " openai/gpt-5.4 , , anthropic/claude-opus-5 ",
  });
  assert.equal(overridden.oauthBaseUrl, "https://oauth.test");
  assert.deepEqual(overridden.fallbackModelIds, ["openai/gpt-5.4", "anthropic/claude-opus-5"]);
});
