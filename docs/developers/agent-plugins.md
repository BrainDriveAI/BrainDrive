# Building Experts with Agent Plugins 1.0

**Maturity: Developer Beta (Stage 1 in progress).** BrainDrive is actively moving its Stage 1 skill-based **Experts** onto the **[Agent Plugins 1.0](https://agent-plugins.org/)** open standard as we build and polish in public. Interactive apps (Stage 2), owner-brokered external connections (Stage 3), native agents (Stage 5), scheduled tasks (Stage 6), and in-app building (Stage 7) are tracked on the [public roadmap](../../ROADMAP.md) and are not yet part of the current Stage 1 surface.

**Parent:** [Developer documentation](README.md)  
**Related:** [Architecture overview](architecture/README.md), [Memory and secrets lifecycle](architecture/memory-and-secrets.md), [Integration inventory](integrations/README.md)

## Why build on BrainDrive instead of forking a chat wrapper

If you are building personal AI workflows, domain assistants, or local-first tools, there are two common traps:

1. **Forking a chat UI or runtime** (such as a generic web wrapper or desktop client) leaves you maintaining auth, gateway plumbing, provider adapters, settings screens, backups, and security updates yourself.
2. **Building against a proprietary extension API** traps your work and your users inside a single vendor platform.

BrainDrive implements the **[Personal AI Architecture (PAA)](https://github.com/Personal-AI-Architecture/the-architecture)** so builders do not have to accept either trade-off:

- **Your Memory is the platform:** Conversations, skills, plans, and Expert state stay in plain, owner-controlled files on disk—not locked inside a closed database.
- **Keep core plumbing generic:** The Gateway stays content-agnostic and the Agent Loop stays generic; intelligence and domain specialization live in owner-controlled Memory and portable packages rather than forks of core runtime code.
- **No vendor or platform lock-in:** Both BrainDrive and PAA are MIT-licensed. External open standards and model providers sit behind user-owned adapters so owners and builders can switch tools or models without losing their work.

## What an Expert is (Agent Plugins 1.0 + Agent Skills)

Inside BrainDrive, an **Expert** is a user-facing capability domain (such as Finance, Fitness, Career, Relationships, or a custom workflow you build) packaged on open standards:

- **[Agent Plugins 1.0](https://agent-plugins.org/specification):** Standard plugin folder and `plugin.json` manifest packaging skills, instructions, templates, and future capabilities into a single portable unit.
- **[Agent Skills](https://agentskills.io/):** Markdown skill and instruction files kept right inside owner Memory so models and humans can inspect, customize, export, and share them.
- **Portable across models and clients:** Run Experts with BrainDrive Models, BYOK OpenRouter, or local OpenAI-compatible endpoints (such as Ollama), and carry the same open plugin package across any compatible host.

## Where Experts go next

Every stage on the [BrainDrive Roadmap](../../ROADMAP.md) layers capabilities into the same portable Expert package format rather than asking owners to learn new abstractions:

- **Stage 1 *(In Beta — Developer Preview)*:** Skill-based Experts on Agent Plugins 1.0 — interview, structured spec, action plan, and ongoing memory-backed partnership.
- **Stage 2 *(Next)*:** Interactive visual **Apps** bundled with Experts via MCP and MCP Apps inside an isolated sandbox.
- **Stage 3+ *(Planned)*:** Owner-brokered external connections, native agents, scheduled tasks with spending caps, and building Experts from inside BrainDrive itself.

## Where to start

- **Overview & local setup:** [README.md](../../README.md) and [Native TypeScript setup](setup/native.md)
- **Developer routes & architecture:** [Developer documentation index](README.md) and [Architecture overview](architecture/README.md)
- **Memory & starter templates:** [Memory and secrets lifecycle](architecture/memory-and-secrets.md)
- **External specifications:** [Agent Plugins 1.0 specification](https://agent-plugins.org/specification) · [Personal AI Architecture](https://github.com/Personal-AI-Architecture/the-architecture)
- **Join builders & propose ideas:** [GitHub Discussions](https://github.com/BrainDriveAI/BrainDrive/discussions) · [Community forum](https://community.braindrive.ai)
