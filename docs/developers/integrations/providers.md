# Provider integration boundary

**Maturity: beta-supported built-in integrations under the resolved OPEN-02 decision.** Support covers BrainDrive's declared configuration and credential boundaries for the three named profiles in a tagged release. It does not cover every model, endpoint, provider feature, future third-party behavior, or a generic OpenAI-compatible extension contract.

BrainDrive uses the `openai-compatible` adapter with three declared profiles in `adapters/openai-compatible.json`:

| Profile | Endpoint/config source | Credential behavior |
|---|---|---|
| BrainDrive Models | Managed credits endpoint, optionally rebased by `BD_MANAGED_API_BASE` | Uses its own provider identity/entitlement and secret reference path. |
| BYOK OpenRouter | OpenRouter-compatible endpoint | May be selected before configuration; model requests require the owner's OpenRouter credential by environment reference or encrypted vault `secret_ref`. |
| Ollama | Local OpenAI-compatible endpoint | Does not require a provider secret by default; a running compatible local service/model is separate. |

These choices are independent. BrainDrive Models credits are not required for Ollama or BYOK OpenRouter. Selecting one profile must not remove or silently fund another. A completed BrainDrive Models claim may activate that profile only when the captured provider-intent revision still matches; a newer explicit OpenRouter/Ollama choice is preserved. BrainDrive-owned provider keys must never be placed in client configuration.

External provider reachability, model availability, account entitlement, pricing, and provider-specific behavior are outside BrainDrive's compatibility guarantee. Compatibility claims are limited to the configuration and tests evidenced for the tagged BrainDrive release.

## Selection and secret resolution

Runtime config selects an adapter. Preferences select an active provider profile and store provider credential policy. Preferences may contain `mode: secret_ref`, `secret_ref`, and an optional environment-reference name; schema validation rejects secret-by-value preference fields. The resolver checks the declared environment reference, then decrypts the vault with the master key, optionally prompts once if configured, and otherwise fails closed for a required secret.

OpenRouter selection and OpenRouter runtime readiness are intentionally separate. An owner may make OpenRouter the active profile before adding a key; the missing credential remains visible as unresolved onboarding/configuration and OpenRouter model requests still require an owner-supplied key. Selecting OpenRouter does not create, borrow, or transfer BrainDrive Models credit or credentials.

When BrainDrive Models has no configured key or prior setup state, the web client presents the applicable service terms inside its provider card. Until the owner agrees, the client does not mount the purchase and key form, check for email credits, or submit a saved email for a grant. The agreement applies to the current settings session. A configured key or existing activation continues through the normal balance and recovery flow. Ollama and OpenRouter remain available throughout.

BrainDrive Models credits status and checkout use the dedicated `braindrive-models` provider credential and encrypted vault value, not the active chat provider. If Ollama or BYOK OpenRouter is active, `/credits/status` still authenticates to the hosted credits service with the BrainDrive Models secret reference. A missing known BrainDrive Models secret enters repair, while a transient hosted status failure is reported as unavailable without borrowing another provider credential.

Release evidence for BrainDrive Models credit changes must show the provider boundary in both directions: Ollama and BYOK OpenRouter remain selectable without BrainDrive Models credits, and BrainDrive Models status/top-up never sends an Ollama placeholder or OpenRouter BYOK key to the hosted credits service. Use automated gateway tests for Tier A evidence and controlled staging only with explicit owner/provider authority.

The gateway resolves the effective profile and credential immediately before the chat model adapter is created. Provider network errors are classified for the stream. Endpoint reachability, model availability, account entitlement, and provider-specific behavior are not established by config parsing.

The Ollama adapter automatically reads the selected model's allocated `context_length` from `/api/ps`. On a chat request, it can load a cold model with an empty `/api/chat` request and read the allocation again before sending conversation content. If native metadata is unavailable, it checks the OpenAI-compatible catalog. The gateway applies the lowest available limit, including any explicit limit previously saved through Settings or supplied through the [settings API](gateway.md#current-contract-shape). [Ollama running models API](https://docs.ollama.com/api/ps)

## Streaming behavior

For a provider response using server-sent events, the OpenAI-compatible adapter forwards each non-empty text delta to the Agent Loop as it arrives while it assembles the complete response for tool handling, persistence, and prompt auditing. This lets the UI render assistant text during generation. If the upstream stream is interrupted before any text is exposed, the adapter retries once. After a delta has been exposed, it does not retry the request because replaying a full response would duplicate visible text; the interruption is reported through the chat stream instead. A non-streaming provider response remains available as a completed response, but cannot provide incremental first-word delivery.

For a bounded Host Chat latency investigation, the gateway and OpenAI-compatible adapter support opt-in phase timing when the gateway process is launched with `BRAINDRIVE_CHAT_TIMING=1`. It records correlation IDs, provider attempt numbers, and elapsed durations at gateway entry/pre-stream/header/first-delta/SSE-write and provider request/header/first-text-delta boundaries. The web client emits its parsed-delta timing event only when the test-only `window.__BRAINDRIVE_CHAT_TIMING__` flag is enabled; a validated per-turn UUID links the browser observation to the gateway record. Timing is disabled by default. These records must remain content-free: do not log prompts, generated text, request or response bodies, URLs, provider settings, owner data, or credentials. Evaluation artifacts should retain only the allowlisted IDs, statuses, and timing fields.

## Authenticated request context

Provider adapter requests are created only after the Gateway has authenticated the caller and established the PAA permission-free `auth_context`. The adapter request carries that verified context together with the matching correlation ID so the Agent Loop can reject forged, missing, expired, or mismatched handoffs before any provider call is attempted. Provider selection and credential resolution remain separate from authorization; the provider adapter does not receive a caller-supplied permission list.

The web message request may also include a strict, optional `metadata.interface_context` describing whether the owner is in Your Agent or a page, which screen is open, and (when applicable) the page or document name, path, and edit state. The Gateway validates and forwards this as client context to help orient the Agent Loop. It is informational UI state, not authenticated identity, authorization, or proof of project isolation; only the Gateway-derived `auth_context` controls authorization.

The Gateway uses the optional `metadata.expert_opening` flag to record the displayed Expert question alongside the owner's first answer. The Gateway adapter removes the display flag when building the Agent Loop request. The Expert's package supplies the question through [scoped Expert context](gateway.md#current-contract-shape).

## Verification boundary

Safe Tier A checks are the adapter/config/resolver/provider-activation tests and runtime build. They use unit, mock, or in-process evidence, not live provider compatibility evidence. Any live provider call is Tier C: it needs explicit owner authority, a selected independent profile, sanitized evidence, and bounded resource use. Do not use a BrainDrive Models credential to claim OpenRouter or Ollama evidence, or vice versa.

Source/tests: `builds/typescript/adapters/openai-compatible.json`, `adapters/index.ts`, `adapters/openai-compatible.ts`, `adapters/openai-compatible.test.ts`, `config.ts`, `secrets/resolver.ts`, `gateway/provider-activation.ts`, their tests, and gateway settings/message routes.
