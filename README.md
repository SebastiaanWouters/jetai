# pi-jetbrains-ai

A native ESM Pi provider extension that talks **directly** to the JetBrains AI/Junie Ingrazzio backend. It does not launch Junie, use ACP, or forward prompts through another local process.

> Ingrazzio is an internal JetBrains protocol, not a stable public API. This extension follows the behavior of the current Junie client and may need updates when JetBrains changes it.

## Features

- JetBrains Account OAuth 2.0 Authorization Code + PKCE through Pi's `/login` UI.
- Mints and stores a Junie permanent token after account login, so normal requests do not depend on an expiring browser access token.
- Also supports a token generated at <https://junie.jetbrains.com/cli> through `JUNIE_API_KEY`.
- Sends OpenAI Responses, Anthropic Messages, Google native, and xAI/OpenAI-shaped traffic directly through Ingrazzio.
- Uses Pi's normal tool loop: native streamed tool calls are executed by Pi, not Junie.
- Maps Pi thinking levels to Junie's supported `low`, `medium`, and `high` effort levels.
- Preserves provider-native prompt caching, cache token usage, stable session affinity, and encrypted reasoning replay where supported.
- Discovers account-visible models from backend catalog/profile endpoints, with a TTL cache and stable alias fallback when the internal catalog endpoint is unavailable.
- Registers `subagent`, `subagent_status`, and `subagent_wait` so the parent session can spawn background child `pi` processes on the same JetBrains AI model. Children load `src/provider-extension.ts` only, so they get the provider and not the subagent tools.

## Install

```bash
npm install
pi -e ./src/index.ts
```

Select a `jetbrains-ai/...` model with `/model`.

## Subagents

The parent session gets three tools. Children do not.

| Tool | Behavior |
|---|---|
| `subagent` | Start a background child. Pass `description`, `prompt`, and optional `role`. Returns `{ id, name, title, status }` immediately. `name` is a random `adjective-noun`. Resume with `id`, not `name`. |
| `subagent_status` | Snapshot one `id`, or every run in this session when `id` is omitted. Never blocks. |
| `subagent_wait` | Block until that `id` finishes, or until every in-flight run finishes if `id` is omitted. `timeout_ms` defaults to `600000`. Timeout leaves children running. |

The child uses the parent's current `jetbrains-ai/...` model. There is no model argument. Role is extra system text for that child only. There is one generic type. No scout, reviewer, or oracle registry.

Each child is a separate `pi --mode json` process with `-e` pointed at `src/provider-extension.ts`, so it gets JetBrains AI and cannot spawn further subagents. Run records live under the parent session directory and survive reload.

## JetBrains AI account login

In Pi, run:

```text
/login jetbrains-ai
```

Choose **JetBrains Account (Junie)**. The extension:

1. starts a loopback callback on `localhost`;
2. opens `oauth.account.jetbrains.com` with PKCE;
3. exchanges the authorization code directly;
4. creates a scoped Junie permanent token;
5. stores that token in Pi's auth store.

A JetBrains AI/Junie entitlement is still required. Login establishes identity; it does not bypass account licensing, quota, region, or billing rules.

For CI/headless use, generate a token at <https://junie.jetbrains.com/cli> and set:

```bash
export JUNIE_API_KEY='perm-...'
```

## Model IDs and discovery

The extension first tries the authenticated backend model endpoints and caches a successful catalog. Provider catalogs sometimes advertise staged models before Ingrazzio can route them; entries carrying the observed placeholder marker (no aliases and entirely zero explicit pricing) are omitted. Because JetBrains does not publish a stable catalog API, discovery otherwise falls back to these server-controlled aliases:

- `openai/gpt`
- `openai/gpt-codex`
- `anthropic/sonnet`
- `anthropic/opus`
- `google/gemini-pro`
- `google/gemini-flash`
- `grok/grok`

The prefix selects Ingrazzio's provider-native protocol and is removed from the model value sent in the body. Override the fallback list with `PI_JETBRAINS_MODELS`, for example:

```bash
PI_JETBRAINS_MODELS='openai/gpt-5.4,anthropic/claude-sonnet-4-6' pi -e ./src/index.ts
```

## Thinking and caching

Pi levels map as follows:

| Pi | Backend effort |
|---|---|
| off | none |
| minimal | low |
| low | low |
| medium | medium |
| high | high |
| xhigh / max | unsupported |

Pi's provider adapters keep the full conversation and tool-call structure. OpenAI traffic uses `prompt_cache_key`/encrypted reasoning replay; Anthropic traffic uses native `cache_control`; Google uses its native request format. Returned cached-read/cache-write tokens are reported through Pi when the upstream stream supplies them. Set Pi's normal `PI_CACHE_RETENTION=long` if the selected upstream model supports long retention.

## Configuration

| Variable | Default | Purpose |
|---|---:|---|
| `JUNIE_API_KEY` | unset | Junie permanent token, alternative to `/login` |
| `PI_JETBRAINS_BASE_URL` | production Ingrazzio | Gateway override for testing/custom proxy use |
| `PI_JETBRAINS_AGENT_NAME` | `pi-jetbrains-ai` | Name sent in the `Grazie-Agent` header |
| `PI_JETBRAINS_OAUTH_BASE` | JetBrains Account production | OAuth endpoint override |
| `PI_JETBRAINS_MODELS` | stable aliases above | Comma-separated fallback models |
| `PI_JETBRAINS_MODEL_CACHE_TTL_MS` | `600000` | Model catalog cache TTL |
| `PI_JETBRAINS_CONTEXT_WINDOW` | `200000` | Pi-side context estimate |
| `PI_JETBRAINS_MAX_TOKENS` | `64000` | Pi-side output estimate |
| `PI_JETBRAINS_LOGIN_TIMEOUT_MS` | `300000` | Browser login timeout |
| `PI_JETBRAINS_ACCEPT_RELEASE_LICENSE` | `true` | Send release-license acceptance header |
| `PI_JETBRAINS_ACCEPT_EAP_LICENSE` | `false` | Send EAP-license acceptance header |
| `PI_JETBRAINS_FORCE_LICENSE` | unset | Optional Ingrazzio forced-license value |
| `PI_JETBRAINS_DEBUG` | unset | Set to `1` for catalog fallback diagnostics |

## Architecture

| Module | Responsibility |
|---|---|
| `src/index.ts` | Composes `installProvider` and `installSubagents` |
| `src/provider.ts` | Registers the `jetbrains-ai` provider |
| `src/provider-extension.ts` | Child entry: provider only |
| `src/config.ts` | The only module that reads `process.env`; everything else takes parsed data |
| `src/backends.ts` | `BACKENDS` routing table (protocol, path, aliases, id patterns) and model-id parsing |
| `src/http.ts` | JetBrains routing/license headers and Ingrazzio error-body normalization |
| `src/models.ts` | Pi model projection and thinking-level map |
| `src/catalog.ts` | Catalog parsing, discovery order, and the TTL cache |
| `src/anthropic.ts` | Anthropic adaptive-thinking detection and effort mapping |
| `src/transport.ts` | Backend-keyed transports and the `streamSimple` entry point |
| `src/jetbrains-auth.ts` | JetBrains Account OAuth + permanent-token minting |
| `src/subagent.ts` | Session lifecycle hooks and the three subagent tools |
| `src/subagent/run.ts` | `Run` state machine, parse/serialize, views |
| `src/subagent/supervisor.ts` | Per-run dirs, spawn, wait, adopt/reap, shutdown |
| `src/subagent/tools.ts` | TypeBox schemas and tool execute wrappers |

`Backend` is derived from `BACKENDS`, and the transport table is a
`Record<Backend, BackendTransport>`, so adding a backend is a single edit that
the compiler propagates to id parsing, discovery, and routing.

### Handling upstream request-shape changes

Providers occasionally reject a request shape for specific models (for example,
newer Claude models reject `thinking.type.enabled` and require
`thinking.type.adaptive` with `output_config.effort`). Those fixes belong in the
per-backend hooks in `src/transport.ts`:

- `prepareModel` — set adapter compat flags for the routed model;
- `prepareOptions` — adjust auth shape or wrap `fetch`;
- `preparePayload` — last-chance body rewrite before the request is sent.

Because discovery returns model ids that are only known at runtime, model-
specific behavior is decided from the wire model id rather than a static list.

## Development

```bash
npm test
npm run check
```
