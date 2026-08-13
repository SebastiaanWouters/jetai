import type { Credential, RefreshModelsContext } from "@earendil-works/pi-ai";
import { BACKEND_IDS, type Backend, inferBackend, stripBackendPrefix } from "./backends.js";
import { config } from "./config.js";
import { ingrazzioHeaders } from "./http.js";
import { type DirectModel, fallbackModels } from "./models.js";

/** Provider-native lists, tried first because they carry concrete model ids. */
const NATIVE_CATALOG_PATH = "/v1/models";
/** Versioned Grazie profile endpoints, used when native lists are unavailable. */
const PROFILE_CATALOG_PATHS = ["/user/v5/llm/profiles/v3", "/llm/profiles/v9"] as const;

/** Keep the first entry per id: earlier catalogs carry richer display metadata. */
function dedupe(models: readonly DirectModel[]): DirectModel[] {
  const unique = new Map<string, DirectModel>();
  for (const model of models) if (!unique.has(model.id)) unique.set(model.id, model);
  return [...unique.values()];
}

/**
 * A catalog entry is treated as a staged placeholder when it advertises no
 * alias and an explicitly all-zero price record. Ingrazzio cannot route those
 * yet. Free models that carry an alias, and catalogs that simply omit pricing,
 * are kept.
 */
function isStagedPlaceholder(entry: Record<string, unknown>): boolean {
  if (!Array.isArray(entry.aliases) || entry.aliases.length > 0) return false;
  const prices = Object.entries(entry).filter(([key, value]) => key.includes("price") && typeof value === "number");
  return prices.length > 1 && prices.every(([, value]) => value === 0);
}

function entryId(entry: Record<string, unknown>): string | undefined {
  const raw = entry.modelId ?? entry.model_id ?? entry.id ?? entry.alias;
  return typeof raw === "string" && raw && !/\s/.test(raw) ? raw : undefined;
}

function entryName(entry: Record<string, unknown>, fallback: string): string {
  const name = entry.displayName ?? entry.display_name ?? entry.name ?? entry.title;
  return typeof name === "string" ? name : fallback;
}

/**
 * Parse both OpenAI-style model lists and the versioned Grazie profile shapes.
 * The catalog schema is not stable, so this walks the response and collects any
 * node that looks like a model, inheriting the provider from its ancestors.
 */
export function parseCatalog(json: unknown): DirectModel[] {
  const found: DirectModel[] = [];
  const seen = new Set<object>();

  const visit = (value: unknown, inherited?: Backend): void => {
    if (!value || typeof value !== "object" || seen.has(value)) return;
    seen.add(value);
    if (Array.isArray(value)) {
      for (const item of value) visit(item, inherited);
      return;
    }

    const entry = value as Record<string, unknown>;
    const backend = inferBackend(entry.provider ?? entry.vendor ?? entry.family ?? entry.backend) ?? inherited;
    const rawId = entryId(entry);
    const resolved = backend ?? inferBackend(rawId);

    if (rawId && resolved && !isStagedPlaceholder(entry)) {
      const wire = stripBackendPrefix(rawId);
      found.push({
        id: `${resolved}/${wire}`,
        name: entryName(entry, wire),
        description: typeof entry.description === "string" ? entry.description : undefined,
      });
    }

    for (const [key, child] of Object.entries(entry)) {
      if (child && typeof child === "object") visit(child, inferBackend(key) ?? backend);
    }
  };

  visit(json);
  return dedupe(found);
}

function tokenFromCredential(credential: Credential | undefined): string | undefined {
  if (credential?.type === "api_key") return credential.key;
  if (credential?.type === "oauth") return credential.access;
  return process.env.JUNIE_API_KEY;
}

async function fetchCatalog(
  path: string,
  token: string,
  signal: AbortSignal,
  backend?: Backend,
): Promise<DirectModel[]> {
  const response = await fetch(`${config.baseUrl}${path}`, { headers: ingrazzioHeaders(token, backend), signal });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`${backend ? `${backend} ` : ""}${path} returned ${response.status}: ${text.slice(0, 500)}`);
  }
  // A provider-native /v1/models response usually omits its provider family, so
  // nest it under the backend that answered.
  return parseCatalog(backend ? { [backend]: JSON.parse(text) } : JSON.parse(text));
}

interface CatalogCacheEntry {
  readonly token: string;
  readonly expiresAt: number;
  readonly models: DirectModel[];
}

let cache: CatalogCacheEntry | undefined;

function store(token: string, models: DirectModel[]): DirectModel[] {
  cache = { token, expiresAt: Date.now() + config.catalogTtlMs, models };
  return models;
}

/** Reset the catalog TTL cache. Intended for tests and credential changes. */
export function clearCatalogCache(): void {
  cache = undefined;
}

/**
 * Discover account-visible models: provider-native lists first, then the
 * versioned profile endpoints, then the cached or configured fallback aliases.
 */
export async function discoverModels(context: RefreshModelsContext): Promise<DirectModel[]> {
  const token = tokenFromCredential(context.credential);
  if (!token) return fallbackModels();
  if (!context.force && cache?.token === token && cache.expiresAt > Date.now()) return cache.models;
  if (!context.allowNetwork) return cache?.models ?? fallbackModels();

  const failures: string[] = [];
  const native = await Promise.all(
    BACKEND_IDS.map(async (backend) => {
      try {
        return await fetchCatalog(NATIVE_CATALOG_PATH, token, context.signal, backend);
      } catch (error) {
        if (context.signal.aborted) throw error;
        failures.push(error instanceof Error ? error.message : String(error));
        return [];
      }
    }),
  );
  if (native.some((models) => models.length)) return store(token, dedupe(native.flat()));

  for (const path of PROFILE_CATALOG_PATHS) {
    try {
      const models = await fetchCatalog(path, token, context.signal);
      if (models.length) return store(token, models);
      failures.push(`${path}: empty catalog`);
    } catch (error) {
      if (context.signal.aborted) throw error;
      failures.push(error instanceof Error ? error.message : String(error));
    }
  }

  if (config.debug) console.error(`[pi-jetbrains-ai] model discovery fallback: ${failures.join("; ")}`);
  return store(token, cache?.models ?? fallbackModels());
}
