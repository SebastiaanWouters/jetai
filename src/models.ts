import type { ProviderModelConfig } from "@earendil-works/pi-coding-agent";
import type { ThinkingLevelMap } from "@earendil-works/pi-ai/compat";
import { config } from "./config.js";

/** One model as advertised by Ingrazzio, already normalized to `backend/model`. */
export interface DirectModel {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
}

/**
 * Junie exposes low/medium/high effort. `xhigh`/`max` are marked unsupported so
 * Pi clamps them instead of sending a level Ingrazzio would reject.
 */
const THINKING_LEVEL_MAP = {
  off: "none",
  minimal: "low",
  low: "low",
  medium: "medium",
  high: "high",
  xhigh: null,
  max: null,
} as const satisfies ThinkingLevelMap;

/** Project a discovered model into the shape Pi's provider registry expects. */
export function toPiModel(model: DirectModel): ProviderModelConfig {
  return {
    id: model.id,
    name: `${model.name} (JetBrains AI)`,
    reasoning: true,
    thinkingLevelMap: THINKING_LEVEL_MAP,
    input: ["text", "image"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: config.contextWindow,
    maxTokens: config.maxTokens,
  };
}

/** Models used before, or instead of, a successful catalog fetch. */
export function fallbackModels(): DirectModel[] {
  return config.fallbackModelIds.map((id) => ({
    id,
    name: id.slice(id.indexOf("/") + 1),
  }));
}
