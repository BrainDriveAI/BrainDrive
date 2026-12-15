# BrainDrive Roadmap

BrainDrive is being built in five phases toward a future where the power of AI belongs to the people: **Own → Benefit → Connect → Earn → Decentralize.** **Phase 1: Own** is live in Developer Beta today; we are now focused on **Phase 2: Benefit**—layering capabilities (which we call **Experts**) onto BrainDrive using the **[Agent Plugins 1.0](https://agent-plugins.org/)** open standard.

When this near-term roadmap (Stages 1–7) is complete, BrainDrive owners will be able to **use, customize, build, and share full-featured personal AI Experts—combining skills, interactive apps, safe external connections, autonomous agents, and scheduled tasks—inside an AI system they completely own and control** (self-hosted or optionally hosted). From there, we move into **Phase 3: Connect** across the open network.

### Near-Term Roadmap Snapshot

| Stage | Capability Layer | What It Unlocks for Owners | Status |
|---|---|---|---|
| **1** | **Experts** | Portable skill-based Experts on Agent Plugins 1.0 — use, customize, build, import, and share | **In Beta (Developer Preview)** |
| **2** | **Apps** | Focused interactive screens your AI works through with you | **Next** |
| **3** | **External Connections** | Safe, owner-approved access to the web, API keys, and outside accounts | **Planned** |
| **4** | **Fully Hosted Option** | Optional managed hosting + mobile access (always exportable) | **Planned (Waitlist-Gated)** |
| **5** | **Native Agents** | Specialized autonomous agents packaged inside Experts | **Planned** |
| **6** | **Scheduled Tasks** | Background work on timers or events with owner approvals & spending caps | **Planned** |
| **7** | **BrainDrive Code** | Build and extend Experts, apps, connections, agents, and tasks inside BrainDrive | **Planned** |

---

## The Big-Picture Vision (5 Phases)

Everything we build at BrainDrive follows our **[5-Phase Big-Picture Vision](https://davewaring.com/roadmap/)** and implements the **[Personal AI Architecture (PAA)](https://github.com/Personal-AI-Architecture/the-architecture)** ([PAA Blueprint Roadmap](https://github.com/Personal-AI-Architecture/the-architecture/blob/main/ROADMAP.md)):

| Phase | Goal | Status |
|---|---|---|
| **1. Own** | Make it easy for anyone to own, run, and control their own personal AI system—zero lock-in, local or cloud models, Git-backed backups, and Your Memory in plain files | **Live (Developer Beta)** |
| **2. Benefit** | Layer high-value capabilities (Experts, interactive apps, external connections, native agents, scheduled tasks, in-app building) on open standards behind user-owned adapters | **In Progress (Stages 1–7 above)** |
| **3. Connect** | Connect your BrainDrive safely to other people, personal AI systems, and external agents across the open network | **Planned** |
| **4. Earn** | Create an open free market where owners and builders capture the value they create—free and paid Experts, apps, and services with no Big Tech middleman | **Vision** |
| **5. Decentralize** | Build a self-sustaining, user-owned AI ecosystem that does not depend on BrainDrive.ai or any single company | **Vision** |

---

## Six Principles Behind Every Stage

Every stage follows six non-negotiable rules:

1. **Everything is an Expert.** Owners shouldn't have to learn what a skill, plugin, connector, or agent is. You talk to an Expert—one portable package that grows in capability layer by layer.
2. **Owners build too.** We build the first working examples, then make it easy for owners and builders to create, customize, install, and share their own.
3. **Yours to keep.** BrainDrive is free to self-host and MIT-licensed. Your Memory stays in open formats with zero dependencies, and every Expert you build or buy comes with you if you ever leave.
4. **Works both ways.** Capabilities run in BrainDrive and in any other AI system that supports the same open standards.
5. **Built on open standards.** We adopt open standards (MCP, Agent Plugins, Agent Skills, MCP Apps) over proprietary formats so work compounds for the entire open network.
6. **Behind user-owned adapters.** External open standards and providers sit behind user-owned adapters, so we can upgrade or swap any open standard without rewriting the system or locking anyone in.

---

## Stage-by-Stage Detail

### 1. Experts *(In Beta — Developer Preview)*

**What ships:**
- **Starter Experts:** Moving built-in starter Experts (Finance, Fitness, Career, Relationships, and more) onto the Agent Plugins 1.0 standard as we build and calibrate them in public.
- **Create & share your own:** Build, customize, export, and import portable Experts stored right in Your Memory, and share them with others on the community forum.
- **Built on open standards:** Packaged using the **[Agent Plugins 1.0](https://agent-plugins.org/)** and **[Agent Skills](https://agentskills.io/)** open standards—portable across BrainDrive and any compatible AI system.

**Why first:** Establishes the portable Expert package format and Memory rules that every later stage layers onto.

### 2. Apps *(Next)*

**What it unlocks:** Interactive visual screens your AI works through alongside you—turning Your Memory into live, usable tools instead of chat-only walls of text.
- **2a (BrainDrive-built):** Our first interactive apps built directly on the open stack (e.g., structured trackers and planners tied to Your Memory).
- **2b (Owner-built & shared):** Making it easy for owners and builders to create and share their own portable apps inside Experts.
- **Open standards foundation:** MCP, MCP Apps, and an isolated Docker sandbox.

Rollout starts with BrainDrive-built apps (such as Resume Builder), expands to reviewed community apps, and then opens to full owner-built and federated distribution.

### 3. External Connections

**What it unlocks:** Giving your Experts safe, permissioned access to the outside world—starting with web search, then API keys, then external account logins (such as email or calendar).
- **Owner-controlled broker:** One explicit permission broker holds credentials and makes external calls only with your approval, so you hold the keys and can revoke access anytime.
- **Open standards foundation:** OAuth best practices and MCP authorization inside the sandbox boundary.

### 4. Fully Hosted Option *(Waitlist-Gated)*

**What it unlocks:** Convenience without lock-in—optional BrainDrive-managed hosting plus seamless mobile access for people who don't want to manage local installs, launching only when waitlist demand warrants it.
- **Always portable:** Self-hosting stays free forever, and any hosted owner can export their entire BrainDrive and Your Memory and leave at any time.

### 5. Native Agents

**What it unlocks:** Specialized autonomous agents packaged directly inside Experts that do multi-step work on your behalf (such as generating assets, researching, or building projects) using the models you choose.
- **Open standards foundation:** Agent Plugins, MCP, and sandboxed execution building on Stages 2–4.

### 6. Scheduled Tasks

**What it unlocks:** Experts that work for you while you're away—running on recurring schedules or external triggers.
- **Owner guardrails first:** Explicit approval boundaries and hard spending caps so automated work always stays on your terms.

### 7. BrainDrive Code

**What it unlocks:** The ability to build, modify, and extend Experts, apps, connections, agents, and scheduled tasks right from inside BrainDrive itself—putting full software creation in every owner's hands.
- **Why last:** Builds on top of the open formats and guardrails proven across Stages 1–6.

---

## Help Shape This Roadmap

BrainDrive is MIT-licensed and built in public. Whether you want to contribute to BrainDrive or take our code and build your own user-owned AI project, we want your feedback:

- **Point your AI at PAA and this roadmap** and tell us where we're wrong, what's missing, or what order you'd change.
- **Discuss the roadmap & open standards:** [GitHub Discussions](https://github.com/BrainDriveAI/BrainDrive/discussions) · [BrainDrive Community Forum](https://community.braindrive.ai) · [PAA Community](https://github.com/Personal-AI-Architecture/the-architecture/discussions)
- **Try BrainDrive today:** [Try the Developer Beta](README.md#quick-start) · [Join the Waitlist](https://www.braindrive.ai/#waitlist)
- **Contribute code or file issues:** [GitHub Issues](https://github.com/BrainDriveAI/BrainDrive/issues) · [Contributing Guide](CONTRIBUTING.md)

---

*Working to build a future where the power of AI belongs to the people.*
