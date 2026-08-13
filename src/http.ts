import type { Backend } from "./backends.js";
import { config } from "./config.js";

/** Stable per-process identity Ingrazzio uses to group client requests. */
const EXECUTION_ID = crypto.randomUUID();

/**
 * JetBrains routing/license headers. `backend` is omitted for catalog probes
 * that must not be pinned to a provider-native path.
 */
export function ingrazzioHeaders(token: string, backend?: Backend): Record<string, string> {
  return {
    authorization: `Bearer ${token}`,
    "accept-encoding": "identity",
    "grazie-agent": JSON.stringify({ name: config.agentName, version: config.agentVersion }),
    "x-client-execution-id": EXECUTION_ID,
    "x-client-feature-id": "pi-coding-agent",
    ...(backend ? { "x-llm-model": backend, "x-keep-path": "true" } : {}),
    ...(config.acceptReleaseLicense ? { "x-accept-release-license": "true" } : {}),
    ...(config.acceptEapLicense ? { "x-accept-eap-license": "true" } : {}),
    ...(config.forceLicense ? { "x-forced-licence": config.forceLicense } : {}),
  };
}

/**
 * Ingrazzio can answer OpenAI-shaped requests with a bare `{ message }` error
 * body. The OpenAI adapter only surfaces `{ error: { message } }`, so rewrap
 * the body to keep the upstream reason visible to the user.
 */
export function normalizeOpenAIErrorFetch(upstream: typeof fetch): typeof fetch {
  return async (input, init) => {
    const response = await upstream(input, init);
    if (response.ok) return response;

    let body: { message?: unknown; error?: unknown };
    try {
      body = JSON.parse(await response.clone().text());
    } catch {
      return response; // Non-JSON error bodies pass through untouched.
    }
    if (typeof body?.message !== "string" || body.error !== undefined) return response;

    const headers = new Headers(response.headers);
    headers.delete("content-length");
    headers.set("content-type", "application/json");
    return new Response(JSON.stringify({ error: { message: body.message } }), {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  };
}
