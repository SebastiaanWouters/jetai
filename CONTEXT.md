# JetBrains AI Assistant and Junie CLI: architecture/API research

> Research snapshot: local Junie CLI **2548.5**, locally installed JetBrains AI/Junie jars, official JetBrains documentation available on 2026-08-10, runtime logs, and clearly labeled community reverse engineering. This is not an official API specification. Internal hosts, paths, headers, and model IDs are versioned implementation details and may change.

## Executive summary

JetBrains AI Assistant and Junie are related products using the JetBrains AI platform, but they are not the same client or protocol:

- **AI Assistant** is an IDE feature suite (chat, completion, explanations, refactoring helpers, commit messages, etc.). In JetBrains-subscription mode it primarily talks to the JetBrains AI/Grazie gateway at `https://api.jetbrains.ai/`, which brokers requests to models hosted by JetBrains or external providers.
- **Junie** is an autonomous coding agent available in IDEs and as a standalone JVM-based CLI. The CLI's JetBrains-provider mode uses JetBrains' **Ingrazzio** LLM proxy at `https://ingrazzio-cloud-prod.labs.jb.gg`.
- Ingrazzio is now described in official Junie documentation as JetBrains' internal/native proxy protocol. It accepts provider-native request shapes (OpenAI Responses/Chat Completions, Anthropic Messages, Google, xAI) plus JetBrains-specific routing and license headers.
- Neither service is a stable public OpenAI-compatible API. Parts of the LLM body are provider-compatible, but authentication, routing, account checks, model registry, credits, tools, and headers are JetBrains-specific.
- JetBrains Account login in the CLI is OAuth 2.0 Authorization Code + PKCE with refresh tokens and a loopback callback. A separate `JUNIE_API_KEY`/`perm-...` token supports automation and usage-based billing. BYOK bypasses JetBrains subscription billing and usually sends requests directly to the provider.
- Model availability is determined by authentication/provider. Junie has stable aliases such as `sonnet`, `opus`, `gpt`, and `gemini-pro`, but JetBrains can remap those aliases to concrete model versions. `Default` is dynamically chosen. Junie also silently selects a faster/helper model for summarization, routing, memory, and similar internal work.

## 1. Product relationship and differences

### JetBrains AI service

The JetBrains AI service is the common commercial/platform layer. Official documentation says it powers:

- JetBrains AI Assistant
- JetBrains Junie
- Grazie products

It brokers multiple model providers and also hosts some models directly. The legal service-provider page currently says JetBrains hosts **Mellum** and **Gemma**, while JetBrains AI may use OpenAI, Google, AWS/Bedrock, Anthropic, and xAI as subcontractors.

### AI Assistant

AI Assistant is deeply integrated into IDE workflows. It has many small feature-specific requests in addition to chat: context collection, title generation, documentation, code generation, completion, VCS helpers, naming, etc. Different features can be assigned different model profiles and fallback profiles.

### Junie

Junie is an agent runtime. It repeatedly:

1. builds context from the repository and instructions;
2. sends a model request with a large system prompt and tool schemas;
3. executes model-selected tools (read files, search, edit, shell, MCP, web search, URL extraction, etc.);
4. appends tool results to the conversation;
5. continues until the task is complete.

The CLI stores session events and transcripts under `~/.junie/sessions/`. It also supports interactive, non-interactive, ACP, remote, review, plan, and gateway modes.

**Practical distinction:** AI Assistant assists individual IDE actions; Junie owns a multi-step task loop. Junie can appear inside AI Assistant/AI Chat, but its runtime, prompts, session state, and LLM transport are distinct.

## 2. Hosting and network topology

### AI Assistant / JetBrains AI gateway

The public platform configuration at:

`https://www.jetbrains.com/config/JetBrainsAIPlatform.json`

currently publishes:

| Priority | Base URL | Status |
|---|---|---|
| 1 | `https://api.jetbrains.ai/` | current |
| 2 | `https://api.app.prod.grazie.aws.intellij.net/` | deprecated |
| provider/region | `https://aws.api.jetbrains.ai/` | AWS route |
| provider/region | `https://gcp.api.jetbrains.ai/` | GCP route |

JetBrains' network-blocking documentation names the first two as the AI Assistant service URLs (and `https://api.ai.jetbrains.com.cn/` for Mainland China).

Subscription-mode topology:

```text
IDE / AI Assistant
    -> JetBrains AI gateway (api.jetbrains.ai; Grazie protocol)
        -> JetBrains-hosted model, or
        -> OpenAI / Anthropic / Google / AWS Bedrock / xAI
    <- streamed response through the gateway
```

Official activation docs say the JetBrains AI service coordinates/forwards the request. BYOK topology is generally direct:

```text
IDE / AI Assistant -> configured provider or local endpoint
```

AI Enterprise can instead use organization-controlled/on-premises deployment and configured providers.

### Junie CLI

Static inspection of `junie-release-2548.5.jar` confirms these production URLs:

| Purpose | URL |
|---|---|
| JetBrains Account OAuth | `https://oauth.account.jetbrains.com` |
| Junie native LLM gateway | `https://ingrazzio-cloud-prod.labs.jb.gg` |
| Junie web/account site | `https://junie.jetbrains.com` |
| IDE OAuth callback also embedded | `https://account.jetbrains.com/oauth2/ide/callback` |

Junie update checks additionally use the Junie site and GitHub releases. Runtime socket/log inspection on this machine observed the OAuth host, Ingrazzio, and JetBrains resource/update hosts.

Official Junie docs now explicitly call **Ingrazzio** “JetBrains' internal proxy protocol that Junie uses to communicate with LLM providers.” It is a gateway/proxy, not an LLM itself.

```text
Junie CLI
    -> JBA OAuth (identity/token refresh)
    -> Ingrazzio (license/account check, LLM proxy, web search, URL extraction)
        -> selected upstream LLM/search service
```

With BYOK, Junie contains native clients and sends directly to OpenAI, Anthropic, Google, xAI, OpenRouter, etc. With a custom Ingrazzio proxy, JBA auth is bypassed and caller-configured headers are used.

## 3. Junie endpoints

### High-confidence, current endpoints

These are documented officially, present in CLI 2548.5 bytecode/logs, or both:

| Method | Path/base | Purpose | Confidence |
|---|---|---|---|
| POST/stream | base path and provider-native paths | LLM chat | official + observed |
| POST | `/v1/responses` | OpenAI Responses-shaped LLM call | observed in current logs/jar |
| POST | `/v1/chat/completions` | OpenAI Chat Completions-shaped call | observed in current logs/jar |
| POST | `/search` | server-side web search | official + bytecode |
| POST | `/extract` | fetch/extract URL contents | official + bytecode |
| GET | `/auth/test` | validate token and return account/license state | official + bytecode |
| GET | `/auth/reset` | reset/re-evaluate cached license state | official + observed |
| POST | `https://oauth.account.jetbrains.com/oauth2/token` | authorization-code exchange and refresh | bytecode + logs |
| GET/POST | Junie update-info endpoint | CLI update metadata | observed; not part of LLM API |

The full chat URL depends on the provider client. Current logs contain calls to:

- `https://ingrazzio-cloud-prod.labs.jb.gg/v1/responses`
- `https://ingrazzio-cloud-prod.labs.jb.gg/v1/chat/completions`

Official proxy documentation describes the base path as handling streaming chat and says `X-Keep-Path` allows the provider path to be retained.

### Auth-test response

CLI 2548.5 serializes an `IngrazzioAuthInfo` object with:

```json
{
  "username": "...",
  "active": true,
  "balanceLeft": 0.0,
  "licenseType": "...",
  "balanceUnit": "...",
  "meta": {},
  "authType": "..."
}
```

This is why Junie can show authentication state, license type, and remaining balance without querying an LLM provider directly.

### Additional/versioned endpoints

Older Grazie gateway libraries and community captures expose many versioned APIs such as task streaming, model profiles, credits, quota, feedback, indexing, and attributes. Examples reported in inspected jars/community captures include:

- `/user/v5/llm/profiles/v3` (present in current CLI's enterprise/TBE code)
- `/llm/profiles/v9`
- `/llm/credits/v1`
- `/task/stream/v4/`, `/task/stream/v5/`
- `/quota/get`
- `/api/analytics/events`

Treat this group as **version-/deployment-specific, not a supported Junie public API**. In particular, captures have used older hosts such as `ingrazzio-for-junie-cloud-prod.labs.jb.gg` and `ingrazzio-junie-prod.labs.jb.gg`; CLI 2548.5's production environment uses `ingrazzio-cloud-prod.labs.jb.gg`.

## 4. How Junie sends messages

### JetBrains subscription provider

Junie constructs provider-native JSON and sends it through Ingrazzio. The current jar includes complete serializers/stream parsers for:

- OpenAI Chat Completions
- OpenAI Responses
- Anthropic Messages
- Google/Gemini
- xAI/Grok

A representative OpenAI Responses request is structurally:

```json
{
  "model": "concrete-provider-model-id",
  "instructions": "...optional system instructions...",
  "input": [
    {"role": "user", "content": "..."},
    {"type": "function_call_output", "call_id": "...", "output": "..."}
  ],
  "tools": [
    {
      "type": "function",
      "name": "read_file",
      "description": "...",
      "parameters": {"type": "object", "properties": {}}
    }
  ],
  "tool_choice": "auto",
  "parallel_tool_calls": true,
  "reasoning": {"effort": "high"},
  "stream": true
}
```

An OpenAI Chat Completions call instead uses `messages`, `tools`, `tool_choice`, `reasoning_effort`, etc. Anthropic calls use `system`, `messages`, `tools`, `max_tokens`, `thinking`, `anthropic-version`, and optional beta headers.

Responses are normally streamed as **SSE** and decoded using the selected provider's event schema. The local agent loop, not Ingrazzio, executes repository/shell/MCP tool calls. Web search and URL extraction are exceptions: the local client calls the Ingrazzio `/search` and `/extract` tools, so the external search/fetch happens behind JetBrains' gateway.

### Ingrazzio headers

Current bytecode confirms these headers:

```http
Authorization: <token-type> <token>
X-Secondary-Auth: ...                 # when required
X-LLM-Model: openai|anthropic|google|grok|...
X-Keep-Path: true
X-Forced-Licence: ...                 # optional
X-Accept-EAP-License: ...             # channel-dependent
X-Accept-Release-License: ...
X-Client-Execution-Id: ...
X-Client-Feature-Id: ...
Grazie-Agent: {"name":"...","version":"..."}
Content-Type: application/json
```

Search/extract additionally use `X-Tool`; search's tool marker is `tavily` in inspected code. `X-Secondary-Auth` supports auth modes where a primary gateway identity and a second credential are both needed.

The key point is that “OpenAI-compatible body” does **not** mean “OpenAI-compatible service”: correct Ingrazzio authorization, model-family routing, license headers, path behavior, and stream decoding are still required.

### BYOK/custom models

Junie custom model profiles support four wire formats:

- `OpenAICompletion` (`/v1/chat/completions`)
- `OpenAIResponses` (`/v1/responses`)
- `Google`
- `Anthropic`

A profile provides `baseUrl`, model `id`, API type, optional API key, extra headers/body, context length, and separate `primaryModel`/`fasterModel`. API keys can reference environment variables.

## 5. Model selection and discovery

### Junie

Sources of models are merged from:

1. **Junie provider** — models available through JBA login or Junie API key.
2. **BYOK providers** — OpenAI, Anthropic, Google, xAI, OpenRouter (current CLI also exposes Copilot and LiteLLM switches).
3. **Custom profiles** — `$JUNIE_HOME/models/*.json`, `.junie/models/*.json`, and explicit `--model-location` directories.
4. **Configured proxies** — currently Ingrazzio and Bedrock proxy kinds.
5. **Local provider discovery** — integrations can probe Ollama/LM Studio/LiteLLM model lists.

Selection can come from `/model`, `--model`, `JUNIE_MODEL`, config files, or session settings. `--provider`/`JUNIE_LLM_PROVIDER` forces a BYOK/proxy provider.

Provider resolution when only a model is specified:

1. Prefer the Junie/JetBrains provider if authenticated.
2. Otherwise choose the first connected BYOK provider offering the model.

Stable aliases are server/team-controlled mappings. At the documentation snapshot they include:

| Alias | Family |
|---|---|
| `sonnet` | Anthropic Claude Sonnet |
| `opus` | Anthropic Claude Opus |
| `gpt` | OpenAI GPT |
| `gpt-codex` | OpenAI Codex |
| `gemini-pro` | Google Gemini Pro |
| `gemini-flash` | Google Gemini Flash |
| `grok` | xAI Grok |

Do not hardcode the concrete mapping: JetBrains explicitly says aliases may change based on internal evaluations. `Default` is dynamically selected for price/quality.

Junie uses at least two logical model roles:

- **primary model**: main reasoning/code generation;
- **faster/helper model**: context summaries, classification/routing, memory extraction, capability filtering, and other internal tasks.

Thus selecting one model does not guarantee every request uses it. With BYOK, helper calls still use the same provider and are billed there.

### AI Assistant

AI Assistant obtains a catalog from the JetBrains AI service and combines it with models discovered from configured providers/local endpoints. The exact production model-catalog endpoint is not documented as a public contract; installed clients contain versioned “profiles” APIs.

Selection is both user- and feature-driven:

- Chat offers a user-visible model selector.
- IDE features have assigned model profiles and fallback profiles.
- “Core features,” “instant helpers,” and completion can use different models.
- Local/OpenAI-compatible models can be manually assigned; the default local model context setting is 64k tokens.
- Completion is special: FIM/edit-prediction models such as JetBrains Mellum are not interchangeable with ordinary chat models.

This explains why network traces can show several model IDs even during one apparent workflow.

## 6. Authentication

### Junie JetBrains Account OAuth

Static inspection gives a conventional OAuth 2.0 Authorization Code + PKCE flow:

```text
client_id = junie-cli
scope = offline_access openid jb-authn-service
redirect_uri = http://localhost:<ephemeral-port>
token endpoint = https://oauth.account.jetbrains.com/oauth2/token
```

Authorization request parameters include:

- `client_id`
- `scope`
- `state`
- `code_challenge`
- `redirect_uri`

Token exchange uses:

```text
grant_type=authorization_code
code=<authorization code>
redirect_uri=<same loopback URI>
client_id=junie-cli
code_verifier=<PKCE verifier>
```

Refresh uses:

```text
grant_type=refresh_token
refresh_token=<saved refresh token>
client_id=junie-cli
```

The CLI launches a loopback HTTP server, opens the browser, validates state/code, exchanges the code, and stores access/refresh/ID-token data. A manual-code fallback exists when the local authenticator cannot be initialized.

The OAuth response fields include `id_token`, `access_token`, `token_type`, `refresh_token`, `scope`, and `expires_in`. The resulting identity is transformed into the token form Ingrazzio expects; current code supports several token/auth type labels and optional secondary auth.

### Junie API key / permanent token

Official docs offer `JUNIE_API_KEY` or `junie --auth=perm-...`, generated at `https://junie.jetbrains.com/cli`. This is designed for headless/CI use and usage-based billing. In current/default flows it is sent as Ingrazzio authorization material; exact token exchange behavior has varied across releases.

A permanent-token management endpoint found in older/current activation code is:

`https://oauth.account.jetbrains.com/api/rest/users/me/permanenttokens?fields=token,name,id`

It requires a JBA bearer access token and can mint named CLI tokens. This endpoint is an account implementation detail, not a documented public Junie SDK.

### Credential storage

Junie prefers OS secure storage where available. Official configuration docs acknowledge a plaintext fallback file `~/.junie/secure_credentials.json`; permissions and backups therefore matter. Never copy this file into a repository or expose it in diagnostics. CLI flags can also leak tokens via process listings/shell history, so environment/secret-store injection is preferable in CI.

### AI Assistant auth

AI Assistant subscription activation uses the IDE's JetBrains Account identity/license flow and JetBrains AI gateway auth. Installed IDE jars/logs show gateway auth paths under `api.jetbrains.ai`, including JetBrains-license token exchange/provide-access flows. These are Grazie/JBA protocols, not a user-facing API key compatible with OpenAI.

Alternative modes:

- provider API key (BYOK);
- provider OAuth for a specific agent;
- provider-specific auth;
- ACP agent auth;
- AI Enterprise organization identity/configuration.

When combined, official priority is generally: agent provider OAuth first for that agent, then BYOK for compatible features, then JetBrains AI for remaining features.

## 7. Subscription, credits, and billing

There are three materially different payment paths:

### JBA + JetBrains AI plan

Logging into Junie/AI Assistant with a subscribed JetBrains Account consumes the plan's **AI Credits**. Credits are a dollar-denominated abstraction, but consumption is calculated dynamically, primarily from input/output token counts and model price. Long context and expensive/reasoning models cost more; agentic Junie work can consume substantially more than a single chat request.

The included quota renews every 30 days from first use. Included monthly credits expire at renewal. Purchased top-up credits are used after included credits and generally expire after 12 months. Organization plans may use a shared pool and administrator limits.

Plan prices/credit quantities have changed and differ for individual vs organization licensing; consult the live licensing page rather than embedding numbers in software.

Junie's `/usage` command exposes session token/model costs and remaining balance. The `/auth/test` response also carries balance/license metadata.

### `JUNIE_API_KEY`

Official Junie quickstart describes this as **usage-based billing**, generated from the Junie CLI web page. It is suitable for automation where an interactive JBA subscription login is undesirable.

### BYOK

Requests are charged directly by the selected third-party provider. If both a JetBrains plan and a BYOK key can serve the selected model, Junie documentation says BYOK usage is billed to the BYOK provider. AI Assistant similarly prefers BYOK for compatible features and can fall back to JetBrains AI for unsupported features.

A JetBrains AI subscription therefore grants service access/quota; it does not hand the user a generic OpenAI API credential, and it should not be assumed to authorize arbitrary third-party clients against internal endpoints.

## 8. Data handling implications

- Subscription mode sends prompt plus selected code/context to the JetBrains gateway and onward to the model provider.
- BYOK generally sends the data directly to the configured provider.
- AI Assistant may add file types, frameworks, project context, and code fragments beyond the literal user prompt.
- AI Assistant has an “Open AI Assistant Requests Log in Editor” action showing prompts sent during the current session.
- Detailed product-improvement collection, including full model communication, is opt-in and documented as disabled by default.
- `.noai` disables AI Assistant for a project; `.aiignore` (and supported equivalent ignore files) excludes selected files, subject to JetBrains' documented caveat that unforeseen processing may still occur.
- Junie sessions persist transcripts/events locally; treat `~/.junie/sessions` as sensitive.

## 9. What is safe to build against?

### Supported surfaces

- Junie CLI command-line/headless interface and JSON output
- ACP mode for IDE/editor integration
- Custom LLM profiles with documented API types
- Documented custom proxy configuration (currently EAP)
- BYOK provider APIs under the provider's own contract
- MCP, skills, commands, and config files

### Unsupported/fragile surfaces

- Calling `api.jetbrains.ai` or Ingrazzio directly as if it were a public OpenAI API
- Hardcoding internal `/llm/profiles/vN`, task, quota, or auth endpoints
- Reusing private JBA/Junie tokens in an unofficial bridge
- Hardcoding model aliases to concrete provider IDs
- Depending on custom `X-*` headers remaining stable

Direct Ingrazzio experiments may work, but can break with server/client releases and may conflict with service terms or subscription intent. Prefer invoking the CLI, ACP, or a documented custom-model/proxy extension point.

## 10. Confidence and unresolved details

### High confidence

- AI Assistant base URLs and Junie production base URLs
- Ingrazzio's role as Junie's native internal LLM proxy
- JBA PKCE parameters/client ID/scopes/token endpoint
- `/search`, `/extract`, `/auth/test`, `/auth/reset`
- provider-native request schemas and SSE streaming
- Ingrazzio routing/license header names
- provider/model-selection precedence and helper-model behavior
- subscription vs API-key vs BYOK billing distinction

### Medium confidence

- exact request-path choice for every provider/model in current production
- whether a particular JBA/API-key mode uses direct bearer auth or a short-lived exchanged token in every release
- exact current model-profile/credits endpoint outside enterprise code

### Unknown or deliberately not claimed

- internal Kubernetes/cloud deployment details for Ingrazzio
- upstream provider chosen for every alias at runtime
- server-side retention beyond JetBrains' published policies/contracts
- a complete, stable endpoint catalog (none is publicly promised)

## Sources

### Official JetBrains

- JetBrains AI service overview: https://www.jetbrains.com/help/ai/jetbrains-ai.html
- AI Assistant activation/routing: https://www.jetbrains.com/help/ai-assistant/activation-scenarios.html
- AI Assistant providers/models: https://www.jetbrains.com/help/ai-assistant/use-custom-models.html
- Supported models: https://www.jetbrains.com/help/ai-assistant/supported-llms.html
- Plans, quotas, and credits: https://www.jetbrains.com/help/ai-assistant/licensing-and-subscriptions.html
- Data handling: https://www.jetbrains.com/help/ai-assistant/how-we-handle-your-code-and-data.html
- Network service URLs: https://www.jetbrains.com/help/ai-assistant/disable-ai-assistant.html
- Public platform endpoint config: https://www.jetbrains.com/config/JetBrainsAIPlatform.json
- Service providers/subcontractors: https://www.jetbrains.com/legal/docs/terms/jetbrains-ai/service-providers/
- Junie CLI quickstart: https://junie.jetbrains.com/docs/junie-cli.html
- Junie model selection: https://junie.jetbrains.com/docs/junie-cli-model-selection.html
- Junie CLI reference: https://junie.jetbrains.com/docs/parameters.html
- Junie custom models: https://junie.jetbrains.com/docs/custom-llm-models.html
- Junie configuration: https://junie.jetbrains.com/docs/junie-cli-configuration.html
- Junie custom proxies/Ingrazzio: https://junie.jetbrains.com/docs/custom-proxies.html

### Local primary evidence

- `~/.local/share/junie/versions/2548.5/junie-app/lib/app/junie-release-2548.5.jar`
- `~/.junie/logs/` (reviewed without copying credentials)
- Installed JetBrains AI/Grazie jars under `~/.local/share/JetBrains/`
- Earlier local runtime/static report: `~/Work/junie-proxy/findings/2026-03-25-junie-deep-findings.md`

### Community evidence (used only for historical/versioned details)

- Reverse-engineered Junie endpoint notes: https://github.com/Haehnchen/playground-garbage-collector/blob/main/jetbrains-intellij/junie-api/junie-cli-api-documentation.md

Community findings are internally inconsistent because they combine several CLI generations and gateway hosts; official docs and current local bytecode/runtime observations take precedence.
