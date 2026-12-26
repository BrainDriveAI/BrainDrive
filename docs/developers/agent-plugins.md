# Agent Plugins 1.0 & BrainDrive

**Maturity: Developer Beta (Stage 1 in progress).** BrainDrive is actively moving its Stage 1 skill-based **Experts** onto the **[Agent Plugins 1.0](https://agent-plugins.org/)** open standard. Later capability layers (interactive apps, external connections, native agents, scheduled tasks) are tracked on the [BrainDrive Roadmap](../../ROADMAP.md).

**Parent:** [Developer documentation](README.md)  
**Related:** [Architecture overview](architecture/README.md), [Memory and secrets lifecycle](architecture/memory-and-secrets.md), [Integration inventory](integrations/README.md)

## What is the Agent Plugins standard?

**[Agent Plugins 1.0](https://agent-plugins.org/specification)** is a published, vendor-neutral open format for packaging portable AI capabilities—combining **[Agent Skills](https://agentskills.io/)** (Markdown instructions, workflows, templates) and optional MCP tool declarations into a single standard directory:

```text
my-expert/
├── plugin.json                   # Required Agent Plugins 1.0 manifest
├── skills/
│   └── my-workflow/
│       ├── SKILL.md              # Agent Skills instructions and workflow
│       ├── scripts/              # Optional helper scripts
│       ├── references/           # Optional reference docs loaded on demand
│       └── assets/               # Optional templates and static resources
├── mcp.json                      # Optional MCP tools, external connections, and MCP Apps
└── <client-extension-namespace>/ # Optional reverse-domain host extensions (without breaking portability)
```

Minimal `plugin.json`:

```json
{
  "$schema": "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
  "name": "my-expert",
  "version": "1.0.0",
  "description": "Portable personal AI workflow packaged on Agent Plugins 1.0."
}
```

Because the format is open and client-neutral, compatible plugins can run across any supporting host—including **ChatGPT, Codex, VS Code, Cursor, GitHub Copilot, OpenClaw, Hermes**, and **BrainDrive** (see the official [compatible-clients list](https://agent-plugins.org/compatible-clients)). Inside BrainDrive, we call user-facing capability plugins **Experts**.

## How BrainDrive reads Expert packages

The [Expert package adapter](../../builds/typescript/memory/expert-package.ts) handles the Agent Plugins 1.0 manifest, skill and template paths, and ZIP import and export. The host uses the resulting metadata and skill list while the original, editable package stays in Your Memory. In this beta, BrainDrive installs skill-based Experts. Configured MCP tools go through the [tool-source integration](integrations/mcp-and-tools.md) and the host's authorization flow.

## Expert sharing and attribution

Re-export preserves the original creator of an installed or bundled Expert. The creator comes from `plugin.json` (`author.name`). The person maintaining and submitting a version can be someone else. For example, a customized bundled Expert can credit BrainDrive while a community member maintains the changes.

Record the submitting maintainer separately in the forum submission for that version. Leave existing attribution, license and notices intact. This review rule adds no required package field. If the creator and maintainer differ, hold the submission until a moderator checks the source, the right to redistribute the changes and all required notices. Record the decision against that version. The moderator checks the file fingerprint for the reviewed release. A replacement file needs a new check.

A forum post alone does not establish review. The app reports the source the owner selected and cannot verify the origin of a local ZIP. See the [web client guidance](../../builds/typescript/client_web/README.md) for current sharing instructions.

## Why BrainDrive is building on it

BrainDrive is built on the **[Personal AI Architecture (PAA)](https://github.com/Personal-AI-Architecture/the-architecture)** so every individual can own, control, and build on their AI system without lock-in. We chose Agent Plugins 1.0 instead of inventing a BrainDrive-only plugin format for four reasons:

- **Personal capabilities belong in Your Memory:** What makes an AI system personal to you isn't just chat history—it's the workflows, instructions, and expertise you accumulate. Keeping plugins as plain, inspectable files in owner-controlled Memory means they stay under your control and compound with the rest of your context.
- **Swappable foundation across our roadmap:** BrainDrive keeps its Gateway content-agnostic, its Agent Loop generic, and external standards behind user-owned adapters—so we can layer each stage of our [roadmap](../../ROADMAP.md) (Skills → interactive Apps → External Connections → Native Agents → Scheduled Tasks) onto one portable unit while staying free to evolve if standards change.
- **A small standard that leaves safety and UX to the host:** Agent Plugins 1.0 deliberately standardizes only the portable package (`plugin.json`, `skills/`, optional `mcp.json`) while leaving permissions, secrets, sandboxing, and user experience to the host. That lets BrainDrive deliver a safe, easy experience for everyday owners without breaking portability.
- **Building the open network by building on open standards:** Instead of inventing another proprietary plugin format, we build on open standards so compatibility works in both directions—owners can leave BrainDrive and take their capabilities with them, capabilities built for BrainDrive work in other compatible systems, and capabilities built for other systems work in BrainDrive too. Every plugin built anywhere makes the entire open network stronger.

## Why you should build on it too

- **Build once, run everywhere (no platform risk):** Package a capability on Agent Plugins 1.0 and it works in BrainDrive *and* in ChatGPT, Codex, VS Code, Cursor, OpenClaw, and any other compatible client—no proprietary plugin API to get rug-pulled by later.
- **Skip the chat-wrapper treadmill:** Instead of forking and maintaining auth, gateway plumbing, model adapters, encrypted secrets, memory backup, and desktop/Docker packaging, build directly on BrainDrive’s MIT-licensed runtime and focus on the capability itself.
- **Own 100% of what you build:** MIT-licensed BrainDrive plus an open plugin standard means you can ship free or paid Experts, workflows, and commercial products with zero platform tax and zero dependency on BrainDrive.ai.

## Where to start

- **Open standards:** [Agent Plugins 1.0 specification](https://agent-plugins.org/specification) · [Compatible clients](https://agent-plugins.org/compatible-clients) · [Agent Skills](https://agentskills.io/)
- **BrainDrive overview & roadmap:** [README.md](../../README.md) · [ROADMAP.md](../../ROADMAP.md) · [Native TypeScript setup](setup/native.md)
- **Architecture & memory boundaries:** [Personal AI Architecture](https://github.com/Personal-AI-Architecture/the-architecture) · [Architecture overview](architecture/README.md) · [Memory and secrets lifecycle](architecture/memory-and-secrets.md)
- **Discuss & share plugins:** [GitHub Discussions](https://github.com/BrainDriveAI/BrainDrive/discussions)
