import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { GatewayProjectService } from "./projects.js";

describe("GatewayProjectService projects", () => {
  it("renames saved Expert pages without allowing names to collide", async () => {
    const memoryRoot = await mkdtemp(path.join(os.tmpdir(), "gateway-project-rename-"));
    try {
      const projects = new GatewayProjectService(memoryRoot);
      const first = await projects.createBlankExpertPage();
      const second = await projects.createBlankExpertPage();
      const expertId = "225b82eb-21af-4d52-8dcd-582b342b59a3";
      await projects.completeExpertPage(first.id, expertId, "Field Notes");
      await projects.completeExpertPage(second.id, "a59fa6b8-fa56-49cc-a7ef-6e70daad95df", "Workshop Notes");
      await projects.attachConversation(first.id, "conversation-fixture");

      await expect(projects.renameProject(first.id, " workshop NOTES ")).rejects.toMatchObject({
        code: "project_name_conflict",
      });
      await expect(projects.renameProject(first.id, "Your Agent")).rejects.toMatchObject({
        code: "project_name_conflict",
      });
      await expect(projects.getProject(first.id)).resolves.toMatchObject({ name: "Field Notes" });
      await projects.renameProject(first.id, "  Field notes  ");
      await expect(projects.getProject(first.id)).resolves.toMatchObject({
        id: first.id, name: "Field notes", expert_instance_id: expertId, conversation_id: "conversation-fixture",
      });

      const results = await Promise.allSettled([
        projects.renameProject(first.id, "Observation Log"),
        projects.renameProject(second.id, "Observation log"),
      ]);
      expect(results).toMatchObject([
        { status: "fulfilled" },
        { status: "rejected", reason: { code: "project_name_conflict" } },
      ]);
    } finally {
      await rm(memoryRoot, { recursive: true, force: true });
    }
  });

  it("detaches a project from its stored conversation", async () => {
    const tempRoot = await mkdtemp(path.join(os.tmpdir(), "gateway-project-detach-conversation-"));
    const memoryRoot = path.join(tempRoot, "memory");
    const pageId = "4549a3d0-8d72-4234-9220-fe7c2b841160";

    try {
      await mkdir(path.join(memoryRoot, "documents"), { recursive: true });
      await writeFile(
        path.join(memoryRoot, "documents", "projects.json"),
        JSON.stringify([{ id: pageId, name: "Fitness", icon: "activity", conversation_id: "conv-fitness", expert_instance_id: null }]),
        "utf8"
      );
      const projects = new GatewayProjectService(memoryRoot, { rootDir: tempRoot });

      await expect(projects.detachConversation("missing")).resolves.toBe(false);
      await expect(projects.detachConversation(pageId)).resolves.toBe(true);

      const manifest = JSON.parse(await readFile(path.join(memoryRoot, "documents", "projects.json"), "utf8")) as Array<{ id: string; conversation_id: string | null }>;
      expect(manifest.find((project) => project.id === pageId)?.conversation_id).toBeNull();
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("exposes only Your Agent and Expert pages and preserves retired page files", async () => {
    const tempRoot = await mkdtemp(path.join(os.tmpdir(), "gateway-project-root-agent-repair-"));
    const memoryRoot = path.join(tempRoot, "memory");
    const rootDir = path.resolve(".");

    try {
      const oldPlan = path.join(memoryRoot, "documents", "finance", "plan.md");
      await mkdir(path.dirname(oldPlan), { recursive: true });
      await writeFile(oldPlan, "# Saved plan\n", "utf8");
      await writeFile(
        path.join(memoryRoot, "documents", "projects.json"),
        JSON.stringify([
          { id: "finance", name: "Finance", icon: "dollar-sign" },
          { id: "custom-project", name: "Custom Project", icon: "folder" },
        ]),
        "utf8"
      );
      const projects = new GatewayProjectService(memoryRoot, { rootDir });

      const listed = await projects.listProjects();

      expect(listed.projects[0]).toMatchObject({
        id: "your-agent",
        name: "Your Agent",
        icon: "sparkles",
      });
      expect(listed.projects.map((project) => project.id)).toEqual(["your-agent"]);
      await expect(projects.listProjectFiles("finance")).resolves.toBeNull();
      await expect(projects.deleteProject("custom-project")).resolves.toBe(false);
      const page = await projects.createBlankExpertPage();
      expect((await projects.listProjects()).projects.map((item) => item.id)).toEqual(["your-agent", page.id]);
      await expect(projects.completeExpertPage(page.id, "225b82eb-21af-4d52-8dcd-582b342b59a3", "Finance"))
        .resolves.toMatchObject({ name: "Finance" });
      await expect(readFile(oldPlan, "utf8")).resolves.toBe("# Saved plan\n");
      await expect(readFile(path.join(memoryRoot, "documents", "your-agent", "AGENT.md"), "utf8"))
        .resolves.toContain("# Your Agent - Agent Context");
      const manifest = JSON.parse(await readFile(path.join(memoryRoot, "documents", "projects.json"), "utf8")) as Array<{ id: string }>;
      expect(manifest.map((project) => project.id)).toEqual([
        "your-agent",
        "finance",
        "custom-project",
        page.id,
      ]);
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("migrates a legacy protected root agent manifest entry", async () => {
    const tempRoot = await mkdtemp(path.join(os.tmpdir(), "gateway-project-root-agent-legacy-repair-"));
    const memoryRoot = path.join(tempRoot, "memory");
    const rootDir = path.resolve(".");

    try {
      await mkdir(path.join(memoryRoot, "documents", "braindrive-plus-one"), { recursive: true });
      await writeFile(
        path.join(memoryRoot, "documents", "projects.json"),
        JSON.stringify([
          {
            id: "braindrive-plus-one",
            name: "Your Agent",
            icon: "sparkles",
            conversation_id: "conversation-legacy",
            default_skill_ids: ["interview"],
          },
        ]),
        "utf8"
      );
      await writeFile(path.join(memoryRoot, "documents", "braindrive-plus-one", "AGENT.md"), "# Legacy Agent\n", "utf8");
      const projects = new GatewayProjectService(memoryRoot, { rootDir });

      const listed = await projects.listProjects();

      expect(listed.projects).toHaveLength(1);
      expect(listed.projects[0]).toMatchObject({
        id: "your-agent",
        name: "Your Agent",
        conversation_id: "conversation-legacy",
        default_skill_ids: ["interview"],
      });
      await expect(projects.readProjectFile("braindrive-plus-one", "documents/braindrive-plus-one/AGENT.md"))
        .resolves.toBe("# Legacy Agent\n");
      await expect(projects.readProjectFile("your-agent", "documents/your-agent/AGENT.md"))
        .resolves.toBe("# Legacy Agent\n");
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("protects canonical and legacy root agent ids from mutation", async () => {
    const tempRoot = await mkdtemp(path.join(os.tmpdir(), "gateway-project-root-agent-protected-"));
    const memoryRoot = path.join(tempRoot, "memory");
    const rootDir = path.resolve(".");

    try {
      const projects = new GatewayProjectService(memoryRoot, { rootDir });
      await projects.listProjects();

      await expect(projects.renameProject("your-agent", "Renamed")).rejects.toMatchObject({
        code: "project_protected",
      });
      await expect(projects.renameProject("braindrive-plus-one", "Renamed")).rejects.toMatchObject({
        code: "project_protected",
      });
      await expect(projects.deleteProject("your-agent")).rejects.toMatchObject({
        code: "project_protected",
      });
      await expect(projects.deleteProject("braindrive-plus-one")).rejects.toMatchObject({
        code: "project_protected",
      });
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

});
