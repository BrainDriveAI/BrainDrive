# MCP and tool integration boundary

**Maturity: internal beta under the resolved OPEN-02 decision.** First-party services are supported only under BrainDrive's standard same-release orchestration and trusted network boundary. Custom or external MCP is experimental. The repository contains working application components, not an SDK, plugin ABI, semantic-version compatibility promise, or arbitrary third-party server guarantee.

## Discovery and execution

`discoverTools` loads each `tool_sources` entry. Built-in sources create in-process tools; MCP JSON sources are parsed by `mcp/config.ts`, which accepts Streamable HTTP servers, enforces unique ids, requires `system_shipped` sources to be `first_party`, resolves declared header environment references, and registers enabled servers. The MCP client lists tools and creates a local definition whose execution performs a bounded remote call.

An owner can set `always_send_tools` in Memory's `preferences/default.json` to choose the initial tool definitions for each chat turn. This list replaces the defaults. An empty list starts with only `tool_discover`. The model can search for other installed tools and load an authorized definition by exact name for that turn. An authorized search match includes a `load` object with the exact input for a subsequent `tool_discover` call. Loading checks authorization again. When a search finds no matches, the model can see up to 24 other deferred names with their authorization status. This does not load them or report whether the requested data exists. Loading a definition does not grant permission to execute it. Execution checks Auth again.

When the preference is absent, installed Expert pages use `default_always_send_tools` from `config.json`. The shipped list includes the scoped context reader, named skill resolver and conversation recall. A custom configuration can omit these tools. Other chats keep their usual set of available tools when the owner has no preference.

Runtime `ToolDefinition` carries name, description, approval/read-only flags, input schema, and execution callback. It does not carry MCP trust/isolation/required fields. `mcp/config.ts` validates source/trust/isolation/required server metadata, but only the `system_shipped`/`first_party` relationship is enforced; provenance is included in the generated tool description. `ToolExecutor.listTools`/`execute` authorize using the gateway auth context and tool-name permission mapping. Read-only tool names control `requiresApproval`; this is local classification, not server attestation, independent authentication, or a guarantee of no writes. `auto-approve` also skips the approval wait.

The `builtin/remaining-amount` source exposes `calculate_remaining_amount` and `calculate_total_amount`. Both are in the default tool set for scoped Expert chat. The remaining-amount tool subtracts labeled allocations and reports the signed remainder and whether the allocations fit. It checks an optional `proposed_allocation` separately, including proposals with an empty list of fixed allocations. The same receipt reports room after the fixed allocations in `remaining_amount`, the signed remainder with the proposal in `remaining_after_proposed`, and whether the proposal fits. The total-amount tool adds labeled changes to a starting amount, multiplying each signed change by its specified whole count. Both use exact two-decimal arithmetic on their arguments. The Expert's instructions govern which amounts, counts, and assumptions to use and when to present a projection.

The built-in `memory_read_page_journal` tool accepts an optional `recent_entries` count from 1 to 20. With a count, it returns complete entries newest first and indicates whether it omitted older entries. With no count, it returns the full Journal. The tool checks the full document for repair issues before returning either view. Reading either view leaves the saved history intact.

The bootstrap directs the model to read the installed Expert's instructions through the scoped context tool before replying. When the reader is deferred, the bootstrap gives its exact name to load with `tool_discover` before calling it. This guidance leaves the initial tool list unchanged. Named skill lookup follows the same display-name normalization as Settings. It checks the full normalized identifier against the active Expert’s task skills and rejects paths. The first successful `memory_read_expert_context` call each turn supplies the installed Expert's primary instructions even if the model selected only working files. The receipt includes those instructions in `primary_instructions` unless `instructions` was already selected. Later reads return the selected files. Expert follow-ups can include `recent_journal` to get the current page's five newest entries alongside Goals and Plan in one call. This view uses the same validation and older-entry indication as the dedicated Journal reader. It reports repair status if the Journal is unavailable or malformed.

`memory_append_page_journal` is in the default scoped Expert tool set. It expects the entry body and supplies the dated heading and Entry label. A leading dated heading or Entry label gives a validation error before saving. To add detail to an existing entry, pass only the detail as `entry` with a unique exact quote in `extend_entry_contains`. The model-facing schema asks for `null` for a separate new entry. The runtime also accepts the earlier form with the selector omitted. The tool checks an extension under the same write lock and authorization used for a new entry. An ambiguous or missing match leaves the Journal intact. A repeat of the same addition at the end of the entry returns `already_present`.

The model-facing schema asks for an explicit `show_change_notice` choice. Existing callers that omit it get the usual change card. A write with the value false still uses the normal authorization and saves to Memory history. Its successful receipt contains the path and `status: "saved"`. The receipt omits `page_change`, so the web client has no Journal change card to show in the stream or when restoring the conversation. The Expert skill chooses when a quiet receipt is appropriate.

When an owner has authorized a new check-in and the Journal needs attention, `memory_repair_page_journal` accepts the check-in as an optional `pending_entry`. If the original is unreadable, the tool leaves it in place and saves the dated entry to the separately authorized recovery file. Its receipt includes `recovery_path` and `pending_entry_saved: true`. Repeating the same check-in on the same day reuses the file if its contents still match. If the original is readable or can be repaired, the normal Journal writer saves the check-in after the repair. Omit `pending_entry` for advice-only recovery.

## Weekly Dinner experiment

The [Weekly Dinner package](../../../builds/typescript/examples/weekly-dinner/plugin.json) contains editable instructions only. Installing it grants no external access. Standard Expert turns filter out user replacement sources. The [integration test](../../../builds/typescript/mcp/weekly-dinner.integration.test.ts) installs the package in temporary Memory and exercises the Agent Loop with a scripted model and simulated destinations. Run `npm test -- mcp/weekly-dinner.integration.test.ts` from `builds/typescript`.

For a local model dry run, set `DINNER_TEST_MODEL` to the served model name for that test command. This adds a turn against the OpenAI-compatible loopback service on port 8090. It still uses synthetic destinations and never calls Google.

The [owner action tools](../../../builds/typescript/mcp/owner-actions.ts) restrict writes to a 30-minute event without guests on the primary calendar or plain text mail to one fixed recipient. Both request approval even in auto-approve mode. The [Composio adapter](../../../builds/typescript/mcp/composio-actions.ts) handles scoped session creation, checks tool discovery and validates execution receipts. Its session credentials stay outside Memory and are never part of the Expert ZIP. No provider settings ship with the example.

The action set suppresses identical submissions during its lifetime, including after a lost reply. That protection does not persist across restarts. Check the destination before retrying an uncertain action. A sent receipt does not prove inbox delivery.

### Weekly Dinner Planner with BrainDrive Connections

The [planner](../../../builds/typescript/examples/weekly-dinner-planner/plugin.json) works without Google. The three ZIPs in `builds/typescript/examples/dinner-packages/` contain only portable instructions and metadata. The [setup command](../../../builds/typescript/scripts/setup-planner.ts) creates a fresh local profile and installs the planner. It requires a loopback OpenAI-compatible model on port 8090, a separate single-owner Connections service and a private REST key file outside Memory. For example, from `builds/typescript` with a simulated service already running, set `root` to an unused private path, `client_file` to the private client file and `model` to the local model name.

```bash
node --import tsx scripts/setup-planner.ts "$root" http://127.0.0.1:5095 google-fixture "$client_file" "$model"
PAA_AUTH_MODE=local PAA_MEMORY_ROOT="$root/owner" PAA_SECRETS_HOME="$root/secrets" BRAINDRIVE_CONTEXT_WINDOW_TOKENS=32768 node --import tsx scripts/connected-page.ts "$root"
```

In another terminal, run `VITE_GATEWAY_PROXY_TARGET=http://127.0.0.1:8796 npm --prefix client_web run dev -- --host 127.0.0.1 --port 5086 --strictPort`. Create a local login and open Weekly Dinner Planner. Open the standalone [BrainDrive Connections preview](http://127.0.0.1:5095/google/) separately to enable either simulated service. Use **Share for review** in chat to submit the proposed details. In BrainDrive Connections, approve or decline under **Ready for your review** and check **Recent activity**. The Expert page does not manage accounts or poll for status. Planning works during an outage. Google Calendar uses New York time, private 30-minute events and no guests. Gmail sends only to the verified owner. The planner profile accepts a list of items, creates a fixed subject and places one item on each line. Item text is model-generated and may contain mistakes. Always inspect the exact content before sharing.

The [adapter](../../../builds/typescript/mcp/braindrive-connections.ts) uses a server-side REST session for one owner, application and page. A new turn discovers the current grants. Replacing the installation removes access. Identical arguments on the same binding reuse the first receipt across restarts, including a decline. A changed request requires fresh review. Check the original receipt after interruption. Stop the isolated processes to roll back. No migration of existing profiles is required. The live source requires separate agent OAuth configuration, consent and operator authorization. Never substitute a live service for a fixture.

### Connect local installations

Use a separate runtime root with its own owner, Memory and secrets. Configure local authentication, bind to `127.0.0.1` on a dedicated port and use a loopback-only web proxy. Install the reviewed package first. Include `calendar_create_event` and `email_send_to_self` in `default_always_send_tools` alongside the existing page tools to expose both actions to the model on eligible turns.

Create `connection.json` in that root. Both this file and the project key file must be owned by the runtime user, outside Memory and private to that user (mode `0600`). Supply the following fields.

| Fields | Values |
| --- | --- |
| `pageId`, `instanceId` | Page UUID and installed Expert UUID returned by the local installation flow |
| `recipient`, `timezone` | Owner email address and IANA time zone |
| `user`, `calendarConfig`, `gmailConfig` | Composio user ID and the two connected auth config IDs |
| `keyFile` | Absolute path to the project key file |

From `builds/typescript`, run `node --import tsx scripts/connected-page.ts /path/to/isolated-root`. The [launcher](../../../builds/typescript/scripts/connected-page.ts) opens the provider session. The gateway checks both IDs on each turn. Changing the installation invalidates the binding. Review the destination and content on each approval card. Decline both for a dry run. Stop the launcher to disconnect the page. Ordinary startup ignores this file.

#### Add Activepieces on a separate page

Install a second reviewed Expert on its own page. Leave the Composio binding unchanged. From the same working directory, use the [authorization helper](../../../builds/typescript/scripts/authorize-activepieces.ts) with an unused output path under the private runtime root.

```bash
node --import tsx scripts/authorize-activepieces.ts https://example.test/mcp /path/to/isolated-root/ap-oauth.json
```

Use the actual HTTPS project endpoint. For an internal CA, provide its verified certificate to Node with `NODE_EXTRA_CA_CERTS` for authorization and startup. Open the printed link locally, choose the intended project and approve the BrainDrive client. Keep the resulting grant file outside Memory with mode `0600`. The launcher rotates the grant on refresh. Each client has its own authorization. Revoke this client in the project when finished.

Create an owner-only `activepieces.json` beside `connection.json` with the second installation’s `pageId`, `instanceId`, `recipient`, `timezone`, the same project `endpoint` and an `ids` object. Set `ids.calendar` and `ids.email` to the project connection external IDs for Google Calendar and Gmail respectively. Restart the launcher. Discovery verifies both active project connections and action schemas. Invalid configured bindings stop startup. Remove the optional configuration and restart to resume the Composio-only pilot.

The project OAuth grant can reach more tools than the Expert. The [Activepieces adapter](../../../builds/typescript/mcp/activepieces-actions.ts) keeps the general action runner internal. It builds only Create Event and Send Email requests. The calendar piece uses default calendar visibility, which may expose the title to people sharing that calendar. Composio requests private visibility. Both pages require separate approval for each action. The gateway selects tools by page and installation ID. Neither page inherits the other’s tools or approval decisions.

## First-party services

`builds/mcp_release` provides three server kinds:

- `memory`: read, write, edit, delete, list, search, history, and export.
- `auth`: who-am-I, permission check, and auth-state export.
- `project`: project listing.

For an installed Expert page, reads and history look up Your Goals under the existing filename, `goals.md` or `spec.md`. Both the built-in and standalone Memory implementations take the page work lock for Goals writes. If both filenames exist, the tools support reading each by name and report the conflict before a Goals write. First-plan saves check for that conflict before writing Goals, Plan, or Journal.

The tracked full MCP configs declare all three as required first-party, system-shipped services. Configured `tool_sources` and the selected tracked JSON determine the tool graph; do not describe every runtime as having MCP tools.

On packaged macOS desktop, the supervisor gives the first-party MCP services the same bundled Git path as the gateway. The Memory service uses that executable for history and the shared Work file lock.

## Critical trust boundary

The standalone MCP services do not independently authenticate callers. Missing or malformed request-context headers default to a local owner context with owner permissions. The package's standalone Compose file binds `0.0.0.0` and publishes ports 8911–8913. Keep these services loopback-only or inside an explicitly trusted isolated network; never expose those published ports to untrusted clients.

`docker compose down -v` deletes the package's named memory volume and is destructive Tier B cleanup. It is not a routine verification step.

## Verification and known gap

Run `npm ci`, `npm test`, and `npm run build` in `builds/mcp_release`. The package uses its own lockfile and runs its tests with Vitest 5. The declared package `npm run test:integration` currently points to absent `test/integration/mcp-smoke.ts`; that dedicated package test cannot run or be cited until its entrypoint is reconciled. Standard native/Docker orchestration can still provide controlled integration evidence under its own stated prerequisites. Main-workspace MCP registration has source/config evidence but no focused declared registry/config test.

Source/tests: `builds/typescript/tools.ts`, `mcp/{config,registry,client}.ts`, `mcp/servers*.json`, `builds/mcp_release/src/{index,server-factory,first-party-tools,request-context,memory-core}.ts`, package unit tests, and [the source-adjacent README](../../../builds/mcp_release/README.md).
