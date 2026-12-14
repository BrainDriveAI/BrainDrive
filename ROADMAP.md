# BrainDrive Roadmap

We are currently working to add capabilities to BrainDrive (which we call **Experts**) using the **Agent Plugins open standard**. Each stage brings a new capability to BrainDrive starting with skill-based Experts. Each stage also brings the ability to build and share Experts with other BrainDrive owners, as well as any system that supports the Agent Plugins open standard.

When this near-term roadmap is complete, BrainDrive owners will be able to **use, customize, build, and share full-featured personal AI Experts—combining skills, interactive apps, safe external connections, autonomous agents, and scheduled tasks—inside an AI system they completely own and control** (self-hosted or optionally hosted).

From there, we move into our implementation of **Phase 3: Connect** of our Big-Picture vision—connecting BrainDrive owners safely to other personal AI systems and external agents across the open network.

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

## How This Fits the Bigger Picture

This is the near-term implementation of our **[5-Phase Big-Picture Vision](https://davewaring.com/roadmap/)**: *Own → Benefit → Connect → Earn → Decentralize*. Everything we build at BrainDrive is based on the **[Personal AI Architecture (PAA)](https://github.com/Personal-AI-Architecture/the-architecture)**, an open blueprint for building personal AI systems without lock-in (see the **[PAA Blueprint Roadmap](https://github.com/Personal-AI-Architecture/the-architecture/blob/main/ROADMAP.md)**).

**Phase 1: Own is live today** with the current MIT-licensed version of BrainDrive—including native Mac and Windows installers plus Docker for Linux, local or cloud models, Git-backed memory backup and export, and full ownership and control of Your Memory in open formats with zero dependencies.

We are currently focused on **Phase 2: Benefit**, which involves layering useful capabilities into BrainDrive—skills, interactive apps, external connections, autonomous agents, scheduled tasks, and in-app building—and packaging them in the **Agent Plugins open standard** (behind user-owned adapters) so they live right in Your Memory and remain portable across compatible AI systems.

Phase 3 extends those capabilities into outbound actions initiated by the owner. Phase 4 adds ongoing cross-owner and cross-system relationships, including inbound connections and deliberately shared state.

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

Resume Builder is the first BrainDrive-built proof for the Shared App Contract. The app platform’s rollout starts with BrainDrive-built apps, adds reviewed external submissions, and then broadens to open and federated participation.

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
- **Discuss the roadmap & open standards:** [BrainDrive Community Forum](https://community.braindrive.ai) · [PAA Community](https://github.com/Personal-AI-Architecture/the-architecture/discussions)
- **Try BrainDrive today:** [Try the Developer Beta](README.md#quick-start) · [Join the Waitlist](https://www.braindrive.ai/#waitlist)
- **Contribute code or file issues:** [GitHub Issues](https://github.com/BrainDriveAI/BrainDrive/issues) · [Contributing Guide](CONTRIBUTING.md)

---

*Working to build a future where the power of AI belongs to the people.*
