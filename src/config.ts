/**
 * All environment parsing for the extension lives here, so every other module
 * takes plain data instead of reaching into `process.env`.
 */
export interface JetBrainsAiConfig {
  readonly baseUrl: string;
  readonly oauthBaseUrl: string;
  readonly agentName: string;
  readonly agentVersion: string;
  readonly catalogTtlMs: number;
  readonly contextWindow: number;
  readonly maxTokens: number;
  readonly loginTimeoutMs: number;
  readonly fallbackModelIds: readonly string[];
  readonly acceptReleaseLicense: boolean;
  readonly acceptEapLicense: boolean;
  readonly forceLicense?: string;
  readonly debug: boolean;
}

/**
 * Server-controlled aliases used when the authenticated catalog endpoints are
 * unavailable. JetBrains remaps these to concrete model versions.
 */
export const DEFAULT_MODEL_IDS = [
  "openai/gpt",
  "openai/gpt-codex",
  "anthropic/sonnet",
  "anthropic/opus",
  "google/gemini-pro",
  "google/gemini-flash",
  "grok/grok",
] as const satisfies readonly string[];

function positiveInt(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function enabled(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined) return fallback;
  return /^(1|true|yes|on)$/i.test(value.trim());
}

function list(value: string | undefined, fallback: readonly string[]): readonly string[] {
  const items = (value ?? "").split(",").map((item) => item.trim()).filter(Boolean);
  return items.length ? items : fallback;
}

function trimTrailingSlash(value: string): string {
  return value.replace(/\/$/, "");
}

/** Parse process configuration once so the rest of the provider has no environment-variable knowledge. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): JetBrainsAiConfig {
  return {
    baseUrl: trimTrailingSlash(env.PI_JETBRAINS_BASE_URL || "https://ingrazzio-cloud-prod.labs.jb.gg"),
    oauthBaseUrl: trimTrailingSlash(env.PI_JETBRAINS_OAUTH_BASE || "https://oauth.account.jetbrains.com"),
    agentName: env.PI_JETBRAINS_AGENT_NAME || "pi-jetbrains-ai",
    agentVersion: env.npm_package_version || "0.2.0",
    catalogTtlMs: positiveInt(env.PI_JETBRAINS_MODEL_CACHE_TTL_MS, 10 * 60_000),
    contextWindow: positiveInt(env.PI_JETBRAINS_CONTEXT_WINDOW, 200_000),
    maxTokens: positiveInt(env.PI_JETBRAINS_MAX_TOKENS, 64_000),
    loginTimeoutMs: positiveInt(env.PI_JETBRAINS_LOGIN_TIMEOUT_MS, 5 * 60_000),
    fallbackModelIds: list(env.PI_JETBRAINS_MODELS, DEFAULT_MODEL_IDS),
    acceptReleaseLicense: enabled(env.PI_JETBRAINS_ACCEPT_RELEASE_LICENSE, true),
    acceptEapLicense: enabled(env.PI_JETBRAINS_ACCEPT_EAP_LICENSE, false),
    forceLicense: env.PI_JETBRAINS_FORCE_LICENSE || undefined,
    debug: env.PI_JETBRAINS_DEBUG === "1",
  };
}

export const config: JetBrainsAiConfig = loadConfig();
