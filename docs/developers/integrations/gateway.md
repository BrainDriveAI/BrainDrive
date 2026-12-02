# Gateway integration boundary

**Maturity: internal beta under the resolved OPEN-02 decision.** The supported use is the bundled BrainDrive web or Tauri client with the runtime from the same tagged release. This is not a public third-party API or a cross-version compatibility promise; during beta, routes and payloads may change when source, tests, documentation, and release notes change together.

## Current contract shape

The Fastify composition in `builds/typescript/gateway/server.ts` exposes route families for health/config, auth/session, message SSE and approvals, conversations/projects/skills, settings/providers/credentials, memory backup/export/migration, support bundles, credits, and managed account proxies. Route source and adapter tests—not this summary—define exact payloads.

The web adapter addresses routes under `/api`; browser deployments proxy that prefix, while Tauri rewrites it to the embedded gateway base and adds its desktop token. The gateway itself registers paths without `/api`.

`POST /message` validates the client request, persists the user message, composes system/project/skill/context input, resolves the active provider, and emits SSE. Expected events and persistence are traced in [request flows](../architecture/request-flows.md). Non-streaming failures use HTTP status and JSON; streaming provider/engine failures become an `error` SSE event where possible.

The Host Chat first-delta investigation has an opt-in timing mode. Setting `BRAINDRIVE_CHAT_TIMING=1` in the gateway process records route entry, preparation completion, flushed response headers, first text delta, and first SSE write; the provider adapter records its request, headers, and first text delta separately. The gateway flushes the SSE response headers before waiting for the provider's first delta so browser header arrival is a separate measurement. Because request preparation completes before headers are flushed, use the gateway preparation and provider request/first-delta marks to distinguish pre-stream work from provider wait. A test-only browser flag emits parsed-delta timing, correlated by a validated UUID sent with the request. This mode is disabled by default. Gateway logs and evaluation artifacts must contain only correlation IDs, attempt/status fields, and elapsed durations; never include prompts, generated text, request/response bodies, URLs, provider settings, owner data, or credentials.

Credits routes are owner-facing gateway routes for BrainDrive Models. `POST /credits/checkout` and `GET /credits/status` share the dedicated BrainDrive Models secret reference and encrypted vault value. `POST /credits/checkout` returns only the browser-safe checkout redirect contract: a hosted `checkout_url` plus `purchase_status: activating`; host-only checkout/status fields and key-like values are not forwarded to browser code. `GET /credits/status` does not resolve the active provider credential; active Ollama or BYOK OpenRouter selection cannot change the hosted credits key. The gateway maps hosted status into `purchase_status`: `activating` when the host reports `checkout_pending` or a legacy host response leaves local pending unresolved, `ready` when the exact status has remaining balance, `zero_balance` when settled at zero, `repair_required` when the dedicated secret is missing after prior setup or rejected by the host, and `unavailable` for transient host/network/malformed status failures. Local checkout pending is cleared only on exact ready or zero settlement, not from historical purchase totals.

The bundled Settings UI treats `activating` as bounded recovery, not indefinite progress. It polls status every three seconds for up to 120 seconds, stops on ready, zero balance, repair required, or unavailable at the deadline, and exposes a retry action that rechecks status without starting a duplicate checkout. A transient hosted status failure preserves the BrainDrive Models key metadata; only a missing or host-rejected dedicated key enters repair.

## Authentication and trust

Public routes are explicitly enumerated. In managed deployment, `PAA_MANAGED_PUBLIC_ACCOUNT_PROXY_ROUTES` defaults to enabled, making five `/account*` proxies exempt from this gateway's request-auth hook while the upstream cookie/session remains the account boundary. Optional transport-token enforcement is earlier and still applies when configured. Setting the option false restores gateway request auth. Local-owner headers, local JWT bearer tokens, and the desktop token are different contracts. The source-level `auth_mode=managed` header comparison is inconsistent and lacks a focused protected-route test; see [modes and trust](../architecture/modes-data-and-trust.md). Never expose a local gateway or upstream header-injection boundary on an untrusted network based on this internal description.

Protected routes now cross the PAA v1 Auth boundary after authentication. The gateway maps each request to a resource/action pair and denies when the Auth service denies or cannot answer. It creates a permission-free `paaAuthContext` for the Agent Loop containing the verified actor, authentication ID, timestamps, and correlation ID. The loop validates that context and requires its correlation ID to match the request metadata; credentials and permission lists are not handed to the model loop. Tool execution asks Auth again immediately before execution, and the durable audit record must be written before the tool starts. Auth outage, revocation, or audit-sink failure is fail-closed and returns a non-permitted tool result without invoking the tool.

The engine waits for approval of an Expert draft before it is saved. The web client displays the draft in a host-rendered card and submits the owner's decision. Existing chat tools outside the Expert draft flow still use the web client's automatic response in `ask-on-write` mode.

The Expert routes under `/experts/pages` open a blank page and manage its package. Install and export confirmations require a token bound to the reviewed contents and destination. Package review and download run without a model. Model turns on Expert pages use local BrainDrive Memory tools, with protected writes routed through explicit host actions.

On an installed Expert page, `POST /experts/pages/:id/work-file` creates a text file under `added/` without overwriting existing work. `DELETE /experts/pages/:id/work-file` removes an eligible work file. `GET /experts/pages/:id/work-file-history` lists Git versions of the requested page file and reads the selected version when given a commit. `POST /experts/pages/:id/copy-reference` copies the reviewed contents of a work file into the Expert's references and leaves the page file in place.

`GET /projects` returns Your Agent and Expert pages, including blank pages ready for installation or creation. Other saved documents remain in Memory. Use `POST /experts/pages` to open a new page.

## Safe validation

Tier A/B repository checks: from `builds/typescript`, run `npm test`, `npm run build`, `npm run web:typecheck`, and `npm run web:test`. A controlled provider-independent startup may validate health/config and the web shell, but provider response validation is separate Tier C work. No command in this page grants production, account, or credential authority.

Source/config/tests: `gateway/server.ts`, `auth/middleware.ts`, `auth/policy.ts`, `contracts.ts`, `engine/loop.ts`, `engine/tool-executor.ts`, `client_web/src/api/{gateway-adapter,config-adapter,runtime-api-base}.ts`, gateway integration/unit tests, and web adapter/hook tests.

The pre-Milestone-3 client contract is preserved as [historical context](../history/gateway-contract-original-client.md). It is not current authority.
