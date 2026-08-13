import type { ThinkingLevel } from "@earendil-works/pi-ai";

/**
 * Claude models that only accept adaptive thinking. `thinking.type.enabled` is
 * rejected by these with `"thinking.type.enabled" is not supported for this
 * model`, so they must send `thinking.type.adaptive` plus `output_config.effort`.
 */
export function isAdaptiveThinkingModel(wireModel: string): boolean {
  const id = wireModel.toLowerCase();
  if (/claude-(?:opus|sonnet|fable)-[5-9](?:-|$)/.test(id)) return true;
  const opus4 = id.match(/claude-opus-4-(\d+)(?:-|$)/);
  return opus4 !== null && Number(opus4[1]) >= 7;
}

/** Pi thinking levels expressed as Anthropic `output_config.effort` values. */
const EFFORT_BY_LEVEL = {
  minimal: "low",
  low: "low",
  medium: "medium",
  high: "high",
  xhigh: "xhigh",
  max: "max",
} as const satisfies Record<ThinkingLevel, string>;

export type AnthropicEffort = (typeof EFFORT_BY_LEVEL)[ThinkingLevel];

export function anthropicEffort(level: ThinkingLevel | undefined): AnthropicEffort {
  return level ? EFFORT_BY_LEVEL[level] : "high";
}

/**
 * Rewrite budget-style thinking into the adaptive shape. The Anthropic adapter
 * already emits the adaptive form once `forceAdaptiveThinking` is set; this is
 * the wire-level backstop for catalog models whose ids only become known at
 * runtime.
 */
export function toAdaptiveThinking(
  payload: Record<string, unknown>,
  wireModel: string,
  reasoning: ThinkingLevel | undefined,
): Record<string, unknown> {
  const thinking = payload.thinking as { type?: string; display?: string } | undefined;
  if (!thinking || !isAdaptiveThinkingModel(wireModel)) return payload;
  if (thinking.type !== "enabled" && thinking.type !== "adaptive") return payload;

  return {
    ...payload,
    thinking: { type: "adaptive", display: thinking.display ?? "summarized" },
    output_config: { ...(payload.output_config as object | undefined), effort: anthropicEffort(reasoning) },
  };
}
