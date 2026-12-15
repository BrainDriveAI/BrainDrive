# Agent Plugins 1.0 & BrainDrive

**Maturity: Developer Beta (Stage 1 in progress).** BrainDrive is actively moving its Stage 1 skill-based **Experts** onto the **[Agent Plugins 1.0](https://agent-plugins.org/)** open standard. Later capability layers (interactive apps, external connections, native agents, scheduled tasks) are tracked on the [BrainDrive Roadmap](../../ROADMAP.md).

**Parent:** [Developer documentation](README.md)  
**Related:** [Architecture overview](architecture/README.md), [Memory and secrets lifecycle](architecture/memory-and-secrets.md), [Integration inventory](integrations/README.md)

## What is the Agent Plugins standard?

**[Agent Plugins 1.0](https://agent-plugins.org/specification)** is a published, vendor-neutral open format for packaging portable AI capabilities—combining **[Agent Skills](https://agentskills.io/)** (Markdown instructions, workflows, templates) and optional MCP tool declarations into a single standard directory:

```text
my-expert/
├── plugin.json               # Standard Agent Plugins 1.0 manifest
└── skills/
    └── my-workflow/
        └── SKILL.md          # Agent Skills instructions and workflow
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

## Why BrainDrive is building on it

BrainDrive is built on the **[Personal AI Architecture (PAA)](https://github.com/Personal-AI-Architecture/the-architecture)** so every individual can own, control, and build on their AI system without lock-in. Agent Plugins 1.0 fits that architecture directly:

- **Zero lock-in by design:** Your Memory and installed plugins stay in plain, owner-controlled files on your hardware—not trapped inside a proprietary database or vendor platform.
- **Generic core, swappable standards:** BrainDrive keeps its Gateway content-agnostic and its Agent Loop generic, placing external open standards behind user-owned adapters so the system survives technological change.
- **One portable unit across our roadmap:** Every stage on the [BrainDrive Roadmap](../../ROADMAP.md)—starting with skill-based Experts in Stage 1 and layering on interactive apps (MCP Apps), owner-brokered external connections, native agents, and scheduled tasks—builds onto the same open plugin foundation.

## Why you should build on it too

- **Build once, run everywhere (no platform risk):** Package a capability on Agent Plugins 1.0 and it works in BrainDrive *and* in ChatGPT, Codex, VS Code, Cursor, OpenClaw, and any other compatible client—no proprietary plugin API to get rug-pulled by later.
- **Skip the chat-wrapper treadmill:** Instead of forking and maintaining auth, gateway plumbing, model adapters, encrypted secrets, memory backup, and desktop/Docker packaging, build directly on BrainDrive’s MIT-licensed runtime and focus on the capability itself.
- **Own 100% of what you build:** MIT-licensed BrainDrive plus an open plugin standard means you can ship free or paid Experts, workflows, and commercial products with zero platform tax and zero dependency on BrainDrive.ai.

## Where to start

- **Open standards:** [Agent Plugins 1.0 specification](https://agent-plugins.org/specification) · [Compatible clients](https://agent-plugins.org/compatible-clients) · [Agent Skills](https://agentskills.io/)
- **BrainDrive overview & roadmap:** [README.md](../../README.md) · [ROADMAP.md](../../ROADMAP.md) · [Native TypeScript setup](setup/native.md)
- **Architecture & memory boundaries:** [Personal AI Architecture](https://github.com/Personal-AI-Architecture/the-architecture) · [Architecture overview](architecture/README.md) · [Memory and secrets lifecycle](architecture/memory-and-secrets.md)
- **Discuss & share plugins:** [GitHub Discussions](https://github.com/BrainDriveAI/BrainDrive/discussions) · [BrainDrive Community Forum](https://community.braindrive.ai)
