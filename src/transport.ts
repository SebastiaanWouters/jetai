import {
  anthropicMessagesApi,
  googleGenerativeAIApi,
  openAIResponsesApi,
  type Api,
  type AssistantMessageEventStream,
  type Context,
  type Model,
  type SimpleStreamOptions,
  type ThinkingLevel,
} from "@earendil-works/pi-ai/compat";
import { toAdaptiveThinking, isAdaptiveThinkingModel } from "./anthropic.js";
import { BACKENDS, type Backend, splitModelId } from "./backends.js";
import { config } from "./config.js";
import { ingrazzioHeaders, normalizeOpenAIErrorFetch } from "./http.js";

export const API_ID = "jetbrains-ingrazzio" as Api;

/** Ingrazzio needs a stable session id for prompt-cache affinity. */
const FALLBACK_SESSION_ID = process.env.PI_SESSION_ID || crypto.randomUUID();

type StreamSimple = (model: Model<Api>, context: Context, options?: SimpleStreamOptions) => AssistantMessageEventStream;

interface PayloadContext {
  /** Model value actually sent upstream, without the Pi provider prefix. */
  readonly wireModel: string;
  readonly reasoning: ThinkingLevel | undefined;
}

/**
 * Per-backend transport behavior. Provider quirks belong in these hooks, not in
 * `streamIngrazzio`, so a new backend or a new upstream requirement is a local
 * change with an exhaustive `Record<Backend, ...>` keeping the routing honest.
 */
interface BackendTransport {
  readonly stream: StreamSimple;
  /** Adjust the routed model before the adapter reads its compat flags. */
  readonly prepareModel?: (model: Model<Api>, wireModel: string) => Model<Api>;
  /** Adjust adapter options, e.g. auth shape or fetch wrappers. */
  readonly prepareOptions?: (options: SimpleStreamOptions) => SimpleStreamOptions;
  /** Final wire-body fix-ups for upstream request-shape requirements. */
  readonly preparePayload?: (payload: Record<string, unknown>, request: PayloadContext) => Record<string, unknown>;
}

// The Pi adapters are typed for their own Api id; our models carry the
// JetBrains api id and are otherwise wire-compatible.
const anthropicStream: StreamSimple = (model, context, options) =>
  anthropicMessagesApi().streamSimple(model as Model<"anthropic-messages">, context, options);
const googleStream: StreamSimple = (model, context, options) =>
  googleGenerativeAIApi().streamSimple(model as Model<"google-generative-ai">, context, options);
const openAIStream: StreamSimple = (model, context, options) =>
  openAIResponsesApi().streamSimple(model as Model<"openai-responses">, context, options);

const openAITransport: BackendTransport = {
  stream: openAIStream,
  prepareOptions: (options) => ({ ...options, fetch: normalizeOpenAIErrorFetch(options.fetch ?? globalThis.fetch) }),
};

const TRANSPORTS: Record<Backend, BackendTransport> = {
  openai: openAITransport,
  grok: openAITransport,
  anthropic: {
    stream: anthropicStream,
    prepareModel: (model, wireModel) =>
      isAdaptiveThinkingModel(wireModel)
        ? { ...model, compat: { ...model.compat, forceAdaptiveThinking: true } }
        : model,
    preparePayload: (payload, { wireModel, reasoning }) => toAdaptiveThinking(payload, wireModel, reasoning),
  },
  google: {
    stream: googleStream,
    // The Google SDK requires a key even though Ingrazzio authenticates by header.
    prepareOptions: (options) => ({ ...options, apiKey: "unused" }),
  },
};

/**
 * Rewrite the model field to the Ingrazzio wire id, apply backend fix-ups, then
 * hand the payload to any caller-supplied hook.
 */
function payloadHook(
  options: SimpleStreamOptions | undefined,
  request: PayloadContext,
  transport: BackendTransport,
): NonNullable<SimpleStreamOptions["onPayload"]> {
  return async (payload, model) => {
    const body = { ...(payload as Record<string, unknown>), model: request.wireModel };
    const routed = transport.preparePayload?.(body, request) ?? body;
    return (await options?.onPayload?.(routed, model)) ?? routed;
  };
}

/** Stream one request through the Ingrazzio protocol that matches the model id. */
export function streamIngrazzio(
  model: Model<Api>,
  context: Context,
  options?: SimpleStreamOptions,
): AssistantMessageEventStream {
  const { backend, wireModel } = splitModelId(model.id);
  const spec = BACKENDS[backend];
  const transport = TRANSPORTS[backend];
  const token = options?.apiKey;

  const routedModel: Model<Api> = { ...model, api: spec.api, baseUrl: `${config.baseUrl}${spec.path}` };
  const routedOptions: SimpleStreamOptions = {
    ...options,
    // Ingrazzio authenticates through the JetBrains headers, not adapter auth.
    apiKey: undefined,
    headers: { ...options?.headers, ...(token ? ingrazzioHeaders(token, backend) : {}) },
    sessionId: options?.sessionId || FALLBACK_SESSION_ID,
    onPayload: payloadHook(options, { wireModel, reasoning: options?.reasoning }, transport),
  };

  return transport.stream(
    transport.prepareModel?.(routedModel, wireModel) ?? routedModel,
    context,
    transport.prepareOptions?.(routedOptions) ?? routedOptions,
  );
}
