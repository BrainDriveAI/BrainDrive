# Request, stream, tool, and persistence flows

**Status:** Current description of observed repository behavior; not a public API compatibility promise.  
**Parent:** [Architecture overview](README.md)  
**Related:** [Gateway integration](../integrations/gateway.md), [MCP and tools](../integrations/mcp-and-tools.md), [Modes, data, and trust](modes-data-and-trust.md)

BrainDrive does not have one universal request flow. The route, authentication mode, selected provider profile, tool availability, and client-side commands determine which participants run and which state changes.

## Trace A — web message through gateway, engine, tool, and persistence

### Participants

1. `useGatewayChat.ts` owns the web conversation state and consumes typed stream events.
2. `gateway-adapter.ts` sends `POST /api/message`; `runtime-api-base.ts` keeps `/api` in a browser or resolves the native Tauri gateway and desktop token.
3. Vite or the deployment proxy forwards browser `/api`; the Tauri client calls its embedded loopback gateway directly.
4. `gateway/server.ts` applies transport authorization when configured, then request authentication, validates the request, persists the user message, assembles the prompt, and opens the SSE response. Strict web metadata carries the client, project, and typed interface context to the engine. The authenticated Expert skill action, when present, is used for tool setup for the current turn. The gateway then resolves the request-time effective provider configuration and credential inside the stream try block, so those failures can be returned as SSE errors.
5. `runAgentLoop` calls the selected model adapter, exposes only tools allowed by the request auth context, and emits model/tool/approval events.
6. For the [local Weekly Dinner pilot](../integrations/mcp-and-tools.md#connect-local-installations), the gateway selects at most one tool set by matching the page and Expert installation IDs. Composio, Activepieces and BrainDrive Connections use separate bindings. For a dynamic source the owner adapter discovers available actions on each matching turn. BrainDrive authorizes sharing the proposal, then the owner reviews the final write in Connections. The standalone service shows account status and receipts. Opening an Expert page does not query the service. Each action requires its own approval before dispatch. `ToolExecutor` invokes an in-process or configured MCP-backed tool. MCP clients use Streamable HTTP and forward the derived request context to a declared server.
7. The gateway records tool messages and assistant text in the conversation repository and formats client SSE events.

A recoverable tool failure can include structured `details` in its result. The executor passes these to the model separately from the operational error message. The conversation can retain those details. For example, Memory can identify missed amount references from the current turn’s authorized read. See [Memory and secrets](memory-and-secrets.md) for the limits.

When a tool is deferred, the model can search with `tool_discover`. For a permitted match, the model can send the returned `load` object to `tool_discover` to obtain the definition for this turn. Calling the tool is a separate step. Auth checks permission again at execution, so revoking access after discovery still takes effect. See [discovery and execution](../integrations/mcp-and-tools.md#discovery-and-execution).

The selected adapter can report a model's context limit before the gateway constructs the budget. The stream distinguishes an unknown budget, a prompt that exceeds a known budget, and a provider connection failure.

Create an Expert displays a turn failure in the interview where the next response would appear and shows the submitted request below it. The client can restore a recorded failure when the draft reopens. **Try Again** uses that request and its failure ID so the Gateway can retry the same turn without duplicating the owner's message.

When a guided Expert save is confirmed, the client brings the save card into view as the page opens its chat. The confirmation stays in chronological order with the interview and later messages. On ordinary returns, the client restores the conversation's reading position.

Assistant chat displays single newlines in Markdown as line breaks, during streaming and when restoring a saved conversation. Text still wraps to fit the chat column, and Markdown lists, tables, and code blocks retain their structure.

### Non-participants

- The web client does not call a model provider directly and does not read the secret vault.
- The model provider does not authorize tools or write BrainDrive memory by itself.
- MCP services do not select provider profiles or manage browser authentication.
- Memory backup and migration do not run merely because a message is streamed. The `after_changes` backup scheduler polls/debounces dirty Git status; it is not a callback that proves a completed mutation, and tool mutations that commit immediately may leave no dirty state for that trigger.

### Events and decisions

- `POST /message` becomes browser route `POST /api/message` through the client base.
- The response uses `text/event-stream`. Events include `text-delta`, `tool-call`, `tool-result`, `approval-request`, `approval-result`, `context_notice`, `error`, and `done`. When the Gateway summarizes or omits older turns, including during a tool continuation, the client places the first notice of each kind beside the affected turn. Later notices of the same kind are deduplicated within that conversation for the live client session. The full transcript remains in Memory.
- When a tool requires approval, the web client displays a keyboard-operable review card and submits the owner’s decision. When a new conversation’s saved ID reaches the page list, the client keeps that conversation’s live stream and pending review attached to the same chat. Auth resolves the exact request and cancels an unanswered review when its stream closes.
- Repeat-call, safety-iteration, unavailable-tool, and permission guards can return error tool results before execution. The chat Memory policy checks the resource targeted by a file mutation. Page metadata guides the model and bounds page-specific tools such as Expert review and restore. Ordinary Memory reads can use context from other pages.

### Trust boundary

The browser/Tauri-to-gateway hop is an authentication boundary. The gateway derives `request.authContext`; it does not accept model output as authority. Tool discovery classifies configured sources, and each tool is filtered by permissions before listing or execution. A desktop transport token authorizes the loopback transport, while the gateway auth middleware still constructs the trusted local auth context from initialized auth state.

For the PAA v1 boundary, the gateway also asks the Auth service to authorize each protected route as a resource/action pair. After authentication, it creates the permission-free `paaAuthContext` containing the actor, authentication ID, authentication timestamp, and correlation ID. The Agent Loop validates that context and uses the same correlation ID; it does not accept a caller-supplied permission list or an unverified context. Tool execution performs a fresh Auth authorization immediately before execution and records the durable tool-action audit before starting the tool. Auth or durable-audit failure therefore prevents the tool call, and a revoked actor is denied even when an earlier context was active.

### Persistence

- User, assistant, and tool messages are written through `GatewayConversationService` and the configured markdown conversation repository. The repository also stores a review’s tool identity and terminal outcome as conversation metadata for the client’s history view. Review metadata stays outside the messages sent to the model.
- The first-plan and Plan update tools share a limit of two consecutive rejected attempts per turn. Goals edits have their own two-attempt limit. A missed passage in each file leaves one opportunity to correct each edit. A Journal append does not reset these limits. The Gateway preserves the outstanding edits with the original turn so the client can show them after a restart.
- The Gateway determines the [local calendar date](../integrations/gateway.md) from the recorded user message and the client's time zone. The Agent Loop passes that date to in-process tools with the turn context, so an approval delay can advance the saved-at timestamp while the Journal keeps the reporting date.
- Project association, prompt-audit artifacts, and audit logs can write under the configured memory root when their features are active.
- Memory tools may write/delete owner memory and create Git commits. Their declarations and auth context determine approval and permission behavior.
- Provider credentials are resolved from environment references or the encrypted vault and are passed to the adapter in memory; they are not conversation content.

Your Agent and Expert chat use the same shipped tools. The Expert's validated page binding identifies its instructions and skill inventory. The chat Memory policy reserves changes to steering files and configuration for owner actions. The model can use the page-work tool from either chat to save an existing Goals or Plan change with its Journal reason. The client draws the notice from that tool's confirmed result. The Starter uses its shared Memory file to propose an Expert and its initial Goals, Plan, and Journal on a blank page. Save Expert approves that draft. The package and the page files are saved together, with the page files kept outside the package. An explicit chat request to restore a named file uses its exact Memory path and saved version. An Expert chat confines the restore to work on that page. Your Agent can also restore retained work from a deleted page, owner instructions, and damaged package files. Both require owner approval for the restore.

A direct skill-save request typed into an Expert's composer carries a structured owner action for that page and turn. The client recognizes direct requests to remember a procedure or save a skill, and sends transferred text as ordinary chat. Auth verifies the owner and the tool permissions. The tool validates the reviewed package revision and creates one new skill, with any Markdown templates, using the same package validation and history as Page Settings. The client shows the saved files from the confirmed tool result.

The Journal append tool resolves the named destination to one active Expert page. Auth authorizes the write to the resolved Journal before the tool records the change in Memory history. The successful tool result names the page used by the client's notice. The Starter and the shared page-work guidance are stored in Your Memory. Provisioning refreshes recognized bundled versions and preserves owner-edited versions. Settings explains when an installed Expert's declaration is missing or invalid. Recovery follows the existing approved file restore.

The web client groups consecutive visible page-work receipts from the same turn into one expandable status line. The line names the saved files, and expanded details render the receipt's Markdown. The client applies the same grouping when it restores a conversation from Memory.

Model Settings saves record revisions of `preferences/default.json` in Memory history. From Your Agent, an owner can review and approve an earlier model and provider selection. Restore checks that the reviewed Settings are still current, validates the selected provider against current Settings, and records a new revision. Credentials, provider endpoints, service state, and other preferences retain their current values.


## Trace B — public `/config` mode discovery bypasses auth and the engine

### Participants

`config-adapter.ts` calls `/api/config` through `runtime-api-base.ts`. A browser keeps the relative `/api` path for its proxy; Tauri resolves the embedded gateway URL and may add its desktop token. The gateway public `GET /config` route reports deployment mode, gateway URL, install mode/location, version, and feature flags. The web adapter supplies its own billing URL fallback; the gateway response does not currently include `billing_url`.

### Non-participants

Request auth middleware, `POST /message`, `runAgentLoop`, the model adapter, provider credential resolution, conversations, approvals, and tools do not participate. No SSE stream opens and no owner state is written.

### Events, trust, and persistence

The route is explicitly exempt from transport-token and request-auth checks so a client can discover how to authenticate. It returns process/config-derived metadata and has no persistence. The web adapter retries failures and eventually defaults its client view to local mode; that fallback is degraded client behavior, not evidence that the server is local or healthy.

The independent deployment, install, auth, client-transport, and packaging dimensions are compared in the full [mode matrix](modes-data-and-trust.md); this bypass does not collapse them into one “mode.”

## Trace C — `/skills` command bypasses the chat/model path only

`useGatewayChat.ts` recognizes the exact `/skills` command, calls authenticated `GET /skills`, and updates local messages/loading/tool status. Gateway transport and request auth still apply, but `POST /message`, provider resolution, engine, tools, SSE, and conversation persistence do not. “Bypass” here does not mean authorization bypass.

### Source evidence

- Web request/stream handling: `builds/typescript/client_web/src/api/useGatewayChat.ts`, `gateway-adapter.ts`, `runtime-api-base.ts`, and their tests.
- Gateway assembly and persistence: `builds/typescript/gateway/server.ts`, `conversations.ts`, `context-window.ts`, and gateway tests.
- Engine and approvals: `builds/typescript/engine/loop.ts`, `tool-executor.ts`, `approval-store.ts`, plus `loop.test.ts`. PAA context validation, route/action authorization, revocation, and fail-closed tool/audit behavior are implemented in `builds/typescript/auth/policy.ts` and the gateway/tool boundaries.
- Tool/MCP discovery: `builds/typescript/tools.ts`, `mcp/config.ts`, `mcp/client.ts`, and `mcp/registry.ts`.

### Focused checks

From `builds/typescript`: `npm test`, `npm run build`, `npm run web:typecheck`, and `npm run web:test`. From `builds/mcp_release`: `npm test` and `npm run build` when MCP/tool claims change.
