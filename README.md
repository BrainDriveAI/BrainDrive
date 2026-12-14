# BrainDrive

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE) [![Status: Developer Beta](https://img.shields.io/badge/Status-Developer%20Beta-orange.svg)](https://github.com/BrainDriveAI/BrainDrive/releases)

BrainDrive is built to help break us free of Big Tech platforms, by making it easy for the average person to own, control, and build on their own AI system.

Built on the [Personal AI Architecture](https://github.com/Personal-AI-Architecture/the-architecture) (PAA), the system is designed to keep everything that makes an AI system personal to you under your complete ownership and control.

BrainDrive is fully extensible using the [Agent Plugins open standard](https://agent-plugins.org/). That makes capabilities you build for BrainDrive automatically compatible with any system that supports the standard, including ChatGPT.

Let’s build a future where the immense wealth created by the AI revolution flows far and wide, instead of being concentrated in the hands of a few Big Tech platforms.

> [!NOTE]
> **Developer Beta — building in public.** We ship frequent releases with manual updates while polishing the experience for everyday owners. Looking for the polished consumer release? [Join the waitlist](https://www.braindrive.ai/#waitlist).

![BrainDrive — checking in on fitness goals](docs/images/braindrive-screenshot.png)

<p align="center">
  <a href="https://braindrive.ai">Website</a> · <a href="#quick-start">Quick Start</a> · <a href="docs/developers/agent-plugins.md">Agent Plugins</a> · <a href="#architecture">Architecture</a> · <a href="https://github.com/BrainDriveAI/BrainDrive/discussions">Discussions</a> · <a href="https://community.braindrive.ai">Community</a> · <a href="ROADMAP.md">Roadmap</a> · <a href="https://personalaiarchitecture.org">PAA</a>
</p>

## What You Get

- **A complete, MIT-licensed personal AI foundation** — Fastify gateway, generic agent loop, MCP tool runtime, encrypted secret vault, React/Vite web UI, Tauri desktop shell, and Docker stack.
- **Zero lock-in by architecture (PAA)** — Built on the [Personal AI Architecture](https://github.com/Personal-AI-Architecture/the-architecture).
- **Build once, run everywhere (Agent Plugins 1.0)** — Package capabilities on [Agent Plugins 1.0](https://agent-plugins.org/).
- **Model freedom out of the box** — Any OpenAI-compatible endpoint including Ollama and BYOK OpenRouter out of the box.
- **Commercial-friendly ownership** — MIT license means you own 100% of what you build.

## What Works Today vs. What's Next

- **Now (Developer Beta):** Stage 1 of our roadmap is ready for testing: local runtime, owner-controlled Memory, and Agent Skills packaged on the [Agent Plugins 1.0](https://agent-plugins.org/) standard. Use, build, and share skill-based plugins today.
- **Next ([ROADMAP.md](ROADMAP.md)):** Stages 2–7 of our roadmap will be built on that foundation, including interactive Apps, connections to external tools, optional managed hosting and mobile, Native Agents, Scheduled Tasks, and building directly in BrainDrive.

## Quick Start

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

Download the native app for macOS (Apple silicon) or Windows (x64) from the [GitHub Releases page](https://github.com/BrainDriveAI/BrainDrive/releases) — no Docker required. Updates are manual during Developer Beta while Your Memory stays preserved on your machine.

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
| **Build or port an Expert (Agent Plugins 1.0)** | [Why build on BrainDrive & Agent Plugins](docs/developers/agent-plugins.md) — portable plugin packaging and PAA zero-lock-in architecture |
| **Navigate source, setup, and tests** | [Developer documentation index](docs/developers/README.md) — setup guides, architecture, verification, and repository map |
| **Understand the architecture (PAA)** | [Personal AI Architecture](https://github.com/Personal-AI-Architecture/the-architecture) — open blueprint, component contracts, and conformance tests |
| **Discuss code and architecture** | [GitHub Discussions](https://github.com/BrainDriveAI/BrainDrive/discussions) — technical proposals, architecture questions, and builder threads |
| **Contribute code or PRs** | [CONTRIBUTING.md](CONTRIBUTING.md) — fork, build, run tests, and submit a PR |

## How to Get Involved

- **Try a Developer Beta build** and report bugs or rough edges in [GitHub Issues](https://github.com/BrainDriveAI/BrainDrive/issues).
- **Build or port a skill-based Agent Plugin** and share it in [GitHub Discussions](https://github.com/BrainDriveAI/BrainDrive/discussions) or [community.braindrive.ai](https://community.braindrive.ai).
- **Challenge the architecture or roadmap** — point your AI at [PAA](https://github.com/Personal-AI-Architecture/the-architecture) and [ROADMAP.md](ROADMAP.md) and tell us what we can make stronger.
- **Follow along** — star or watch the repo for frequent beta releases, or [join the waitlist](https://www.braindrive.ai/#waitlist) for the polished release.

## License

MIT — see [LICENSE](LICENSE).
