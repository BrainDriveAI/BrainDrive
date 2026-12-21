import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { initializeMemoryLayout, scaffoldProjectFiles } from "./init.js";

type TestProjectManifestEntry = {
  id: string;
  name: string;
  icon: string;
  conversation_id: string | null;
  default_skill_ids: string[];
};

async function readProjectsManifest(memoryRoot: string): Promise<TestProjectManifestEntry[]> {
  return JSON.parse(await readFile(path.join(memoryRoot, "documents", "projects.json"), "utf8")) as TestProjectManifestEntry[];
}

async function readLatestRootAgentMigrationReport(memoryRoot: string): Promise<string> {
  const migrationsRoot = path.join(memoryRoot, "system", "migrations", "your-agent-identity-cleanup");
  const entries = await readdir(migrationsRoot, { withFileTypes: true });
  const run = entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()
    .at(-1);
  if (!run) {
    throw new Error("Expected Your Agent identity cleanup migration report");
  }
  return readFile(path.join(migrationsRoot, run, "report.md"), "utf8");
}

describe("memory init project scaffolding", () => {
  it("seeds current Expert and Journal guidance and preserves an owner-edited root Agent", async () => {
    const tempRoot = await mkdtemp(path.join(os.tmpdir(), "braindrive-root-agent-journal-"));
    const rootDir = path.resolve(".");
    const memoryRoot = path.join(tempRoot, "memory");
    const rootAgent = path.join(memoryRoot, "AGENT.md");

    try {
      await initializeMemoryLayout(rootDir, memoryRoot, { seedStarterSkills: false });
      const bundled = await readFile(rootAgent, "utf8");
      expect(bundled).toContain("The package's main `SKILL.md` defines the Expert's domain and workflow.");
      expect(bundled).not.toMatch(/run-(interview|planning|journal)\.md|-user\.md/u);
      expect(bundled).toContain("the first acknowledgment covers later unsolicited details added to that same entry");

      const previousGoalsName = bundled
        .replace(/^- `goals\.md`:[^\n]+/mu, "- `spec.md`: the owner's goals and current reality. Shown as **Your Goals**.")
        .replace(/^Read `me\/pages\.md` with `memory_read` to identify[^\n]+/mu,
          "Read `me/pages.md` with `memory_read` to identify the pages relevant to the owner's question. For advice across saved plans, use `memory_read` on the current Goals (`spec.md`) and Plan (`plan.md`) from those pages, even if an earlier reply already named an activity. Goals can hold a limit that the action in Plan does not repeat. Open a page's instructions or skills when the request needs that page's workflow. Keep the other reads focused on specific facts that could change the answer.");
      const previous = previousGoalsName.replace(
        /^Read `me\/pages\.md` with `memory_read` to identify[^\n]+\n\nCompare the duration[^\n]+\n\n/mu,
        "You see the owner's whole system. Read other project `AGENT.md` files for awareness. Read another project's full spec only when the current conversation makes that connection relevant. Make connections naturally, and never ask for information already present in the files.\n\n",
      );
      expect(previous).not.toBe(bundled);
      for (const stock of [previousGoalsName, previous]) {
        await writeFile(rootAgent, stock);
        const refreshed = await initializeMemoryLayout(rootDir, memoryRoot, { seedStarterSkills: false });
        expect(refreshed.updated).toContain("AGENT.md");
        await expect(readFile(rootAgent, "utf8")).resolves.toBe(bundled);
      }

      const customized = `${bundled}\nI prefer shorter answers.\n`;
      await writeFile(rootAgent, customized);
      const preserved = await initializeMemoryLayout(rootDir, memoryRoot, { seedStarterSkills: false });
      expect(preserved.updated).not.toContain("AGENT.md");
      await expect(readFile(rootAgent, "utf8")).resolves.toBe(customized);
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("starts with only Your Agent and keeps archived page templates usable as explicit source material", async () => {
    const tempRoot = await mkdtemp(path.join(os.tmpdir(), "memory-init-index-test-"));
    const rootDir = path.resolve(".");
    const memoryRoot = path.join(tempRoot, "memory");

    try {
      await initializeMemoryLayout(rootDir, memoryRoot, {
        seedStarterSkills: false,
      });

      const baseAgent = await readFile(path.join(memoryRoot, "AGENT.md"), "utf8");
      expect(baseAgent).toContain("briefly name its source page in the same response");
      expect(baseAgent).toContain("Do not use or reveal sensitive cross-page details without the owner's permission");

      await expect(readFile(path.join(memoryRoot, "me", "profile.md"), "utf8"))
        .resolves.toContain("# Your Profile");
      await expect(readFile(path.join(memoryRoot, "me", "todo.md"), "utf8"))
        .rejects.toMatchObject({ code: "ENOENT" });
      const projectsManifest = await readProjectsManifest(memoryRoot);
      expect(projectsManifest[0]).toMatchObject({
        id: "your-agent",
        name: "Your Agent",
      });
      expect(projectsManifest.map((project) => project.id)).toEqual(["your-agent"]);
      expect((await readdir(path.join(memoryRoot, "documents"))).sort()).toEqual(["projects.json", "your-agent"]);
      await expect(readFile(path.join(memoryRoot, "documents", "your-agent", "AGENT.md"), "utf8"))
        .resolves.toContain("# Your Agent - Agent Context");
      const yourAgent = await readFile(path.join(memoryRoot, "documents", "your-agent", "AGENT.md"), "utf8");
      expect(yourAgent).toContain("## Why BrainDrive Works This Way");
      expect(yourAgent).toContain("These rules help you see what BrainDrive knows");
      await expect(readFile(path.join(memoryRoot, "documents", "your-agent", "spec.md"), "utf8"))
        .rejects.toThrow();
      await expect(readFile(path.join(memoryRoot, "documents", "your-agent", "run-interview.md"), "utf8"))
        .rejects.toThrow();
      await expect(readFile(path.join(memoryRoot, "documents", "your-agent", "plan.md"), "utf8"))
        .rejects.toThrow();
      await expect(readFile(path.join(memoryRoot, "documents", "your-agent", "run-planning.md"), "utf8"))
        .rejects.toThrow();
      await expect(readFile(path.join(memoryRoot, "documents", "braindrive-plus-one", "AGENT.md"), "utf8"))
        .rejects.toThrow();
      for (const id of ["career", "finance", "fitness", "new-project", "relationships"]) {
        await scaffoldProjectFiles(rootDir, memoryRoot, id, id, { templateId: id });
      }
      await expect(readFile(path.join(memoryRoot, "documents", "finance", "index.md"), "utf8"))
        .rejects.toThrow();
      await expect(readFile(path.join(memoryRoot, "documents", "career", "index.md"), "utf8"))
        .rejects.toThrow();
      await expect(readFile(path.join(memoryRoot, "documents", "relationships", "index.md"), "utf8"))
        .rejects.toThrow();
      await expect(readFile(path.join(memoryRoot, "documents", "fitness", "index.md"), "utf8"))
        .rejects.toThrow();
      await expect(readFile(path.join(memoryRoot, "documents", "career", "run-interview.md"), "utf8"))
        .resolves.toContain("# Career Interview");
      for (const page of ["career", "finance", "fitness", "new-project", "relationships"]) {
        const interview = await readFile(
          path.join(memoryRoot, "documents", page, "run-interview.md"),
          "utf8"
        );
        expect(interview).toContain("without routine pre-write confirmation");
        expect(interview).toContain("announcing the update in the same turn");
        expect(interview).toContain("ask before treating them as profile memory");
        expect(interview).not.toContain("ask them to approve before you add those");
        expect(interview).not.toContain("only on the owner's clear approval");
        if (page === "career") {
          expect(interview).toContain("do not ask the owner to approve the corrected playback before writing");
          expect(interview).toContain("write both **Your Goals** and **Your Plan** in that same turn");
          expect(interview).toContain("or end with only a revised summary");
        }
      }
      const careerPlanning = await readFile(path.join(memoryRoot, "documents", "career", "run-planning.md"), "utf8");
      expect(careerPlanning).toContain("# Career Planning");
      expect(careerPlanning).toContain("translate it into the **Your Journal** conversation");
      expect(careerPlanning).toContain("they can return when they have an update");
      expect(careerPlanning).toContain("including wins or blockers");
      expect(careerPlanning).toContain("summarize relevant journal signals");
      expect(careerPlanning).toContain("**Your Goals** or **Your Plan**");
      expect(careerPlanning).toContain("Do not invent a recurring manual checklist, tracking task, or schedule");
      await expect(readFile(path.join(memoryRoot, "documents", "relationships", "run-interview.md"), "utf8"))
        .resolves.toContain("# Relationships Interview");
      await expect(readFile(path.join(memoryRoot, "documents", "relationships", "run-planning.md"), "utf8"))
        .resolves.toContain("# Relationships Planning");
      await expect(readFile(path.join(memoryRoot, "documents", "relationships", "run-journal.md"), "utf8"))
        .resolves.toContain("# Relationships Journal");
      await expect(readFile(path.join(memoryRoot, "documents", "relationships", "journal.md"), "utf8"))
        .resolves.toContain("# Your Relationships Journal");
      await expect(readFile(path.join(memoryRoot, "documents", "relationships", "journal", "AGENT.md"), "utf8"))
        .rejects.toThrow();
      await expect(readFile(path.join(memoryRoot, "documents", "relationships", "journal", "journal.md"), "utf8"))
        .rejects.toThrow();
      await expect(readFile(path.join(memoryRoot, "documents", "fitness", "run-interview.md"), "utf8"))
        .resolves.toContain("# Fitness Interview");
      await expect(readFile(path.join(memoryRoot, "documents", "fitness", "run-planning.md"), "utf8"))
        .resolves.toContain("# Fitness Planning");
      await expect(readFile(path.join(memoryRoot, "documents", "fitness", "run-journal.md"), "utf8"))
        .resolves.toContain("# Fitness Journal");
      await expect(readFile(path.join(memoryRoot, "documents", "fitness", "journal.md"), "utf8"))
        .resolves.toContain("# Your Fitness Journal");
      await expect(readFile(path.join(memoryRoot, "documents", "fitness", "journal", "AGENT.md"), "utf8"))
        .rejects.toThrow();
      await expect(readFile(path.join(memoryRoot, "documents", "fitness", "journal", "journal.md"), "utf8"))
        .rejects.toThrow();
      await expect(readFile(path.join(memoryRoot, "documents", "finance", "run-journal.md"), "utf8"))
        .resolves.toContain("# Finance Journal");
      await expect(readFile(path.join(memoryRoot, "documents", "finance", "journal.md"), "utf8"))
        .resolves.toContain("# Your Finance Journal");
      await expect(readFile(path.join(memoryRoot, "documents", "finance", "journal", "AGENT.md"), "utf8"))
        .rejects.toThrow();
      await expect(readFile(path.join(memoryRoot, "documents", "finance", "journal", "journal.md"), "utf8"))
        .rejects.toThrow();
      await expect(readFile(path.join(memoryRoot, "documents", "career", "run-journal.md"), "utf8"))
        .resolves.toContain("# Career Journal");
      await expect(readFile(path.join(memoryRoot, "documents", "career", "journal.md"), "utf8"))
        .resolves.toContain("# Your Career Journal");
      await expect(readFile(path.join(memoryRoot, "documents", "career", "journal", "AGENT.md"), "utf8"))
        .rejects.toThrow();
      await expect(readFile(path.join(memoryRoot, "documents", "career", "journal", "journal.md"), "utf8"))
        .rejects.toThrow();
      await expect(readFile(path.join(memoryRoot, "documents", "new-project", "run-journal.md"), "utf8"))
        .resolves.toContain("# New Project Journal");
      await expect(readFile(path.join(memoryRoot, "documents", "new-project", "journal.md"), "utf8"))
        .resolves.toContain("# Your New Project Journal");
      await expect(readFile(path.join(memoryRoot, "documents", "new-project", "journal", "AGENT.md"), "utf8"))
        .rejects.toThrow();
      await expect(readFile(path.join(memoryRoot, "documents", "new-project", "journal", "journal.md"), "utf8"))
        .rejects.toThrow();
      await expect(readFile(path.join(memoryRoot, "documents", "finance", "AGENT-user.md"), "utf8"))
        .rejects.toThrow();
      await expect(readFile(path.join(memoryRoot, "documents", "finance", "run-interview-user.md"), "utf8"))
        .rejects.toThrow();
      await expect(readFile(path.join(memoryRoot, "documents", "finance", "run-planning-user.md"), "utf8"))
        .rejects.toThrow();
      await expect(readFile(path.join(memoryRoot, "documents", "finance", "budget", "AGENT.md"), "utf8"))
        .rejects.toThrow();
      await expect(readFile(path.join(memoryRoot, "documents", "finance", "budget", "budget.md"), "utf8"))
        .rejects.toThrow();
      await expect(readFile(path.join(memoryRoot, "documents", "finance", "budget", "budget-rules.md"), "utf8"))
        .rejects.toThrow();
      await expect(readFile(path.join(memoryRoot, "documents", "finance", "budget", "create.md"), "utf8"))
        .rejects.toThrow();
      await expect(readFile(path.join(memoryRoot, "documents", "finance", "budget", "compare.md"), "utf8"))
        .rejects.toThrow();
      await expect(readFile(path.join(memoryRoot, "documents", "fitness", "health-docs", "index.md"), "utf8"))
        .rejects.toThrow();
      await expect(readFile(path.join(memoryRoot, "documents", "finance", "budget", "statements", "README.md"), "utf8"))
        .rejects.toThrow();
      await expect(readFile(path.join(memoryRoot, "documents", "your-agent", "index.md"), "utf8"))
        .rejects.toThrow();
      await expect(readFile(path.join(memoryRoot, "documents", "your-agent", "AGENT-user.md"), "utf8"))
        .rejects.toThrow();
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("preserves Expert page identities and the draft save position when repairing the Your Agent entry", async () => {
    const memoryRoot = await mkdtemp(path.join(os.tmpdir(), "memory-init-expert-pages-"));
    try {
      const documents = path.join(memoryRoot, "documents");
      await mkdir(documents);
      const draft = { id: "c84999eb-b602-4d5b-ab86-997c7053fc63", name: "New page", icon: "folder", expert_instance_id: null };
      const installed = {
        id: "7acecdd6-24a0-491f-8058-4a82eb853cae", name: "Fitness", icon: "folder",
        expert_instance_id: "9851cdfc-f1ba-430c-8d9b-6567592d93e6", conversation_id: "draft-conversation",
        expert_draft_save: { conversation_id: "draft-conversation", owner_turns: 2 },
      };
      await writeFile(path.join(documents, "projects.json"), JSON.stringify([draft, installed]));
      await initializeMemoryLayout(path.resolve("."), memoryRoot, { seedStarterSkills: false });
      expect(await readProjectsManifest(memoryRoot)).toMatchObject([{ id: "your-agent" }, draft, installed]);
    } finally {
      await rm(memoryRoot, { recursive: true, force: true });
    }
  });

  it("uses D288-compatible fallback journal templates when starter pack files are unavailable", async () => {
    const tempRoot = await mkdtemp(path.join(os.tmpdir(), "memory-init-journal-fallback-test-"));
    const rootDir = path.join(tempRoot, "repo");
    const memoryRoot = path.join(tempRoot, "memory");

    try {
      await scaffoldProjectFiles(rootDir, memoryRoot, "finance", "Finance");

      await expect(readFile(path.join(memoryRoot, "documents", "finance", "run-journal.md"), "utf8"))
        .resolves.toContain("Insert new entries directly below the journal insertion anchor, newest first");
      await expect(readFile(path.join(memoryRoot, "documents", "finance", "run-journal.md"), "utf8"))
        .resolves.not.toContain("Append new entries");
      await expect(readFile(path.join(memoryRoot, "documents", "finance", "journal.md"), "utf8"))
        .resolves.toContain("# Your Finance Journal");
      await expect(readFile(path.join(memoryRoot, "documents", "finance", "journal.md"), "utf8"))
        .resolves.toContain("<!-- New entries go directly below this line, newest first, using the standard journal entry format from run-journal.md. Keep this line in place. -->");
      await expect(readFile(path.join(memoryRoot, "documents", "finance", "journal.md"), "utf8"))
        .resolves.not.toContain("No entries yet.");
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("seeds only owner-facing starter skills by default", async () => {
    const tempRoot = await mkdtemp(path.join(os.tmpdir(), "memory-init-skills-test-"));
    const rootDir = path.resolve(".");
    const memoryRoot = path.join(tempRoot, "memory");

    try {
      await initializeMemoryLayout(rootDir, memoryRoot);

      await expect(readFile(path.join(memoryRoot, "skills", "interview", "SKILL.md"), "utf8"))
        .resolves.toContain("active BrainDrive page");
      await expect(readFile(path.join(memoryRoot, "skills", "feature-spec", "SKILL.md"), "utf8"))
        .resolves.toContain("active page's `spec.md`");
      await expect(readFile(path.join(memoryRoot, "skills", "plan", "SKILL.md"), "utf8"))
        .resolves.toContain("active page's `plan.md`");
      await expect(readFile(path.join(memoryRoot, "skills", "landscape", "SKILL.md"), "utf8"))
        .rejects.toThrow();
      await expect(readFile(path.join(memoryRoot, "skills", "test-plan", "SKILL.md"), "utf8"))
        .rejects.toThrow();
      await expect(readFile(path.join(memoryRoot, "skills", "milestone-check", "SKILL.md"), "utf8"))
        .rejects.toThrow();
      await expect(readFile(path.join(memoryRoot, "skills", "smoke-test", "SKILL.md"), "utf8"))
        .rejects.toThrow();
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("migrates a legacy-only root agent manifest while preserving state and files", async () => {
    const tempRoot = await mkdtemp(path.join(os.tmpdir(), "memory-init-root-agent-legacy-test-"));
    const rootDir = path.join(tempRoot, "repo");
    const memoryRoot = path.join(tempRoot, "memory");

    try {
      await mkdir(path.join(memoryRoot, "documents", "braindrive-plus-one"), { recursive: true });
      await writeFile(
        path.join(memoryRoot, "documents", "projects.json"),
        `${JSON.stringify([
          {
            id: "braindrive-plus-one",
            name: "Your Agent",
            icon: "sparkles",
            conversation_id: "conversation-legacy",
            default_skill_ids: ["interview"],
          },
        ], null, 2)}\n`,
        "utf8"
      );
      await writeFile(path.join(memoryRoot, "documents", "braindrive-plus-one", "AGENT.md"), "# Legacy Agent\n", "utf8");

      await initializeMemoryLayout(rootDir, memoryRoot, {
        seedStarterSkills: false,
      });

      const projectsManifest = await readProjectsManifest(memoryRoot);
      expect(projectsManifest).toHaveLength(1);
      expect(projectsManifest[0]).toMatchObject({
        id: "your-agent",
        name: "Your Agent",
        icon: "sparkles",
        conversation_id: "conversation-legacy",
        default_skill_ids: ["interview"],
      });
      await expect(readFile(path.join(memoryRoot, "documents", "your-agent", "AGENT.md"), "utf8"))
        .resolves.toBe("# Legacy Agent\n");
      await expect(readFile(path.join(memoryRoot, "documents", "braindrive-plus-one", "AGENT.md"), "utf8"))
        .rejects.toThrow();
      await expect(readLatestRootAgentMigrationReport(memoryRoot))
        .resolves.toContain("archived legacy root-agent folder after creating canonical folder");
      await expect(readLatestRootAgentMigrationReport(memoryRoot))
        .resolves.toContain("documents/braindrive-plus-one");
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("removes an unused legacy root agent project entry when the canonical root agent exists", async () => {
    const tempRoot = await mkdtemp(path.join(os.tmpdir(), "memory-init-your-agent-cleanup-test-"));
    const rootDir = path.join(tempRoot, "repo");
    const memoryRoot = path.join(tempRoot, "memory");

    try {
      await mkdir(path.join(memoryRoot, "documents", "your-agent"), { recursive: true });
      await writeFile(
        path.join(memoryRoot, "documents", "projects.json"),
        `${JSON.stringify([
          {
            id: "braindrive-plus-one",
            name: "Your Agent",
            icon: "sparkles",
            conversation_id: null,
            default_skill_ids: [],
          },
          {
            id: "your-agent",
            name: "Your Agent",
            icon: "sparkles",
            conversation_id: null,
            default_skill_ids: [],
          },
        ], null, 2)}\n`,
        "utf8"
      );
      await writeFile(path.join(memoryRoot, "documents", "your-agent", "AGENT.md"), "# Preserved\n", "utf8");

      await initializeMemoryLayout(rootDir, memoryRoot, {
        seedStarterSkills: false,
      });

      const projectsManifest = await readProjectsManifest(memoryRoot);
      expect(projectsManifest.map((project) => project.id)).toEqual(["your-agent"]);
      await expect(readFile(path.join(memoryRoot, "documents", "your-agent", "AGENT.md"), "utf8"))
        .resolves.toBe("# Preserved\n");
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("preserves root agent conversation state when duplicate root agent entries exist", async () => {
    const tempRoot = await mkdtemp(path.join(os.tmpdir(), "memory-init-your-agent-preserve-test-"));
    const rootDir = path.join(tempRoot, "repo");
    const memoryRoot = path.join(tempRoot, "memory");

    try {
      await mkdir(path.join(memoryRoot, "documents"), { recursive: true });
      await writeFile(
        path.join(memoryRoot, "documents", "projects.json"),
        `${JSON.stringify([
          {
            id: "braindrive-plus-one",
            name: "Your Agent",
            icon: "sparkles",
            conversation_id: null,
            default_skill_ids: [],
          },
          {
            id: "your-agent",
            name: "Your Agent",
            icon: "sparkles",
            conversation_id: "conversation-1",
            default_skill_ids: [],
          },
        ], null, 2)}\n`,
        "utf8"
      );

      await initializeMemoryLayout(rootDir, memoryRoot, {
        seedStarterSkills: false,
      });

      const projectsManifest = await readProjectsManifest(memoryRoot);
      expect(projectsManifest.map((project) => project.id)).toEqual(["your-agent"]);
      expect(projectsManifest[0]?.conversation_id).toBe("conversation-1");
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("preserves conflicting duplicate root agent entries for manual review", async () => {
    const tempRoot = await mkdtemp(path.join(os.tmpdir(), "memory-init-your-agent-conflict-test-"));
    const rootDir = path.join(tempRoot, "repo");
    const memoryRoot = path.join(tempRoot, "memory");

    try {
      await mkdir(path.join(memoryRoot, "documents"), { recursive: true });
      await writeFile(
        path.join(memoryRoot, "documents", "projects.json"),
        `${JSON.stringify([
          {
            id: "braindrive-plus-one",
            name: "Your Agent",
            icon: "sparkles",
            conversation_id: "conversation-legacy",
            default_skill_ids: ["interview"],
          },
          {
            id: "your-agent",
            name: "Your Agent",
            icon: "sparkles",
            conversation_id: "conversation-canonical",
            default_skill_ids: ["plan"],
          },
        ], null, 2)}\n`,
        "utf8"
      );

      const summary = await initializeMemoryLayout(rootDir, memoryRoot, {
        seedStarterSkills: false,
      });

      const projectsManifest = await readProjectsManifest(memoryRoot);
      expect(projectsManifest.map((project) => project.id)).toEqual(["your-agent", "braindrive-plus-one"]);
      expect(projectsManifest[0]?.conversation_id).toBe("conversation-canonical");
      expect(projectsManifest[1]?.conversation_id).toBe("conversation-legacy");
      expect(summary.warnings.some((warning) => warning.includes("Conflicting root agent conversation ids"))).toBe(true);
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("archives divergent root agent folders for manual review", async () => {
    const tempRoot = await mkdtemp(path.join(os.tmpdir(), "memory-init-your-agent-folder-conflict-test-"));
    const rootDir = path.join(tempRoot, "repo");
    const memoryRoot = path.join(tempRoot, "memory");

    try {
      await mkdir(path.join(memoryRoot, "documents", "braindrive-plus-one"), { recursive: true });
      await mkdir(path.join(memoryRoot, "documents", "your-agent"), { recursive: true });
      await writeFile(
        path.join(memoryRoot, "documents", "projects.json"),
        `${JSON.stringify([
          {
            id: "braindrive-plus-one",
            name: "Your Agent",
            icon: "sparkles",
            conversation_id: null,
            default_skill_ids: [],
          },
        ], null, 2)}\n`,
        "utf8"
      );
      await writeFile(path.join(memoryRoot, "documents", "braindrive-plus-one", "AGENT.md"), "# Legacy Agent\n", "utf8");
      await writeFile(path.join(memoryRoot, "documents", "your-agent", "AGENT.md"), "# Canonical Agent\n", "utf8");

      const summary = await initializeMemoryLayout(rootDir, memoryRoot, {
        seedStarterSkills: false,
      });

      const projectsManifest = await readProjectsManifest(memoryRoot);
      expect(projectsManifest.map((project) => project.id)).toEqual(["your-agent"]);
      await expect(readFile(path.join(memoryRoot, "documents", "braindrive-plus-one", "AGENT.md"), "utf8"))
        .rejects.toThrow();
      await expect(readFile(path.join(memoryRoot, "documents", "your-agent", "AGENT.md"), "utf8"))
        .resolves.toBe("# Canonical Agent\n");
      expect(summary.warnings.some((warning) => warning.includes("Archived legacy root agent folder"))).toBe(true);
      await expect(readLatestRootAgentMigrationReport(memoryRoot))
        .resolves.toContain("archived divergent legacy root-agent folder for manual review");
      await expect(readLatestRootAgentMigrationReport(memoryRoot))
        .resolves.toContain("AGENT.md");
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("archives identical legacy root agent folders from active documents", async () => {
    const tempRoot = await mkdtemp(path.join(os.tmpdir(), "memory-init-your-agent-identical-folder-test-"));
    const rootDir = path.join(tempRoot, "repo");
    const memoryRoot = path.join(tempRoot, "memory");

    try {
      await mkdir(path.join(memoryRoot, "documents", "braindrive-plus-one"), { recursive: true });
      await mkdir(path.join(memoryRoot, "documents", "your-agent"), { recursive: true });
      await writeFile(
        path.join(memoryRoot, "documents", "projects.json"),
        `${JSON.stringify([
          {
            id: "your-agent",
            name: "Your Agent",
            icon: "sparkles",
            conversation_id: null,
            default_skill_ids: [],
          },
        ], null, 2)}\n`,
        "utf8"
      );
      await writeFile(path.join(memoryRoot, "documents", "braindrive-plus-one", "AGENT.md"), "# Same Agent\n", "utf8");
      await writeFile(path.join(memoryRoot, "documents", "your-agent", "AGENT.md"), "# Same Agent\n", "utf8");

      const summary = await initializeMemoryLayout(rootDir, memoryRoot, {
        seedStarterSkills: false,
      });

      await expect(readFile(path.join(memoryRoot, "documents", "braindrive-plus-one", "AGENT.md"), "utf8"))
        .rejects.toThrow();
      await expect(readFile(path.join(memoryRoot, "documents", "your-agent", "AGENT.md"), "utf8"))
        .resolves.toBe("# Same Agent\n");
      expect(summary.warnings.some((warning) => warning.includes("archived duplicate legacy root-agent folder"))).toBe(true);
      await expect(readLatestRootAgentMigrationReport(memoryRoot))
        .resolves.toContain("archived duplicate legacy root-agent folder");
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("reports root agent folder archive actions during dry run without moving files", async () => {
    const tempRoot = await mkdtemp(path.join(os.tmpdir(), "memory-init-your-agent-dry-run-folder-test-"));
    const rootDir = path.join(tempRoot, "repo");
    const memoryRoot = path.join(tempRoot, "memory");

    try {
      await mkdir(path.join(memoryRoot, "documents", "braindrive-plus-one"), { recursive: true });
      await mkdir(path.join(memoryRoot, "documents", "your-agent"), { recursive: true });
      await writeFile(
        path.join(memoryRoot, "documents", "projects.json"),
        `${JSON.stringify([
          {
            id: "your-agent",
            name: "Your Agent",
            icon: "sparkles",
            conversation_id: null,
            default_skill_ids: [],
          },
        ], null, 2)}\n`,
        "utf8"
      );
      await writeFile(path.join(memoryRoot, "documents", "braindrive-plus-one", "AGENT.md"), "# Legacy Agent\n", "utf8");
      await writeFile(path.join(memoryRoot, "documents", "your-agent", "AGENT.md"), "# Canonical Agent\n", "utf8");

      const summary = await initializeMemoryLayout(rootDir, memoryRoot, {
        dryRun: true,
        seedStarterSkills: false,
      });

      await expect(readFile(path.join(memoryRoot, "documents", "braindrive-plus-one", "AGENT.md"), "utf8"))
        .resolves.toBe("# Legacy Agent\n");
      await expect(readFile(path.join(memoryRoot, "documents", "your-agent", "AGENT.md"), "utf8"))
        .resolves.toBe("# Canonical Agent\n");
      await expect(readFile(path.join(memoryRoot, "system", "migrations", "your-agent-identity-cleanup", "report.md"), "utf8"))
        .rejects.toThrow();
      expect(summary.warnings.some((warning) => warning.includes("Would archive legacy root agent folder"))).toBe(true);
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("scaffolds architecture-aligned files for newly created custom projects", async () => {
    const tempRoot = await mkdtemp(path.join(os.tmpdir(), "memory-scaffold-project-test-"));
    const rootDir = path.join(tempRoot, "repo");
    const memoryRoot = path.join(tempRoot, "memory");

    try {
      await scaffoldProjectFiles(rootDir, memoryRoot, "home-renovation", "Home Renovation");

      await expect(readFile(path.join(memoryRoot, "documents", "home-renovation", "index.md"), "utf8"))
        .rejects.toThrow();
      await expect(readFile(path.join(memoryRoot, "documents", "home-renovation", "AGENT.md"), "utf8"))
        .resolves.toContain("# Home Renovation");
      await expect(readFile(path.join(memoryRoot, "documents", "home-renovation", "spec.md"), "utf8"))
        .resolves.toContain("# Home Renovation Spec");
      await expect(readFile(path.join(memoryRoot, "documents", "home-renovation", "run-interview.md"), "utf8"))
        .resolves.toContain("# Home Renovation Interview");
      await expect(readFile(path.join(memoryRoot, "documents", "home-renovation", "plan.md"), "utf8"))
        .resolves.toContain("# Home Renovation Plan");
      await expect(readFile(path.join(memoryRoot, "documents", "home-renovation", "run-planning.md"), "utf8"))
        .resolves.toContain("# Home Renovation Planning");
      await expect(readFile(path.join(memoryRoot, "documents", "home-renovation", "AGENT-user.md"), "utf8"))
        .rejects.toThrow();
      await expect(readFile(path.join(memoryRoot, "documents", "home-renovation", "run-interview-user.md"), "utf8"))
        .rejects.toThrow();
      await expect(readFile(path.join(memoryRoot, "documents", "home-renovation", "run-planning-user.md"), "utf8"))
        .rejects.toThrow();
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
  });
});
