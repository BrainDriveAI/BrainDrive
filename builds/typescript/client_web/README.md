# BrainDrive Web Client

<!-- catalog-contract:start web-client-boundary -->
> **Document contract**
> - Purpose: Define the source-adjacent web-client boundary and checks.
> - Audience: Recurring contributors, Maintainers.
> - Status: Current on `dev`.
> - Owner role: runtime-maintainers.
> - Expected outcome: A contributor finds web source, adapters, design authority, and checks.
> - Prerequisites: Node.js and workspace dependencies.
> - Parent: [docs/developers/README.md](../../../docs/developers/README.md).
> - Adjacent topics: [Architecture overview](../../../docs/developers/architecture/README.md); [TypeScript runtime workspace](../README.md).
> - Keywords: `web client`, `React`, `Vite`.
> - Sources: [`builds/typescript/client_web/README.md`](./README.md); [`builds/typescript/client_web/package.json`](./package.json).
> - Tests: [`tools/docs/test/links.test.mjs`](../../../tools/docs/test/links.test.mjs).
<!-- catalog-contract:end web-client-boundary -->

The BrainDrive web client is the production React interface used in browser, Docker, managed, and Tauri desktop deployments. It connects to the BrainDrive gateway for configuration, authentication, chat streaming, projects, files, settings, backups, model providers, and account operations.

Developer routes: [developer documentation index](../../../docs/developers/README.md), [repository map](../../../docs/developers/repository-map.md), and [architecture overview](../../../docs/developers/architecture/README.md#web-client).

Runtime data comes from the gateway. Unit and component tests mock API boundaries. The optional development preview below keeps its sample data in the browser for the current session.

The web client shows an Expert review outcome from the approval result and confirms a save once the tool reports success. Registration links to the BrainDrive Terms and requires the user to check the acceptance box before submitting. Acceptance is held only in the current registration form.

## How It Fits

```text
Browser or Tauri
      |
React web client
      |
API adapters in src/api/
      |
BrainDrive gateway
      |
Engine, auth, memory, secrets, and MCP services
```

Browser requests use the relative `/api` base path. During local development, Vite proxies that path to the gateway and removes the `/api` prefix. The default gateway target is `http://127.0.0.1:8787`; set `VITE_GATEWAY_PROXY_TARGET` to use a different target. In Tauri, the client resolves the native runtime URL and adds the desktop transport token.

## Quick Start

### Full Stack

From the repository root, install the three TypeScript workspaces and start the gateway, MCP services, and web client:

```bash
npm --prefix builds/typescript ci
npm --prefix builds/mcp_release ci
npm --prefix builds/typescript/client_web ci
npm --prefix builds/typescript run dev
```

Open `http://127.0.0.1:5073`. The development runtime starts the gateway on port `8787` and the Vite client on port `5073`.

For the Docker development stack, use the canonical repo-root script paths:

```bash
./installer/docker/scripts/install.sh dev  # first installation
./installer/docker/scripts/start.sh dev    # existing installation
```

### Web Client Only

If the BrainDrive gateway is already running:

```bash
cd builds/typescript/client_web
npm ci
npm run dev
```

To proxy to a gateway on another address:

```bash
VITE_GATEWAY_PROXY_TARGET=http://127.0.0.1:9000 npm run dev
```

### Review Expert-first onboarding in development

**Start with the integrated local client.** Use the full stack above and open `http://127.0.0.1:5073/?onboarding=first-run`. Sign in normally. This route uses the local gateway, current provider, conversations and Memory. Use a disposable development Library for testing. Sending a message can incur provider charges and saving changes this Library.

1. Start on **Create an Expert**. Try “Help me make meals from what is in my fridge.” The first Send opens a fresh page and starts BrainDrive’s existing interview. Follow the questions, select **Draft Expert**, review the instructions and choose **Save Expert** when ready.
2. Open the saved Expert from **Your Experts** and check its conversation, files and settings. Expand **Included Experts** to reach the starter pages. Use the link below the first composer to install an Expert or write instructions yourself.
3. Switch to **Your Agent** for the normal root conversation. **Settings** opens the real provider controls. Without a configured model, the initial Expert request stays in the composer. The **How BrainDrive Cloud works** link opens separately so you can return to the draft. Connect a provider and press Send to use it. The separate Cloud simulation cannot authorize a real send.
4. On a phone, use the menu button to open the sidebar. **Find an Expert** and **Help** open public community pages in new tabs.

For a fixture-backed review, point `VITE_GATEWAY_PROXY_TARGET` at the isolated test gateway and set `VITE_REVIEW_TEST_MODEL=1` when starting the development client. That flag labels a test session only. It does not configure or isolate a model. Verify the selected provider in Settings before sending.

**Optional standalone Cloud simulation.** To review future sign-in, invitation, purchase and failure states without an account or gateway, use the web client alone.

```bash
cd builds/typescript/client_web
npm ci
npm run dev -- --host 127.0.0.1
```

Open `http://127.0.0.1:5073/?onboarding=review`. Choose a scenario, describe an Expert and send. Open **How BrainDrive Cloud works** below the Cloud button to read the public guide without leaving setup. Try **Connect to BrainDrive Cloud** with `alex@example.test` or pick a provider under **Advanced**. Replies are scripted and the two conversations retain separate drafts. The walkthrough sends no email, payment or model request and cannot install or save an Expert. Restart, changing the scenario or reloading clears it.

Remove the query parameter and reload to return to normal startup. Both review entry points are excluded from production builds.

## Scripts

Run these from `builds/typescript/client_web/`:

| Command | Purpose |
|---|---|
| `npm run dev` | Start Vite on `0.0.0.0:5073` with the gateway proxy |
| `npm run lint` | Run TypeScript, React Hooks, and JSX accessibility lint checks |
| `npm run typecheck` | Run TypeScript checks without emitting files |
| `npm test` | Run the Vitest unit and component suite once |
| `npm run test:watch` | Run Vitest in watch mode |
| `npm run build` | Type-check and create the production bundle in `dist/` |
| `npm run preview` | Serve the production bundle locally |
| `npm run test:e2e` | Run Playwright across desktop Chrome and mobile browser projects |
| `npm run test:e2e:mobile` | Run only the mobile Chrome and Safari projects |

The production build resolves React and React DOM from the physical checkout path and verifies that the bundle contains one implementation of each runtime. Docker and the Windows and macOS desktop installers use this same build check. A duplicate runtime error reports the module paths so the build can be corrected before packaging.

Playwright commands use `scripts/run-isolated-e2e.mjs`. The runner creates disposable memory, secrets, local-auth, gateway, Vite, and artifact roots; seeds a synthetic local account; selects credential-free Ollama only to suppress provider onboarding; runs the requested projects; and removes only its temporary root. Install the Playwright browsers first, then use `npm run test:e2e` or `npm run test:e2e:mobile`. No provider credential or running model is required for the layout/auth-shell checks. See [change verification](../../../docs/developers/verification.md#open-06-and-browser-e2e); Playwright is not the provider-independent startup baseline.

## Runtime Integration

The client is wired to the current gateway and desktop runtime:

- `src/api/config-adapter.ts` loads deployment and installation metadata from `/api/config`.
- `src/api/auth-adapter.ts` handles bootstrap status, local signup and login, token refresh, local-owner requests, and managed authentication.
- `src/api/gateway-adapter.ts` owns gateway requests for streaming chat, approvals, conversations, projects, files, skills, settings, providers, backups, exports, credits, and accounts.
- `src/api/useGatewayChat.ts` manages SSE chat events and conversation state.
- `src/hooks/useProjects.ts` loads gateway pages and their files, tracks the selected page, and refreshes it after chat updates.
- `src/api/runtime-api-base.ts` resolves browser and Tauri gateway URLs and desktop authentication headers.
- `src/api/desktop-browser-access.ts` and `src/api/desktop-tailscale-access.ts` bridge desktop-only remote-access controls.

Keep gateway request and response normalization inside `src/api/`. Components should consume adapter or hook interfaces rather than constructing backend URLs directly.

Pages with an Expert show Your Expert, Your Files, and Settings, with Home at the top of the sidebar and the account menu and collapse control at the bottom. Your Files shows Goals, Plan, and Journal before Your work, with last-saved times. Owners can create or edit work files and view earlier saved versions. Page Settings shows the Expert's source, creator, and license, groups its package files, and keeps the install record under Advanced.

New page opens a blank page. The Starter can draft an Expert in chat for owner review. When model setup is required, Send shows a BrainDrive Settings action and clears the unsent prompt. The blank page still offers Expert installation. The install and export flows show the package contents for confirmation and work without a connected model. Share this Expert opens the export review in Your Expert.

**Browse the forum** and **Share on the forum** open the [Experts category](https://community.braindrive.ai/c/experts/37). The address stays selectable if the browser fails to open. After local export, the owner can describe the Expert in [Expert Requests](https://community.braindrive.ai/t/389). Neither link submits files or listing text. Keep attachment instructions off until the forum team confirms that downloads are available. Then direct owners to the moderator’s release for the exact version and ask them to read its install card. See [Expert sharing and attribution](../../../docs/developers/agent-plugins.md#expert-sharing-and-attribution).

## Runtime Modes

`App.tsx` loads runtime configuration before choosing the auth and application flow:

- `mode` is `local` or `managed` and controls the authentication boundary and mode-specific UI.
- `install_mode` is `dev`, `local`, or `prod`.
- `install_location` is `local` or `managed`.

Managed deployments trust gateway-provided authentication and skip the local login flow. Local deployments use the gateway's configured local or local-owner auth behavior. The same built client is also embedded in the Tauri desktop shell.

Production first signup requires the bootstrap token generated in the installer `.env`. The signup form sends this value only through the `x-paa-bootstrap-token` header; it is not included in the credential request body.

## Project Structure

```text
client_web/
├── e2e/                     # Playwright desktop and mobile layout tests
├── public/                  # Logos, favicon, splash page, and local fonts
├── src/
│   ├── api/                 # Gateway, auth, config, SSE, and desktop adapters
│   ├── components/
│   │   ├── auth/            # Bootstrap, signup, login, and recovery screens
│   │   ├── chat/            # Streaming chat, composer, messages, and errors
│   │   ├── document/        # Project file viewer
│   │   ├── layout/          # App shell, sidebar, and responsive navigation
│   │   ├── markdown/        # Markdown rendering
│   │   ├── onboarding/      # Provider and guided onboarding surfaces
│   │   ├── settings/        # Models, account, backup, and access settings
│   │   └── ui/              # Shared Radix/shadcn-style primitives
│   ├── design/tokens.ts     # TypeScript design-token reference
│   ├── hooks/useProjects.ts # Project and file state backed by the gateway
│   ├── App.tsx              # Runtime configuration and top-level auth flow
│   ├── index.css            # CSS tokens, fonts, and global styles
│   └── main.tsx             # React, router, error boundary, and Tauri startup
├── package.json
├── playwright.config.ts
├── tsconfig.json
└── vite.config.ts
```

Tests live beside the code they cover as `*.test.ts` or `*.test.tsx`.

## Tech Stack

- React 19 and React Router 7
- TypeScript 5.9 in strict mode
- Vite 8
- Tailwind CSS 4
- Radix UI primitives with shadcn-style local components
- `react-markdown`, `remark-gfm`, and `rehype-highlight`
- Vitest 4 and Testing Library
- Playwright 1
- Tauri 2 browser APIs for desktop integration

Document reading mode hides Markdown comments, including the Journal insertion marker. The plain-text editor uses the complete saved source, and inline and fenced code examples retain their literal text.

## Design System

`src/index.css` and `src/design/tokens.ts` are the design source of truth. Reuse their tokens instead of introducing one-off colors or spacing.

- The client is dark mode only.
- Amber (`#F5A623`) is the primary action color.
- Text on amber must be dark (`#03050A`), never white or another light color.
- Montserrat is used for headings and calls to action; Questrial is used for body text.

For UI changes, verify the affected desktop and mobile states in addition to running typecheck, tests, and build.

## Verification

From `builds/typescript/`:

```bash
npm run web:lint
npm run web:typecheck
npm run web:test
npm run web:build
```

Use focused Vitest runs while iterating, then run the complete web suite before handoff. Run the relevant Playwright project when a change affects responsive layout or browser behavior.

## Related Documentation

- [Repository overview](../../../README.md)
- [Contributing guide](../../../CONTRIBUTING.md)
- [Docker development and deployment](../../../installer/docker/README.md)
- [Native development journey](../../../docs/developers/setup/native.md)
- [Change verification](../../../docs/developers/verification.md)
- [Safe debugging](../../../docs/developers/debugging.md)
- [Tailscale remote access](../../../docs/tailscale-remote-access.md)

## License

BrainDrive is licensed under the [MIT License](../../../LICENSE).
