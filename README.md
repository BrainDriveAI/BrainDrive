# BrainDrive

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE) [![Status: Developer Beta](https://img.shields.io/badge/Status-Developer%20Beta-orange.svg)](https://github.com/BrainDriveAI/BrainDrive/releases)

BrainDrive is an MIT-licensed personal AI system built to help break us free of Big Tech platforms, by making it easy for the average person to own, control, and build on their own AI system.

Built on the [Personal AI Architecture](https://github.com/Personal-AI-Architecture/the-architecture) (PAA), the system is designed to keep everything that makes an AI system personal to you under your complete ownership and control.

BrainDrive is fully extensible using the [Agent Plugins open standard](https://agent-plugins.org/). That makes capabilities you build for BrainDrive automatically compatible with any system that supports the standard, including ChatGPT.

Let’s build a future where the immense wealth created by the AI revolution flows far and wide, instead of being concentrated in the hands of a few Big Tech platforms.

> [!NOTE]
> **Developer Beta — building in public.** We ship frequent updates while polishing
> the experience for everyday owners. Updates are manual during beta (check the
> [releases page](https://github.com/BrainDriveAI/BrainDrive/releases) for the
> latest build). Non-technical or looking for the polished consumer release? Join
> the waitlist at [braindrive.ai/#waitlist](https://www.braindrive.ai/#waitlist).
>
> Daily integration happens on [`dev`](https://github.com/BrainDriveAI/BrainDrive/tree/dev)
> and active Experts work is on [`feature/experts`](https://github.com/BrainDriveAI/BrainDrive/tree/feature/experts).
> Report bugs in [Issues](https://github.com/BrainDriveAI/BrainDrive/issues),
> discuss code and architecture in [GitHub Discussions](https://github.com/BrainDriveAI/BrainDrive/discussions),
> or join owners and builders at [community.braindrive.ai](https://community.braindrive.ai).

![BrainDrive — checking in on fitness goals](docs/images/braindrive-screenshot.png)

<p align="center">
  <a href="https://braindrive.ai">Website</a> · <a href="#quick-start">Quick Start</a> · <a href="docs/developers/agent-plugins.md">Agent Plugins</a> · <a href="#architecture">Architecture</a> · <a href="https://github.com/BrainDriveAI/BrainDrive/discussions">Discussions</a> · <a href="https://community.braindrive.ai">Community</a> · <a href="ROADMAP.md">Roadmap</a> · <a href="https://personalaiarchitecture.org">PAA</a>
</p>

## Why BrainDrive?

- **Your Memory is the platform:** Conversations, skills, plans, and Expert state stay in plain, owner-controlled files on your hardware (with Git-backed snapshots and full archive export/import). Swap models, interfaces, or hosts without losing your data.
- **Build portable Experts on Agent Plugins 1.0 + Agent Skills:** Package domain capabilities once (`plugin.json` + `skills/`) instead of forking a chat UI or locking into a proprietary plugin API. Run them in BrainDrive or any compatible host — see [Why build on BrainDrive & Agent Plugins](docs/developers/agent-plugins.md).
- **Zero lock-in by architecture (PAA):** Implements the MIT-licensed [Personal AI Architecture](https://github.com/Personal-AI-Architecture/the-architecture) — content-agnostic Gateway, generic Agent Loop, owner-authorized tools via MCP, and swappable model adapters behind user-owned boundaries.
- **Run any model, your way:** Local models via Ollama (and other local OpenAI-compatible endpoints such as LM Studio or llama.cpp), BYOK OpenRouter, or BrainDrive Models — completely independent of each other.

## What Works Today vs. What's Next

- **Now (Stage 1 — Developer Beta):** TypeScript runtime (Fastify Gateway + generic Agent Loop + MCP tool services + React/Vite web client + Tauri desktop shell), file-backed owner Memory with Git backup and machine migration archives, starter Experts moving onto Agent Plugins 1.0, local and cloud model profiles, and Browser / Tailscale remote access.
- **Next ([ROADMAP.md](ROADMAP.md)):** Stage 2 interactive Apps (MCP Apps), Stage 3 owner-brokered External Connections, Stage 4 optional managed hosting + mobile, and Stages 5–7 Native Agents, Scheduled Tasks, and BrainDrive Code.

## Quick Start

| Path | Platforms | How it runs | Best for |
|---|---|---|---|
| **Run from source (Dev)** | macOS, Windows, Linux, WSL | Native TypeScript (`npm run dev`) or Docker hot-reload stack | Contributors and Expert/plugin builders |
| **Docker local (Prebuilt)** | macOS, Windows, Linux, WSL | Published container images (`compose` + Caddy) | Browser-based local use and self-hosting |
| **BrainDrive Desktop** | macOS (Apple silicon), Windows (x64) | Native Tauri app with bundled runtime (no Docker) | Quickest desktop install; includes Browser & Tailscale access |

### Run from Source (Hot Reload)

- **Native TypeScript + Vite:** Follow [Native TypeScript setup](docs/developers/setup/native.md) (`cd builds/typescript && npm run dev`).
- **Docker hot-reload stack:** Follow [Docker development guide](docs/developers/setup/docker-development.md) (`./installer/docker/scripts/install.sh dev`).

### Docker Local (Prebuilt Images)

Prerequisite: [Docker Desktop](https://www.docker.com/products/docker-desktop/) on macOS or Windows, or Docker Engine + Compose on Linux. Replace `<release-tag>` with a published date tag from the [Releases page](https://github.com/BrainDriveAI/BrainDrive/releases); do not use `main`.

macOS/Linux:

```bash
curl -fsSL https://raw.githubusercontent.com/BrainDriveAI/BrainDrive/<release-tag>/installer/bootstrap/install.sh | bash
```

Windows PowerShell:

```powershell
irm https://raw.githubusercontent.com/BrainDriveAI/BrainDrive/<release-tag>/installer/bootstrap/install.ps1 | iex
```

Open [http://127.0.0.1:8080](http://127.0.0.1:8080), create your local owner account, and start talking to your BrainDrive.

Quick update:

```bash
# macOS/Linux
curl -fsSL https://raw.githubusercontent.com/BrainDriveAI/BrainDrive/<release-tag>/installer/bootstrap/update.sh | bash
```

```powershell
# Windows PowerShell
irm https://raw.githubusercontent.com/BrainDriveAI/BrainDrive/<release-tag>/installer/bootstrap/update.ps1 | iex
```

### BrainDrive Desktop

Download the current installer from the [GitHub Releases page](https://github.com/BrainDriveAI/BrainDrive/releases). Updates are manual during Developer Beta while Your Memory stays preserved on your machine.

## Architecture

```mermaid
flowchart LR
    C[Clients external] -->|Gateway API| G[Gateway component]
    G -->|Auth middleware check| A[Auth component]
    A -->|POST engine chat and SSE stream internal contract D137| E[Agent Loop component]
    E -->|Model API| M[Models external]

    G -->|Conversation store tool D152| CST[Conversation Store Tool internal]
    CST -->|Read and write conversations| YM[Your Memory platform]

    E -->|Model-driven tool calls| TR[Tool Runtime MCP CLI Native]
    TR -->|Memory tools read write edit delete search list history| YM
    TR -->|External tools| EX[External services and external memory]

    A -.->|Authorizes tool actions by actor policy| TR
```

BrainDrive Desktop packages the web client and local runtime into a native app. The Docker deployment runs as two containers: an app server (Gateway + tools) and an edge proxy (web client + Caddy). In both local installation paths, Your Memory stays on your hardware.

Text alternative: clients call the Gateway; the Gateway applies authentication and invokes the agent loop for chat; the agent loop calls model providers and approved tools; conversation and tool operations reach user-owned memory, while external tools may reach external services. See the [developer architecture relationship overview](docs/developers/architecture/README.md#relationship-overview) for boundaries, variants, and source links.

## For Developers

This README is the public product overview. Before planning, specifying, or implementing a change, read [`AGENTS.md`](AGENTS.md) for repository working rules and use the [developer documentation index](docs/developers/README.md) to find the relevant system context. AI tools and other automation can use [`docs/developers/catalog.json`](docs/developers/catalog.json) as the machine-readable route to governing documentation, source, tests, and verification. Select the routes relevant to the change instead of loading the entire documentation tree.

| I want to... | Start here |
|--------------|------------|
| **Build or port an Expert (Agent Plugins 1.0)** | [Why build on BrainDrive & Agent Plugins](docs/developers/agent-plugins.md) — portable plugin packaging, PAA zero-lock-in architecture, and why build here instead of forking a chat wrapper |
| **Navigate BrainDrive source and tests** | [Developer documentation index](docs/developers/README.md) — persona, journey, component, repository, terminology, and architecture routes |
| **Plan or specify a change** | [`AGENTS.md`](AGENTS.md), then the [developer documentation index](docs/developers/README.md) — establish constraints and existing system context before defining new behavior |
| **Understand the architecture** | [Personal AI Architecture](https://github.com/Personal-AI-Architecture/the-architecture) — foundation spec, component contracts, conformance tests, zero lock-in by design |
| **Build with AI assistance** | [PAA AGENT.md](https://github.com/Personal-AI-Architecture/the-architecture/blob/main/AGENT.md) — entry point for AI coding agents working with the PAA specifications, contracts, conformance checks, and language templates |
| **Discuss code and architecture** | [GitHub Discussions](https://github.com/BrainDriveAI/BrainDrive/discussions) — technical proposals, architecture questions, and builder threads |
| **Hack on BrainDrive** | [CONTRIBUTING.md](CONTRIBUTING.md) — fork, build, run tests, submit a PR |
| **Run the hot-reload stack** | [Docker development guide](docs/developers/setup/docker-development.md) — build from source with backend watching and Vite hot module replacement |

## Project Structure

```
braindrive/
├── builds/typescript/          # Core: gateway, engine, auth, memory, web client
├── builds/typescript/src-tauri/# Desktop shell and native installer configuration
├── builds/mcp_release/         # MCP tool services
├── installer/docker/           # Docker compose, Dockerfiles, Caddy config
├── installer/docker/scripts/   # Canonical lifecycle and release scripts
└── docs/                       # Documentation
```

The packages use `"private": true` intentionally: they are MIT-licensed application components distributed with BrainDrive, not packages published to npm.

## Operations & Reference

- **Docker lifecycle & production self-hosting:** [`installer/docker/README.md`](installer/docker/README.md) and [`installer/docker/scripts/README.md`](installer/docker/scripts/README.md)
- **Memory backup, Git snapshots & machine migration:** [Memory and secrets lifecycle](docs/developers/architecture/memory-and-secrets.md)
- **Home Wi-Fi & Tailscale remote access:** [Tailscale Remote Access guide](docs/tailscale-remote-access.md)
- **OpenRouter Docker test walkthrough:** [`docs/onboarding/getting-started-testing-openrouter-docker.md`](docs/onboarding/getting-started-testing-openrouter-docker.md)

## Built With

- [Personal AI Architecture](https://github.com/Personal-AI-Architecture/the-architecture) — the open foundation spec
- [Agent Plugins 1.0](https://agent-plugins.org/) and [Agent Skills](https://agentskills.io/) — portable capability packaging
- TypeScript, Fastify, React, Tailwind CSS
- Tauri for the Windows and macOS desktop apps
- Docker and Caddy for deployment
- [MCP](https://modelcontextprotocol.io/) for tool integration

## Contributing

- Start with the [contributing guide](CONTRIBUTING.md) for code and pull requests. Bring technical proposals to [GitHub Discussions](https://github.com/BrainDriveAI/BrainDrive/discussions).
- Report bugs in [GitHub Issues](https://github.com/BrainDriveAI/BrainDrive/issues) with steps to reproduce and sanitized evidence.
- Find owner guides, setup help, and Experts at [community.braindrive.ai](https://community.braindrive.ai).

## License

MIT — see [LICENSE](LICENSE).
