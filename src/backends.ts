import type { Api } from "@earendil-works/pi-ai/compat";

/**
 * Static description of one Ingrazzio provider-native protocol.
 *
 * `aliases` are the `provider/model` prefixes and catalog vendor strings that
 * select the backend; `modelIdPattern` recognises bare model ids that carry no
 * prefix at all.
 */
export interface BackendSpec {
  /** Pi API implementation used to build the wire request. */
  readonly api: Api;
  /** Path appended to the Ingrazzio base URL for this protocol. */
  readonly path: string;
  readonly aliases: readonly string[];
  readonly modelIdPattern: RegExp;
}

/**
 * Single source of truth for backend routing. Adding a backend here is enough
 * for id parsing, catalog inference, discovery, and transport selection: every
 * consumer is keyed by `Backend`, so a missing case fails type checking.
 */
export const BACKENDS = {
  openai: {
    api: "openai-responses",
    path: "/v1",
    aliases: ["openai"],
    modelIdPattern: /^(gpt|o[134])/,
  },
  anthropic: {
    api: "anthropic-messages",
    path: "",
    aliases: ["anthropic"],
    modelIdPattern: /(claude|sonnet|opus|haiku)/,
  },
  google: {
    api: "google-generative-ai",
    path: "/v1beta",
    aliases: ["google"],
    modelIdPattern: /(gemini|gemma)/,
  },
  grok: {
    // xAI traffic is served through the OpenAI Responses shape.
    api: "openai-responses",
    path: "/v1",
    aliases: ["grok", "xai"],
    modelIdPattern: /grok/,
  },
} as const satisfies Record<string, BackendSpec>;

export type Backend = keyof typeof BACKENDS;

export const BACKEND_IDS: readonly Backend[] = Object.keys(BACKENDS) as Backend[];

export function isBackend(value: string): value is Backend {
  return Object.hasOwn(BACKENDS, value);
}

/** Resolve an explicit `provider/...` prefix or catalog vendor field to a backend. */
function backendFromAlias(value: string, mode: "exact" | "contains"): Backend | undefined {
  const lower = value.toLowerCase();
  return BACKEND_IDS.find((backend) =>
    BACKENDS[backend].aliases.some((alias) => (mode === "exact" ? lower === alias : lower.includes(alias))),
  );
}

function backendFromModelId(value: string): Backend | undefined {
  const lower = value.toLowerCase();
  return BACKEND_IDS.find((backend) => BACKENDS[backend].modelIdPattern.test(lower));
}

/** Best-effort backend for a catalog vendor/provider/model field of unknown shape. */
export function inferBackend(value: unknown): Backend | undefined {
  if (typeof value !== "string" || !value) return undefined;
  const lower = value.toLowerCase();
  return BACKEND_IDS.find((backend) => {
    const spec = BACKENDS[backend];
    return spec.aliases.some((alias) => lower.includes(alias)) || spec.modelIdPattern.test(lower);
  });
}

export interface RoutedModelId {
  readonly backend: Backend;
  /** Model value Ingrazzio expects in the request body, without the Pi prefix. */
  readonly wireModel: string;
}

/**
 * Split a Pi model id (`anthropic/claude-opus-5`) into backend + wire model.
 * Bare ids are matched against the per-backend model-id patterns.
 */
export function splitModelId(id: string): RoutedModelId {
  const value = id.trim();
  const slash = value.indexOf("/");
  if (slash > 0) {
    const backend = backendFromAlias(value.slice(0, slash), "exact");
    if (backend) return { backend, wireModel: value.slice(slash + 1) };
  }
  const backend = backendFromModelId(value);
  if (backend) return { backend, wireModel: value };
  throw new Error(
    `Cannot determine the JetBrains backend for model '${id}'. Use provider/model, for example openai/gpt.`,
  );
}

/** Strip a leading provider alias from a catalog-supplied model id. */
export function stripBackendPrefix(rawId: string): string {
  const slash = rawId.indexOf("/");
  if (slash <= 0) return rawId;
  return inferBackend(rawId.slice(0, slash)) ? rawId.slice(slash + 1) : rawId;
}
