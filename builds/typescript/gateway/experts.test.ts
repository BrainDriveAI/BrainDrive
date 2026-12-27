import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

import Fastify from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createLocalPaaAuthService } from "../auth/policy.js";
import { buildBootstrapPrompt } from "../config.js";
import { estimateContextOverhead, estimateMessagesTokens } from "../context-budget.js";
import type { AuthContext, GatewayMessage, PaaAuthContext } from "../contracts.js";
import { ToolExecutor } from "../engine/tool-executor.js";
import { commitMemoryChange, ensureGitReady, historyForPath } from "../git.js";
import { configureAuditFileSink, disableAuditFileSink } from "../logger.js";
import { EXPERT_WELCOME_EXTENSION, newExpertFiles, readExpertArchive, writeExpertArchive } from "../memory/expert-package.js";
import { DEFAULT_EXPERTS, EXPERT_PAGE_GUIDANCE_PATH, EXPERT_SETUP_PATH, EXPERT_SKILL_GUIDANCE_PATH, EXPERT_SOURCE_GUIDANCE_PATH, provisionDefaultExperts, readExpertSetup, requireExpertSetup } from "../memory/expert-setup.js";
import { MarkdownConversationStore } from "../memory/conversation-store-markdown.js";
import { initializeMemoryLayout } from "../memory/init.js";
import { exportMigrationArchive, importMigrationArchive } from "../memory/migration.js";
import { PAGE_JOURNAL_ANCHOR } from "../memory/page-journal.js";
import { readYourPages, refreshYourPages } from "../memory/your-pages.js";
import { createExpertContextTool, createExpertSkillSaveTool, createExpertSkillTool } from "../memory-tools/expert-skill.js";
import { createExpertBuilderContextTool } from "../memory-tools/expert-builder-context.js";
import { GatewayConversationService } from "./conversations.js";
import { expertBuilderTools, expertDraftTool, expertFileRestoreTool, expertInstructionChangeTool, registerExpertRoutes } from "./expert-routes.js";
import { GatewayExpertService, loadBundledExperts, prepareRestoredExperts } from "./experts.js";
import { GatewayProjectService, projectFileRevision } from "./projects.js";

const bundles = {
  starter: "# BrainDrive Starter\n",
  skillGuidance: "# Expert skills\n",
  sourceGuidance: "# Expert source trust\n",
  pageGuidance: "# Expert page work\n",
  packages: new Map(DEFAULT_EXPERTS.map((name) => [name, {
    files: newExpertFiles(name, "Run a setup fixture", "Use fixture inputs."),
    pageFiles: [
      ["goals.md", "# Your Goals\n"],
      ["plan.md", "# Your Plan\n"],
      ["journal.md", "# Your Journal\n"],
    ] as const,
  }])),
};

describe("Phase 1 Expert package workflow", () => {
  let memoryRoot: string;
  let projects: GatewayProjectService;
  let experts: GatewayExpertService;

  beforeEach(async () => {
    memoryRoot = await mkdtemp(path.join(os.tmpdir(), "braindrive-experts-"));
    await ensureGitReady(memoryRoot);
    projects = new GatewayProjectService(memoryRoot);
    experts = new GatewayExpertService(memoryRoot, projects);
  });

  afterEach(async () => {
    await rm(memoryRoot, { recursive: true, force: true });
  });

  it("creates goals.md and preserves an edited legacy Goals file and its history", async () => {
    const { id } = await projects.createBlankExpertPage();
    await experts.create(id, "Collection", "Organize a collection", "Help with the collection.");
    const folder = path.join(memoryRoot, "documents", id);
    const canonical = path.join(folder, "goals.md");
    const legacy = path.join(folder, "spec.md");
    expect(await readFile(canonical, "utf8")).toBe("# Your Goals\n");
    await expect(readFile(legacy, "utf8")).rejects.toMatchObject({ code: "ENOENT" });

    await rename(canonical, legacy);
    await writeFile(legacy, "# Your Goals\n\nOriginal owner goal.\n");
    await commitMemoryChange(memoryRoot, "Keep the original legacy goal");
    await projects.writeProjectFile(id, `documents/${id}/goals.md`, "# Your Goals\n\nUpdated owner goal.\n");
    const reopened = new GatewayProjectService(memoryRoot);
    expect(await reopened.readProjectFile(id, `documents/${id}/spec.md`)).toContain("Updated owner goal.");
    await expect(readFile(canonical, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
    const history = await historyForPath(memoryRoot, legacy);
    expect(history.some(({ message }) => message === "Keep the original legacy goal")).toBe(true);
  });

  it("recreates a missing Goals file under the canonical name when an older instruction writes spec.md", async () => {
    const { id } = await projects.createBlankExpertPage();
    await experts.create(id, "Notebook", "Organize notes", "Use the owner's observations.");
    const folder = `documents/${id}`;
    await rm(path.join(memoryRoot, folder, "goals.md"));
    const { fileOpsTools } = await import("../memory-tools/file-ops/server.js");
    const write = fileOpsTools().find((tool) => tool.name === "memory_write")!;
    const auth = { permissions: { memory_access: true } } as AuthContext;
    const content = "# Your Goals\n\nReview my notes every Friday.\n";
    await write.execute({ memoryRoot, auth, correlationId: "missing-goals" }, { path: `${folder}/spec.md`, content });
    await expect(readFile(path.join(memoryRoot, folder, "goals.md"), "utf8")).resolves.toBe(content);
    await expect(readFile(path.join(memoryRoot, folder, "spec.md"))).rejects.toHaveProperty("code", "ENOENT");
  });

  it("reports an ambiguous Goals file in Expert context and refuses to update either Goals file", async () => {
    const { id } = await projects.createBlankExpertPage();
    await experts.create(id, "Two drafts", "Compare goal drafts", "Ask which draft the owner wants to use.");
    const paths = [`documents/${id}/goals.md`, `documents/${id}/spec.md`, `documents/${id}/plan.md`, `documents/${id}/journal.md`];
    await writeFile(path.join(memoryRoot, paths[0]!), "Updated draft\n");
    await writeFile(path.join(memoryRoot, paths[1]!), "Legacy draft\n");
    const before = await Promise.all(paths.map((file) => readFile(path.join(memoryRoot, file), "utf8")));
    const auth = { permissions: { memory_access: true } } as AuthContext;
    const context = { memoryRoot, auth, correlationId: "goals-conflict" };
    const reader = createExpertContextTool(id, await experts.chatContext(id), () => experts.sharedGuidance());
    await expect(reader.execute(context, { include: ["goals"] })).resolves.toMatchObject({
      files: [{ kind: "goals", status: "conflict", paths: paths.slice(0, 2) }],
    });
    const { pageWorkTools, updatePageWork } = await import("../memory-tools/file-ops/page-work.js");
    const firstPlan = pageWorkTools().find((tool) => tool.name === "memory_save_first_plan")!;
    await expect(firstPlan.execute(context, {
      page_id: id, goals_edits: [{ find: "Updated draft", replace: "Reviewed goal" }],
      plan_edits: [{ find: "# Your Plan", replace: "# Your Plan\n\nReviewed plan" }],
      starting_point: "Two drafts exist.", first_action: "Review the appropriate draft.",
    })).rejects.toThrow(/Both goals.md and spec.md/);
    for (const [index, file] of paths.slice(0, 2).entries()) {
      await expect(updatePageWork(context, path.join(memoryRoot, file), {
        path: file, find: before[index]!, replace: "Rewrite", change: "Rewrite", reason: "Fixture",
      })).rejects.toThrow(/Both goals.md and spec.md/);
    }
    expect(await Promise.all(paths.map((file) => readFile(path.join(memoryRoot, file), "utf8")))).toEqual(before);
  });

  it("explains a missing or invalid declaration in Settings for an installed Expert", async () => {
    const blank = await projects.createBlankExpertPage();
    const page = await experts.create(blank.id, "Inventory", "Review work", "Help the owner count cabinets.");
    const file = path.join(memoryRoot, "plugins", page.expert_instance_id!, "package/plugin.json");
    const original = await readFile(file, "utf8");
    const manifest = JSON.parse(original);
    await writeFile(file, JSON.stringify({ ...manifest, extensions: {} }));
    await expect(experts.editorSettings(page.id)).rejects.toThrow("This Expert's declaration is missing from plugin.json.");
    await expect(experts.reviewExport(page.id)).rejects.toThrow();
    await refreshYourPages(memoryRoot);
    expect(await readYourPages(memoryRoot)).toContain("Inventory: Review work.");
    await writeFile(file, JSON.stringify({ ...manifest, extensions: { "ai.braindrive": { type: "expert", format_version: 2 } } }));
    await expect(experts.editorSettings(page.id)).rejects.toThrow("This Expert's declaration in plugin.json is invalid.");
    await writeFile(file, original);
    const app = Fastify();
    app.addHook("onRequest", async (request) => {
      request.authContext = { permissions: { administration: true, memory_access: true } } as AuthContext;
    });
    try {
      await registerExpertRoutes(app, { experts, projects, conversations: new GatewayConversationService(new MarkdownConversationStore(memoryRoot)) });
      const response = await app.inject({ method: "GET", url: `/pages/${page.id}/settings` });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({ manifest });
      expect(response.json()).not.toHaveProperty("metadata");

      const blank = await projects.createBlankExpertPage();
      const archive = await writeExpertArchive((await experts.settings(page.id)).files);
      const review = await app.inject({
        method: "POST", url: `/pages/${blank.id}/install-review`,
        payload: { archive: archive.toString("base64"), source: "elsewhere" },
      });
      expect(review.statusCode).toBe(200);
      expect(review.json()).toMatchObject({ manifest, install_blocked: false });
      expect(review.json()).not.toHaveProperty("metadata");
    } finally {
      await app.close();
    }
  });

  it("rejects a stale Work file revision and keeps edits outside failed history writes", async () => {
    const page = await projects.createBlankExpertPage();
    await experts.create(page.id, "Inventory", "Review work", "Help the owner count cabinets.");
    const file = `documents/${page.id}/added/work.md`;
    const absoluteFile = path.join(memoryRoot, file);
    await projects.createExpertWorkFile(page.id, "work.md", "Original\n");
    const revision = projectFileRevision("Original\n");
    const concurrent = await Promise.allSettled([
      projects.writeProjectFile(page.id, file, "First edit\n", revision),
      projects.writeProjectFile(page.id, file, "Stale edit\n", revision),
    ]);
    expect(concurrent).toMatchObject([
      { status: "fulfilled", value: true },
      { status: "rejected", reason: { statusCode: 409, code: "file_conflict" } },
    ]);
    const versions = await historyForPath(memoryRoot, absoluteFile);
    await expect(projects.deleteExpertWorkFile(page.id, file, revision))
      .rejects.toMatchObject({ statusCode: 409, code: "file_conflict" });
    expect(await readFile(absoluteFile, "utf8")).toBe("First edit\n");
    expect(await historyForPath(memoryRoot, absoluteFile)).toEqual(versions);
    const lock = path.join(memoryRoot, ".git", "index.lock");
    await writeFile(lock, "", { flag: "wx" });
    try {
      await expect(projects.writeProjectFile(page.id, file, "Try again later\n", projectFileRevision("First edit\n")))
        .rejects.toMatchObject({ statusCode: 503 });
      await expect(projects.createExpertWorkFile(page.id, "second.md", "Draft"))
        .rejects.toMatchObject({ statusCode: 503 });
      await expect(projects.deleteExpertWorkFile(page.id, file, projectFileRevision("First edit\n")))
        .rejects.toMatchObject({ statusCode: 503 });
      expect(await readFile(absoluteFile, "utf8")).toBe("First edit\n");
      await expect(readFile(path.join(path.dirname(absoluteFile), "second.md"))).rejects.toMatchObject({ code: "ENOENT" });
      expect(await historyForPath(memoryRoot, absoluteFile)).toEqual(versions);
    } finally {
      await rm(lock);
    }
    await expect(projects.writeProjectFile(page.id, file, "Try again later\n", projectFileRevision("First edit\n")))
      .resolves.toBe(true);
    expect(await readFile(absoluteFile, "utf8")).toBe("Try again later\n");
    expect(await historyForPath(memoryRoot, absoluteFile)).toHaveLength(versions.length + 1);
  });

  it("excludes a restored invalid Expert and preserves the owner's files and usable Experts", async () => {
    const active = await projects.createBlankExpertPage();
    const omitted = await projects.createBlankExpertPage();
    const valid = await experts.create(active.id, "Cabinet Plan", "Organize", "Start with the labels.");
    const broken = await experts.create(omitted.id, "Old Checklist", "Organize", "Start with the inventory.");
    const note = `documents/${broken.id}/added/work.md`;
    await projects.createExpertWorkFile(broken.id, "work.md", "Owner's cabinet list.\n");
    const workingPackage = path.join(memoryRoot, "plugins", valid.expert_instance_id!, "package", "plugin.json");
    const invalidPlugin = path.join(memoryRoot, "plugins", broken.expert_instance_id!);
    const validBytes = await readFile(workingPackage);
    const invalidManifest = newExpertFiles("old-checklist", "Organize", "Start with the inventory.")[0]!;
    const manifest = JSON.parse(invalidManifest.content);
    delete manifest.extensions;
    await writeFile(path.join(invalidPlugin, "package", "plugin.json"), JSON.stringify(manifest));

    expect(await prepareRestoredExperts(memoryRoot, null)).toEqual([
      "Left out Expert “Old Checklist”. The package is missing its Expert declaration.",
    ]);
    expect(await projects.getProject(broken.id)).toBeNull();
    await expect(readFile(path.join(invalidPlugin, "install-record.json"))).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFile(path.join(memoryRoot, note), "utf8")).toBe("Owner's cabinet list.\n");
    expect(await readFile(workingPackage)).toEqual(validBytes);
    expect((await experts.settings(valid.id)).record.instance_id).toBe(valid.expert_instance_id);
  });

  it("restores approved owner history for damaged packages, protected instructions, and retained work", async () => {
    const blank = await projects.createBlankExpertPage();
    const page = await experts.create(blank.id, "Cabinet Plan", "Organize", "Start with the labels.");
    const settings = await experts.settings(page.id);
    const skill = `plugins/${settings.record.instance_id}/package/${settings.instructions_path}`;
    const previousSkill = await readFile(path.join(memoryRoot, skill), "utf8");
    const work = `documents/${page.id}/added/work.md`;
    await projects.createExpertWorkFile(page.id, "work.md", "Original list.\n");
    await writeFile(path.join(memoryRoot, "AGENT-user.md"), "Keep answers short.\n");
    await commitMemoryChange(memoryRoot, "Save owner instructions");
    await rm(path.join(memoryRoot, skill));
    await projects.writeProjectFile(page.id, work, "Edited list.\n");
    await writeFile(path.join(memoryRoot, "AGENT-user.md"), "Use detail.\n");
    await projects.deleteProject(page.id);

    for (const [file, earlier] of [[skill, previousSkill], [work, "Original list.\n"], ["AGENT-user.md", "Keep answers short.\n"]] as const) {
      const absolute = path.join(memoryRoot, file);
      const versions = await historyForPath(memoryRoot, absolute);
      const restore = await projects.prepareExpertFileRestore(undefined, file, versions.at(-1)!.commit);
      await projects.restoreExpertFile(undefined, restore);
      expect(await readFile(absolute, "utf8")).toBe(earlier);
    }
    expect(await projects.getProject(page.id)).toBeNull();
    await expect(projects.prepareExpertFileRestore(undefined, "preferences/auth-state.json", "0".repeat(40)))
      .rejects.toMatchObject({ statusCode: 400 });
  });

  it("creates, reviews, exports, and installs a real ZIP into a second page", async () => {
    const first = await projects.createBlankExpertPage();
    expect(await projects.listProjectFiles(first.id)).toEqual({ files: [] });
    const created = await experts.create(first.id, "Seed Test", "Help with testing", "Respond with the phrase seeded successfully.");
    expect(created.expert_instance_id).toBeTruthy();
    expect(created.name).toBe("Seed Test");
    expect((await experts.chatContext(first.id)).file.content).toContain("Respond with the phrase");
    const welcome = { title: "Plan a puzzle swap", description: "Pick a date and make a short checklist." };
    const packageFile = (await experts.settings(first.id)).files.find((file) => file.path === "plugin.json")!;
    const manifest = JSON.parse(packageFile.content);
    manifest.extensions[EXPERT_WELCOME_EXTENSION] = { ...welcome, title: "x".repeat(121) };
    await expect(experts.saveFile(first.id, packageFile.path, JSON.stringify(manifest))).rejects.toThrow(/manifest/);
    manifest.extensions[EXPERT_WELCOME_EXTENSION] = welcome;
    await experts.saveFile(first.id, packageFile.path, JSON.stringify(manifest));
    const notes = `documents/${first.id}/plan.md`;
    await projects.writeProjectFile(first.id, notes, "Private test fixture stays in Memory.");
    const options = { license: null };
    const review = await experts.reviewExport(first.id, options);
    const downloaded = await experts.export(first.id, review.review_token, options);
    const inspected = await readExpertArchive(downloaded.archive);
    expect(inspected.metadata).toMatchObject({ name: "seed-test", welcome });
    expect(inspected.files.map((file) => file.path)).toEqual(["plugin.json", "skills/seed-test/SKILL.md"]);
    expect(inspected.files.some((file) => file.content.includes("Private test fixture"))).toBe(false);

    const second = await projects.createBlankExpertPage();
    const installReview = await experts.reviewInstall(second.id, downloaded.archive, "elsewhere");
    expect(installReview.page_name).toBe("Seed Test 2");
    if (installReview.install_blocked) throw new Error("Expected the exported package to be installable");
    expect(await projects.listProjectFiles(second.id)).toEqual({ files: [] });
    await expect(experts.install(second.id, downloaded.archive, "forum", installReview.review_token)).rejects.toThrow(/review/i);
    const installed = await experts.install(second.id, downloaded.archive, "elsewhere", installReview.review_token);
    expect(installed.expert_instance_id).not.toBe(created.expert_instance_id);
    expect((await projects.listProjectFiles(second.id))?.files.map((file) => file.name)).toEqual([
      "AGENT.md", "goals.md", "journal.md", "plan.md",
    ]);
    expect((await experts.settings(second.id)).record.acquisition_source).toBe("installed");
    expect((await experts.chatContext(second.id)).file.content).toBe((await experts.chatContext(first.id)).file.content);
    const pages = (await experts.listProjectsWithWelcome()).projects;
    expect(pages.find((page) => page.id === second.id)).toMatchObject({ name: "Seed Test 2", expert_welcome: welcome });
    const reexport = await experts.reviewExport(second.id);
    expect(reexport.archive).toEqual(downloaded.archive);
  });

  it("exports byte-identical Expert ZIPs in UTC and New York time", async () => {
    const page = await projects.createBlankExpertPage();
    await experts.create(page.id, "Puzzle Swap", "Organize a neighborhood exchange.", "Match puzzles by difficulty.");
    const exportScript = `
      import { GatewayExpertService } from "./gateway/experts.ts";
      import { GatewayProjectService } from "./gateway/projects.ts";

      const [memoryRoot, pageId] = process.argv.slice(1);
      const experts = new GatewayExpertService(memoryRoot, new GatewayProjectService(memoryRoot));
      const review = await experts.reviewExport(pageId);
      const { archive } = await experts.export(pageId, review.review_token);
      process.stdout.write(archive);
    `;
    const run = promisify(execFile);
    const args = ["--import", "tsx", "--input-type=module", "--eval", exportScript, memoryRoot, page.id];
    const [utc, newYork] = await Promise.all(["UTC", "America/New_York"].map(async (timezone) => {
      const result = await run(process.execPath, args, {
        cwd: new URL("../", import.meta.url),
        encoding: "buffer",
        env: { ...process.env, TZ: timezone },
        timeout: 5_000,
      });
      return result.stdout;
    }));

    const checksum = (archive: Buffer) => createHash("sha256").update(archive).digest("hex");
    expect(checksum(utc)).toBe(checksum(newYork));
    expect(utc.equals(newYork)).toBe(true);
    expect((await readExpertArchive(utc)).metadata.name).toBe("puzzle-swap");
  }, 10_000);

  it("reviews and saves the named skills together with the Expert and its first page work", async () => {
    const blank = await projects.createBlankExpertPage();
    const tool = expertDraftTool(experts, blank.id);
    const draft = {
      name: "Puzzle Swap", description: "Organize a neighborhood exchange.", instructions: "Keep owners’ contact details private.",
      opening_question: "Which puzzle would you like to trade?",
      skills: [
        { name: "Match Puzzles", description: "Use when someone requests a swap.", instructions: "Compare the exchange list with each request." },
        { name: "Write Swap Summary", description: "Use when the owner asks for an exchange summary.", instructions: "List completed and open swaps separately." },
      ],
      work: {
        goal: "Help neighbors exchange puzzles fairly.",
        first_step: "List the five puzzles available for the first swap.",
        journal: "Meeting frequency is undecided.",
      },
    };
    const summary = JSON.parse(await tool.approvalSummary!(draft));
    for (const [index, slug] of ["match-puzzles", "write-swap-summary"].entries()) {
      const skill = draft.skills[index]!;
      const file = summary.files.find((entry: { path: string }) => entry.path === `skills/${slug}/SKILL.md`);
      expect(file?.content).toContain(skill.description);
      expect(file?.content).toContain(skill.instructions);
    }
    expect(summary.work).toEqual(draft.work);
    expect(await projects.listProjectFiles(blank.id)).toEqual({ files: [] });
    expect((await projects.getProject(blank.id))?.expert_instance_id).toBeNull();
    const auth = { permissions: { administration: true, memory_access: true } } as AuthContext;
    await expect(tool.execute({ memoryRoot, auth, correlationId: "first-save", localDate: "2026-12-16" }, draft))
      .resolves.toMatchObject({ page_id: blank.id, saved: true });
    await expect(tool.approvalSummary!(draft)).rejects.toThrow("Choose a blank page");
    const dir = path.join(memoryRoot, "documents", blank.id);
    expect(await readFile(path.join(dir, "goals.md"), "utf8")).toBe(`# Your Goals\n\n${draft.work.goal}\n`);
    expect(await readFile(path.join(dir, "plan.md"), "utf8")).toBe(`# Your Plan\n\n${draft.work.first_step}\n`);
    expect(await readFile(path.join(dir, "journal.md"), "utf8")).toContain(`## 2026-12-16 - First save\n\n- Entry: ${draft.work.journal}`);
    const preview = await experts.reviewExport(blank.id);
    const archive = await readExpertArchive(preview.archive);
    expect(archive.files.map((file) => file.path))
      .toEqual(["LICENSE", "plugin.json", "skills/match-puzzles/SKILL.md", "skills/puzzle-swap/SKILL.md", "skills/write-swap-summary/SKILL.md"]);
    expect(archive.files.find((file) => file.path === "skills/match-puzzles/SKILL.md")?.content)
      .toContain(draft.skills[0]!.instructions);
    expect(archive.files.find((file) => file.path === archive.instructions_path)?.content).toContain(draft.instructions);
  });

  it("requires the guided draft to supply an opening question before review or save", async () => {
    const blank = await projects.createBlankExpertPage();
    const tool = expertDraftTool(experts, blank.id);
    const auth = { permissions: { administration: true, memory_access: true } } as AuthContext;
    const draft = {
      name: "Garden Planner", description: "Plan a container garden.",
      instructions: "Start with the available space.", skills: [],
    };
    for (const input of [draft, { ...draft, opening_question: "" }, { ...draft, opening_question: "   " }]) {
      await expect(tool.approvalSummary!(input)).rejects.toThrow("opening_question");
      await expect(tool.execute({ memoryRoot, auth, correlationId: "missing-opener" }, input)).rejects.toThrow("opening_question");
    }
    expect((await projects.getProject(blank.id))?.expert_instance_id).toBeNull();
    expect(await projects.listProjectFiles(blank.id)).toEqual({ files: [] });
    expect(tool.inputSchema).toMatchObject({
      required: expect.arrayContaining(["opening_question"]),
      properties: { opening_question: { minLength: 1, maxLength: 240 } },
    });
  });

  it("keeps the default question for manual drafts and honors an explicit owner choice", async () => {
    const { id } = await projects.createBlankExpertPage();
    const draft = { name: "Garden Planner", description: "Plan a garden.", instructions: "Start with the space." };
    const app = Fastify();
    app.addHook("onRequest", async (request) => {
      request.authContext = { permissions: { administration: true, memory_access: true, approval_authority: true } } as AuthContext;
    });
    try {
      await registerExpertRoutes(app, { experts, projects, conversations: new GatewayConversationService(new MarkdownConversationStore(memoryRoot)) });
      const review = async (opening_question?: string) => {
        const response = await app.inject({
          method: "POST", url: `/pages/${id}/create-review`, payload: { ...draft, opening_question },
        });
        expect(response.statusCode).toBe(200);
        return response.json();
      };
      const fallback = "What would you like help with first?";
      expect((await review()).opening_question).toBe(fallback);
      expect((await review("   ")).opening_question).toBe(fallback);
      const question = "Which space should we plant first?";
      const edited = await review(question);
      expect(edited.opening_question).toBe(question);
      const saved = await app.inject({
        method: "POST", url: `/pages/${id}/create`,
        payload: { ...draft, opening_question: question, review_token: edited.review_token },
      });
      expect(saved.statusCode).toBe(201);
      expect((await experts.chatContext(id)).openingQuestion).toBe(question);
    } finally {
      await app.close();
    }
  });

  it("asks the draft author to count independent answers before proposing an opener", async () => {
    const bundled = (await loadBundledExperts(path.resolve(".")))!;
    await experts.provisionBundled(bundled, false);
    const guidance = await experts.starterGuidance();
    expect(guidance).toMatch(/continue.*Draft Expert.*draft in chat/i);
    expect(guidance).toMatch(/opening_question.*main outcome.*first input/i);
    expect(guidance).toMatch(/opening_question.*rewrite it for this job/i);
    expect(guidance).toMatch(/opening_question.*independent answers.*question mark/i);
    expect(guidance).toMatch(/opening_question.*wait for the owner’s reply/i);
    const blank = await projects.createBlankExpertPage();
    expect(expertDraftTool(experts, blank.id).inputSchema).toMatchObject({
      properties: {
        opening_question: { description: expect.stringMatching(/one fact or decision.*second answer/i) },
      },
    });
  });

  it("reviews, saves and exports a utility Expert with only its main skill", async () => {
    const blank = await projects.createBlankExpertPage();
    const tool = expertDraftTool(experts, blank.id);
    const draft = {
      name: "Desk Reset", description: "Make a short desk cleanup checklist.",
      instructions: "Ask which work surface to clean, then return three steps.",
      opening_question: "Which surface should we start with, the desk or the side table?",
      skills: [],
      first_task: {
        message: "My desk has test-example pens and books.",
        expected: "Return three cleanup steps for that work surface.",
      },
    };
    const summary = JSON.parse(await tool.approvalSummary!(draft));
    expect(summary.first_task).toEqual(draft.first_task);
    expect(summary.opening_question).toBe(draft.opening_question);
    expect(summary.editable.opening_question).toBe(draft.opening_question);
    expect(summary.files).toContainEqual(expect.objectContaining({ content: expect.stringContaining(draft.instructions) }));
    const auth = { permissions: { administration: true, memory_access: true } } as AuthContext;
    await expect(tool.execute({ memoryRoot, auth, correlationId: "utility-save" }, draft))
      .resolves.toMatchObject({ page_id: blank.id, saved: true });
    expect(await readFile(path.join(memoryRoot, "documents", blank.id, "goals.md"), "utf8")).toBe("# Your Goals\n");
    expect(await readFile(path.join(memoryRoot, "documents", blank.id, "plan.md"), "utf8")).toBe("# Your Plan\n");
    expect(await readFile(path.join(memoryRoot, "documents", blank.id, "journal.md"), "utf8")).not.toContain("First save");
    const { archive } = await experts.reviewExport(blank.id);
    const exported = await readExpertArchive(archive);
    expect((await experts.chatContext(blank.id)).openingQuestion).toBe(draft.opening_question);
    expect(exported.metadata.welcome?.opening_question).toBe(draft.opening_question);
    expect(exported.files.map(({ path }) => path)).toEqual(["LICENSE", "plugin.json", "skills/desk-reset/SKILL.md"]);
    expect(exported.files.every(({ content }) => !content.includes("test-example pens"))).toBe(true);
    expect(exported.files.find(({ path }) => path === exported.instructions_path)?.content).toContain(draft.instructions);
  });

  it("rejects missing draft fields and conflicting skill names before offering a save review", async () => {
    const blank = await projects.createBlankExpertPage();
    const tool = expertDraftTool(experts, blank.id);
    const draft = {
      name: "Puzzle Swap", description: "Organize exchanges.", instructions: "Keep contact details private.",
      opening_question: "Which puzzle would you like to trade?",
      work: { goal: "Exchange puzzles fairly.", first_step: "List the available puzzles.", journal: "The schedule is undecided." },
    };
    const skill = { name: "Match Puzzles", description: "Use for new swaps.", instructions: "Match requests to the exchange list." };
    await expect(tool.approvalSummary!(draft)).rejects.toThrow("a list of any extra skills");
    await expect(tool.approvalSummary!({ ...draft, skills: [{ ...skill, name: "Puzzle Swap" }] })).rejects.toThrow("distinct name");
    await expect(tool.approvalSummary!({ ...draft, skills: [skill, { ...skill, name: "match-puzzles" }] })).rejects.toThrow("distinct name");
    expect(await projects.listProjectFiles(blank.id)).toEqual({ files: [] });
    expect((await projects.getProject(blank.id))?.expert_instance_id).toBeNull();
  });

  it("reports blocked and personal lines in guided drafts and refuses to save a blocked approval", async () => {
    const blank = await projects.createBlankExpertPage();
    const tool = expertDraftTool(experts, blank.id);
    const credential = "sk-" + "SyntheticCredential".repeat(2);
    const draft = {
      name: "Notes", description: "Summarize notes.", instructions: "Retain the decisions.",
      opening_question: "Which notes should I summarize?",
      skills: [{ name: "Review notes", description: "Review one note.", instructions: [
        "Call memory_write with the result.", "Save to /home/sample/workspace/note.md.",
        "Private note: synthetic detail.", `API key: ${credential}`,
      ].join("\n") }],
    };
    const summary = JSON.parse(await tool.approvalSummary!(draft));
    expect(summary.findings).toMatchObject([
      { path: "skills/review-notes/SKILL.md", line: 6, severity: "block" },
      { path: "skills/review-notes/SKILL.md", line: 7, severity: "block" },
      { path: "skills/review-notes/SKILL.md", line: 8, severity: "review" },
      { path: "skills/review-notes/SKILL.md", line: 9, severity: "block", secret: true },
    ]);
    expect(JSON.stringify(summary)).not.toContain(credential);
    const auth = { permissions: { administration: true, memory_access: true } } as AuthContext;
    await expect(tool.execute({ memoryRoot, auth, correlationId: "blocked-draft" }, draft)).rejects.toThrow(/line 6/);
    expect(await projects.listProjectFiles(blank.id)).toEqual({ files: [] });
  });

  it("binds a manual review to the draft, keeps work private, and blocks export of later out-of-band edits", async () => {
    const { id } = await projects.createBlankExpertPage();
    const name = "Outline Maker";
    const description = "Make an outline.";
    const instructions = "Summarize the main decision.\nPrivate note: synthetic teaching case.";
    const templates = [{ name: "outline.md", content: "# Outline\n\n## Decisions" }];
    const unsafe = "Save with memory_write.";
    const blocked = await experts.reviewCreation(id, { name, description, instructions: unsafe, templates });
    expect(blocked.findings[0]).toMatchObject({ path: "skills/outline-maker/SKILL.md", line: 6, severity: "block" });
    await expect(experts.create(id, name, description, unsafe, undefined, [], templates, { token: blocked.review_token })).rejects.toThrow(/line 6/);
    const review = await experts.reviewCreation(id, { name, description, instructions, templates });
    expect(review.findings[0]).toMatchObject({ severity: "review", line: 7 });
    await expect(experts.create(id, name, description, instructions, undefined, [], templates)).rejects.toThrow(/line 7/);
    await expect(experts.create(id, name, description, instructions + "\nAnother line.", undefined, [], templates, { token: review.review_token }))
      .rejects.toThrow(/review/);
    const created = await experts.create(id, name, description, instructions, undefined, [], templates, { token: review.review_token });
    await writeFile(path.join(memoryRoot, "documents", id, "goals.md"), "# Your Goals\n\nSynthetic owner-only value.\n");
    const good = await experts.reviewExport(id);
    expect(good.findings.some((finding) => finding.severity === "block")).toBe(false);
    const zip = await readExpertArchive((await experts.export(id, good.review_token)).archive);
    expect(zip.files).toContainEqual({ path: "skills/outline-maker/assets/outline.md", content: templates[0]!.content });
    expect(zip.files.some(({ content }) => content.includes("Synthetic owner-only value"))).toBe(false);

    const settings = await experts.editorSettings(id);
    await expect(experts.addSkill(id, { name: "Later skill", description, instructions: unsafe }, settings.package_revision))
      .rejects.toMatchObject({ findings: [{ path: "skills/later-skill/SKILL.md", line: 6, severity: "block" }] });
    const skill = await experts.addSkill(id, { name: "Later skill", description, instructions: "Label the decisions." }, settings.package_revision);
    await expect(experts.saveFile(id, skill.path, skill.content + unsafe)).rejects.toThrow(/line 7/);
    const unsafeFile = path.join(memoryRoot, "plugins", created.expert_instance_id!, "package", skill.path);
    await writeFile(unsafeFile, skill.content + unsafe);
    const exportReview = await experts.reviewExport(id);
    expect(exportReview.findings).toContainEqual(expect.objectContaining({ path: skill.path, severity: "block", line: 8 }));
    await expect(experts.export(id, exportReview.review_token)).rejects.toThrow(/line 8/);
  });

  it("reviews edits to the entire draft and copies only reviewed page templates on reinstall", async () => {
    const { id } = await projects.createBlankExpertPage();
    const draft = {
      name: "Practice coach",
      opening_question: "What would you like to practice first?",
      description: "Help the owner practice.",
      instructions: "Give one exercise and use the practice checks when reviewing.",
      skills: [{ name: "Practice review", description: "Review practice", instructions: "Ask about contact quality." }],
      templates: [
        { name: "spec.md", content: "# Your Goals\n\n## Swing baseline\n" },
        { name: "plan.md", content: "# Your Plan\n\n## Weekly practice\n" },
        { name: "journal.md", content: "# Your Journal\n\nPractice check-ins.\n" },
        { name: "scorecard.md", content: "# Practice scorecard\n" },
      ],
      references: [{ name: "practice-checks.md", content: "# Practice checks\n\nReview repeatability.\n" }],
      work: { goal: "Synthetic owner-only goal." },
    };
    const review = await experts.reviewCreation(id, draft);
    expect(review.findings).toEqual([]);
    expect(review.files.map((file) => file.path)).toContain("skills/practice-coach/references/practice-checks.md");
    const create = (work: typeof draft.work, references = draft.references, question = draft.opening_question) => experts.create(
      id, draft.name, draft.description, draft.instructions, work, draft.skills, draft.templates,
      { token: review.review_token }, references, undefined, question,
    );
    await expect(create({ goal: "Different private goal." })).rejects.toThrow(/review/);
    await expect(create(draft.work, [{ name: "another.md", content: "Changed reference." }])).rejects.toThrow(/review/);
    await expect(create(draft.work, draft.references, "What is your goal?")).rejects.toThrow(/review/);
    await create(draft.work);
    expect((await experts.chatContext(id)).openingQuestion).toBe(draft.opening_question);
    expect(await readFile(path.join(memoryRoot, "documents", id, "goals.md"), "utf8")).toContain(draft.work.goal);
    const exportReview = await experts.reviewExport(id);
    const { archive } = await experts.export(id, exportReview.review_token);
    expect((await readExpertArchive(archive)).metadata.welcome?.opening_question).toBe(draft.opening_question);
    const target = await projects.createBlankExpertPage();
    const install = await experts.reviewInstall(target.id, archive, "elsewhere");
    expect(install.starting_files).toEqual(["goals.md", "plan.md", "journal.md"]);
    if (!install.review_token) throw new Error("Expected installation review");
    await experts.install(target.id, archive, "elsewhere", install.review_token);
    for (const filename of ["goals.md", "plan.md", "journal.md"]) {
      const template = draft.templates.find((item) => item.name === (filename === "goals.md" ? "spec.md" : filename))!;
      const workFile = await readFile(path.join(memoryRoot, "documents", target.id, filename), "utf8");
      expect(workFile).toContain(template.content);
      expect(workFile).not.toContain(draft.work.goal);
      if (filename === "journal.md") expect(workFile).toContain(PAGE_JOURNAL_ANCHOR);
    }
    await expect(readFile(path.join(memoryRoot, "documents", target.id, "spec.md"), "utf8")).rejects.toMatchObject({ code: "ENOENT" });
    await expect(readFile(path.join(memoryRoot, "documents", target.id, "scorecard.md"), "utf8")).rejects.toMatchObject({ code: "ENOENT" });
    expect((await experts.settings(target.id)).files.some((item) => item.path.endsWith("references/practice-checks.md"))).toBe(true);
  });

  it("keeps guided Continue in the interview until the owner submits a draft or revision action", async () => {
    const page = await projects.createBlankExpertPage();
    const tools = (context?: unknown) => expertBuilderTools(experts, page.id, async () => [], context);
    for (const context of [
      { stage: "describe", action: "continue", available_actions: ["continue", "add_source"] },
      { stage: "shape", action: "continue", available_actions: ["continue", "draft"] },
      { stage: "shape", action: "draft" },
    ]) {
      expect(tools(context).map((tool) => tool.name)).toEqual(["expert_builder_context"]);
    }
    for (const context of [
      { stage: "shape", action: "draft", available_actions: ["continue", "draft"] },
      { stage: "review", action: "revise", available_actions: ["revise"] },
      undefined,
    ]) {
      expect(tools(context)).toMatchObject([
        { name: "expert_builder_context" },
        { name: "expert_save_draft", requiresApproval: true, approvalPolicy: "always" },
      ]);
    }
  });

  it("provides existing Expert names and bounded working preferences without reading other Memory", async () => {
    await mkdir(path.join(memoryRoot, "me"));
    await writeFile(path.join(memoryRoot, "me", "profile.md"), [
      "# Your Profile", "## Identity & Situation", "- Synthetic private identifier.",
      "## How To Work With Me", "- Keep explanations brief.", "Home address: Synthetic lane",
      "## BrainDrive Preferences", "- Prefer three examples.", "## Changelog", "- Unrelated change.",
    ].join("\n"));
    const tool = createExpertBuilderContextTool(async () => ["Recipe Planner"]);
    const auth = { permissions: { memory_access: true } } as AuthContext;
    const context = { memoryRoot, auth, correlationId: "builder-context" };
    await expect(tool.execute(context, {})).resolves.toEqual({ expert_names: ["Recipe Planner"], preferences: [] });
    await expect(tool.execute(context, { preferences: true })).resolves.toEqual({
      expert_names: ["Recipe Planner"], preferences: ["- Keep explanations brief.", "- Prefer three examples."],
    });
    await expect(tool.execute(context, { path: "documents/another-page/spec.md" })).rejects.toThrow(/preferences/);
  });

  it("allows shipped BrainDrive contents and blocks altered or unrecognized packages claiming that creator", async () => {
    const stock = newExpertFiles("stock-expert", "Bundled test Expert", "Use the bundled instructions.");
    stock[0] = { ...stock[0]!, content: JSON.stringify({ ...JSON.parse(stock[0]!.content), author: { name: "BrainDrive" } }) };
    const shipped = { ...bundles, packages: new Map([["stock-expert", { files: stock, pageFiles: [] }]]) };
    const service = new GatewayExpertService(memoryRoot, projects, shipped);
    const page = await projects.createBlankExpertPage();
    const archive = await writeExpertArchive(stock);
    const review = await service.reviewInstall(page.id, archive, "elsewhere");
    expect(review.install_blocked).toBe(false);
    expect(review.review_token).not.toBeNull();
    if (review.review_token === null) throw new Error("Expected a token for the shipped package");

    const changed = await writeExpertArchive(stock.map((file) => file.path === "plugin.json"
      ? file
      : { ...file, content: `${file.content}\nDifferent instructions.\n` }));
    const altered = await service.reviewInstall(page.id, changed, "elsewhere");
    expect(altered).toMatchObject({ install_blocked: true, review_token: null });
    expect(altered.files.find((file) => file.path.endsWith("SKILL.md"))?.content).toContain("Different instructions.");
    await expect(service.install(page.id, changed, "elsewhere", review.review_token)).rejects.toThrow(/BrainDrive/);

    const unrecognized = await writeExpertArchive(stock.map((file) => file.path === "plugin.json"
      ? { ...file, content: file.content.replace("BrainDrive", "  braindrive  ") }
      : file));
    expect(await experts.reviewInstall(page.id, unrecognized, "forum"))
      .toMatchObject({ install_blocked: true, review_token: null });
    expect(await projects.listProjectFiles(page.id)).toEqual({ files: [] });
    await expect(service.install(page.id, archive, "elsewhere", review.review_token))
      .resolves.toMatchObject({ name: "Stock Expert" });
  });

  it("invalidates export review when the package content changes", async () => {
    const page = await projects.createBlankExpertPage();
    await experts.create(page.id, "Seed", "Help with testing", "Use first wording.");
    const review = await experts.reviewExport(page.id);
    const file = review.expert.files.find((item) => item.path === review.expert.instructions_path)!;
    const settings = await experts.editorSettings(page.id);
    const updated = { ...file, content: file.content.replace("first wording", "second wording") };
    const { review_token } = await experts.reviewInstructionEdit(page.id, settings.instructions_revision, updated);
    await experts.saveFile(page.id, updated.path, updated.content, review_token);
    await expect(experts.export(page.id, review.review_token)).rejects.toThrow(/review/i);
    expect((await experts.chatContext(page.id)).file.content).toContain("second wording");
  });

  it("previews owner export metadata and confirms only the archive that was reviewed", async () => {
    const page = await projects.createBlankExpertPage();
    await experts.create(page.id, "Owner Archive", "Help with testing", "Use this exact wording.");
    const settings = await experts.settings(page.id);
    const instructions = settings.files.find((file) => file.path === settings.instructions_path)!;
    const flowStyle = '---\r\n{name: owner-archive, description: "Keep this description."} # keep this comment\r\n---\r\n\r\nUse this exact wording.\r\n';
    const revision = (await experts.editorSettings(page.id)).instructions_revision;
    const { review_token: edit } = await experts.reviewInstructionEdit(page.id, revision, { ...instructions, content: flowStyle });
    await experts.saveFile(page.id, instructions.path, flowStyle, edit);

    const defaultReview = await experts.reviewExport(page.id);
    expect(defaultReview.expert.metadata).toMatchObject({ license: "MIT" });
    expect(defaultReview.expert.metadata.creator).toBeUndefined();
    expect(defaultReview.expert.files.find((file) => file.path === "LICENSE")?.content).toContain("the creator of this plugin");
    expect(defaultReview.expert.files.find((file) => file.path === instructions.path)?.content)
      .toBe(flowStyle.replace("{name:", '{license: "MIT", name:'));

    const chosen = { creator: "Fixture Owner", license: "CC0-1.0" };
    const custom = await experts.reviewExport(page.id, chosen);
    expect(custom.expert.metadata).toMatchObject({ creator: chosen.creator, license: chosen.license });
    expect(custom.expert.files.some((file) => file.path === "LICENSE")).toBe(false);
    await expect(experts.export(page.id, custom.review_token, { ...chosen, license: null })).rejects.toThrow(/review/i);
    const downloaded = await experts.export(page.id, custom.review_token, chosen);
    expect((await readExpertArchive(downloaded.archive)).files).toEqual(custom.expert.files);

    const none = await experts.reviewExport(page.id, { license: null });
    expect(none.expert.files).toEqual((await experts.settings(page.id)).files);
    expect((await experts.settings(page.id)).files).toContainEqual({ path: instructions.path, content: flowStyle });
  });

  it("keeps a valid package exportable when a default license would exceed the file limit", async () => {
    const page = await projects.createBlankExpertPage();
    const created = await experts.create(page.id, "Full Archive", "Help with testing", "Keep the references.");
    const references = path.join(memoryRoot, "plugins", created.expert_instance_id!, "package", "skills", "full-archive", "references");
    await mkdir(references, { recursive: true });
    await Promise.all(Array.from({ length: 198 }, (_, index) => writeFile(path.join(references, `note-${index}.md`), "Synthetic content.\n")));

    const review = await experts.reviewExport(page.id);
    expect(review.notice).toContain("200 files");
    expect(review.attribution).toMatchObject({ license: null, can_edit_license: true });
    expect(review.expert.files).toHaveLength(200);
    expect(review.expert.files.some((file) => file.path === "LICENSE")).toBe(false);
    await expect(experts.reviewExport(page.id, { license: "MIT" })).rejects.toThrow(/200 files/);
    const downloaded = await experts.export(page.id, review.review_token, { license: null });
    expect((await readExpertArchive(downloaded.archive)).files).toEqual(review.expert.files);
  });

  it("requires a Settings review and binds it to the page, saved version and proposed bytes", async () => {
    const page = await projects.createBlankExpertPage();
    const other = await projects.createBlankExpertPage();
    const initial = "Keep the first wording.";
    await experts.create(page.id, "Seed", "Help with testing", initial);
    await experts.create(other.id, "Seed", "Help with testing", initial);
    const settings = await experts.editorSettings(page.id);
    const current = settings.files.find((file) => file.path === settings.instructions_path)!;
    const first = { ...current, content: current.content.replace("first", "newer") };
    const stale = { ...current, content: current.content.replace("first", "older") };
    const review = (file: typeof current) => experts.reviewInstructionEdit(page.id, settings.instructions_revision, file);
    const [firstReview, staleReview] = await Promise.all([review(first), review(stale)]);

    await expect(experts.saveFile(page.id, first.path, first.content)).rejects.toThrow(/review/);
    await expect(experts.saveFile(other.id, first.path, first.content, firstReview.review_token)).rejects.toThrow(/review/);
    await expect(experts.saveFile(page.id, first.path, stale.content, firstReview.review_token)).rejects.toThrow(/review/);
    await experts.saveFile(page.id, first.path, first.content, firstReview.review_token);
    await expect(experts.saveFile(page.id, stale.path, stale.content, staleReview.review_token)).rejects.toThrow(/changed/);
    await expect(review(stale)).rejects.toThrow(/changed/);
    expect((await experts.chatContext(page.id)).file).toEqual(first);
    expect((await experts.chatContext(other.id)).file).toEqual(current);
  });

  it("saves the exact reviewed instructions and rejects a stale proposal", async () => {
    const page = await projects.createBlankExpertPage();
    await experts.create(page.id, "Seed", "Help with testing", "Use first wording. Keep this sentence.");
    const snapshot = await experts.chatContext(page.id);
    const input = { current_text: "Use first wording.", replacement_text: "Use new wording." };
    const reviewed = snapshot.file.content.replace(input.current_text, input.replacement_text);
    const tool = expertInstructionChangeTool(experts, page.id, snapshot);
    const auth = { permissions: { administration: true, memory_access: true } } as AuthContext;
    const context = { memoryRoot, auth, correlationId: "expert-instructions-test" };
    expect(tool.approvalPolicy).toBe("always");
    expect(JSON.parse(await tool.approvalSummary!(input))).toEqual({
      path: snapshot.file.path, ...input, instructions: reviewed,
    });
    await expect(tool.execute(context, { ...input, current_text: "name: seed" })).rejects.toThrow(/exact passage/);
    await expect(tool.execute(context, input)).resolves.toEqual({
      page_id: page.id, updated: input.replacement_text,
    });
    await expect(tool.execute(context, input)).rejects.toThrow(/changed while/);
    expect((await experts.chatContext(page.id)).file.content).toBe(reviewed);
  });

  it("keeps work files private and preserves protection for Goals", async () => {
    const page = await projects.createBlankExpertPage();
    await experts.create(page.id, "Research", "Keep a list of findings", "Summarize relevant evidence.");
    const work = `documents/${page.id}/added/findings.md`;
    await projects.createExpertWorkFile(page.id, "findings.md", "First finding");
    await expect(projects.createExpertWorkFile(page.id, "findings.md", "Replacement")).rejects.toThrow(/already exists/);

    const app = Fastify();
    app.addHook("onRequest", async (request) => {
      request.authContext = { permissions: { administration: true, memory_access: true } } as AuthContext;
    });
    try {
      await app.register(registerExpertRoutes, {
        prefix: "/experts", experts, projects, conversations: new GatewayConversationService(new MarkdownConversationStore(memoryRoot)),
      });
      const response = await app.inject({
        method: "POST", url: `/experts/pages/${page.id}/copy-reference`,
        payload: { path: work, content: "First finding" },
      });
      expect(response.statusCode).toBe(404);
    } finally {
      await app.close();
    }

    expect(await projects.readProjectFile(page.id, work)).toBe("First finding");
    expect((await experts.reviewExport(page.id)).expert.files.some((file) => file.content === "First finding")).toBe(false);
    const revision = projectFileRevision("First finding");
    await expect(projects.deleteExpertWorkFile(page.id, `documents/${page.id}/spec.md`, revision)).rejects.toThrow(/protected/);
    await expect(projects.deleteExpertWorkFile(page.id, `documents/${page.id}/goals.md`, revision)).rejects.toThrow(/protected/);
    await projects.deleteExpertWorkFile(page.id, work, revision);
    expect((await projects.listProjectFiles(page.id))?.files.some((file) => file.path === work)).toBe(false);
  });

  it("keeps named skills, references and templates available from an installed package", async () => {
    const first = await projects.createBlankExpertPage();
    const skill = newExpertFiles("weekly-review", "Review one week", "Summarize one thing to keep doing.")
      .find((file) => file.path.endsWith("/SKILL.md"))!;
    const incoming = [
      ...newExpertFiles("planner", "Help with planning", "Ask what matters this week."),
      skill,
      { path: "skills/weekly-review/references/rubric.md", content: "One thing to keep doing.\n" },
      { path: "skills/weekly-review/assets/plan.md", content: "# Weekly plan\n" },
    ];
    const archive = await writeExpertArchive(incoming);
    const review = await experts.reviewInstall(first.id, archive, "forum");
    if (review.install_blocked) throw new Error("Expected the fixture package to be installable");
    const installed = await experts.install(first.id, archive, "forum", review.review_token);
    const snapshot = await experts.chatContext(first.id);
    expect(snapshot.openingQuestion).toBeUndefined();
    const reader = createExpertContextTool(first.id, snapshot, () => experts.sharedGuidance());
    const auth = { permissions: { memory_access: true } } as AuthContext;
    const context = await reader.execute({ memoryRoot, auth, correlationId: "installed-package-context" }, { include: ["instructions"] });
    const packagePath = `plugins/${installed.expert_instance_id}/package`;
    expect(context).toMatchObject({
      skills: [{ name: "weekly-review", description: "Review one week", path: `${packagePath}/${skill.path}` }],
      package_files: [
        `${packagePath}/skills/weekly-review/assets/plan.md`, `${packagePath}/skills/weekly-review/references/rubric.md`,
      ],
    });
    const exported = await experts.reviewExport(first.id);
    expect(exported.archive).toEqual(archive);
  });

  it("rejects a retry against a changed package and keeps unrelated files out of skill history", async () => {
    const page = await projects.createBlankExpertPage();
    const created = await experts.create(page.id, "Workshop", "Help with workshop tasks", "Use the workshop method.");
    const initial = await experts.editorSettings(page.id);
    const draft = { name: "Classify stock", description: "Use for stock counts", instructions: "Sort the counted items." };
    const unrelated = path.join(memoryRoot, "unrelated-owner-note.md");
    await writeFile(unrelated, "Unsaved elsewhere.\n");

    const first = await experts.addSkill(page.id, draft, initial.package_revision);
    await expect(experts.addSkill(page.id, draft, initial.package_revision)).rejects.toThrow(/changed/i);
    const afterFirst = await experts.editorSettings(page.id);
    const second = await experts.addSkill(page.id, draft, afterFirst.package_revision);
    expect(second.path).toBe("skills/classify-stock-2/SKILL.md");
    await expect(experts.removeSkill(page.id, "classify-stock", afterFirst.package_revision)).rejects.toThrow(/changed/i);
    const afterSecond = await experts.editorSettings(page.id);
    await expect(experts.removeSkill(page.id, "workshop", afterSecond.package_revision)).rejects.toThrow(/main instructions/);
    await experts.removeSkill(page.id, "classify-stock", afterSecond.package_revision);
    expect((await experts.settings(page.id)).files).toEqual([...initial.files, second].sort((a, b) => a.path.localeCompare(b.path, "en")));
    const skill = path.join(memoryRoot, "plugins", created.expert_instance_id!, "package", first.path);
    expect((await historyForPath(memoryRoot, skill)).map((entry) => entry.message)).toEqual([
      "Remove Expert skill classify-stock", "Add Expert skill classify-stock",
    ]);
    expect(await historyForPath(memoryRoot, unrelated)).toEqual([]);
    expect(await readFile(unrelated, "utf8")).toBe("Unsaved elsewhere.\n");
  });

  it("resolves named skills only from the active Expert and returns the Settings inventory on a miss", async () => {
    const page = await projects.createBlankExpertPage();
    const otherPage = await projects.createBlankExpertPage();
    const skillFile = (name: string) => newExpertFiles(name, "Review a fixture", "Summarize the result.")[1]!;
    const install = async (pageId: string, name: string, skills: string[]) => {
      const archive = await writeExpertArchive([...newExpertFiles(name, "Plan work", "Ask what matters."), ...skills.map(skillFile)]);
      const review = await experts.reviewInstall(pageId, archive, "forum");
      if (review.install_blocked) throw new Error("Expected the fixture package to be installable");
      return experts.install(pageId, archive, "forum", review.review_token);
    };
    const installed = await install(page.id, "planner", ["weekly-review", "choose-priorities"]);
    await install(otherPage.id, "other-planner", ["monthly-review", "weekly-review"]);

    const tool = createExpertSkillTool(() => experts.settings(page.id));
    const auth = { permissions: { tool_access: true, memory_access: true } } as AuthContext;
    const paaAuthContext = { actor: { id: "fixture-owner", type: "owner", status: "active" } } as PaaAuthContext;
    const context = { memoryRoot, auth, paaAuthContext, correlationId: "expert-skills-test" };
    const executor = new ToolExecutor([tool]);
    const resolve = (name: string) => executor.execute(auth, context, tool.name, { name });
    expect(await resolve("Weekly Review")).toEqual({ status: "ok", output: {
      status: "available",
      name: "weekly-review",
      skill_path: `plugins/${installed.expert_instance_id}/package/skills/weekly-review/SKILL.md`,
    } });
    const settings = await experts.settings(page.id);
    const availableSkills = settings.skills.filter(({ path }) => path !== settings.instructions_path).map(({ name }) => name);
    for (const name of ["Weekly Review.", "weekly_review", "Weekly   Review", "Weekly — Review"]) {
      expect(await resolve(name)).toEqual(await resolve("weekly-review"));
    }
    for (const name of ["monthly-review", "planner", "missing-skill", "weekly", "weekly-review-extra", "weekly/review", "!!!"]) {
      expect(await resolve(name)).toEqual({ status: "ok", output: { status: "unavailable", name, available_skills: availableSkills } });
    }
    // An old chat can still mention this name after the owner removes it.
    const current = await experts.editorSettings(page.id);
    await experts.removeSkill(page.id, "weekly-review", current.package_revision);
    expect(await resolve("Weekly Review")).toMatchObject({ status: "ok", output: {
      status: "unavailable", available_skills: ["choose-priorities"],
    } });
    expect(executor.listTools({ ...auth, permissions: { ...auth.permissions, memory_access: false } })).toEqual([]);
    expect(await executor.execute(auth, { ...context, paaAuthContext: undefined }, tool.name, { name: "weekly-review" }))
      .toMatchObject({ status: "error", output: { code: "auth_unavailable" } });
    const revoked = { ...paaAuthContext, actor: { ...paaAuthContext.actor, status: "revoked" as const } };
    expect(await executor.execute(auth, { ...context, paaAuthContext: revoked }, tool.name, { name: "weekly-review" }))
      .toMatchObject({ status: "denied", output: { code: "not_permitted" } });
  });

  it("uses a page-bound owner action once to create a new skill and its templates", async () => {
    const blank = await projects.createBlankExpertPage();
    const page = await experts.create(blank.id, "Workshop", "Sort materials", "Follow the owner's procedure.");
    const draft = {
      name: "stock-sort", description: "Use when sorting workshop stock.", instructions: "Group the stock by label.",
      templates: [{ name: "inventory.md", content: "# Stock list\n\n- Item:\n" }],
    };
    const settings = await experts.editorSettings(page.id);
    const save = () => experts.addChatSkill(page.id, draft, settings.package_revision);
    const action = { page_id: page.id, name: draft.name };
    expect(createExpertSkillSaveTool(undefined, page.id, save)).toEqual([]);
    expect(createExpertSkillSaveTool(action, "different-page", save)).toEqual([]);
    const [tool] = createExpertSkillSaveTool(action, page.id, save);
    const auth = { permissions: { memory_access: true, tool_access: true, approval_authority: true, administration: true } } as AuthContext;
    const paaAuthContext = { actor: { id: "fixture-owner", type: "owner", status: "active" } } as PaaAuthContext;
    const context = { memoryRoot, auth, correlationId: "new-skill", paaAuthContext };
    const executor = new ToolExecutor([tool]);

    expect(await executor.execute(auth, { ...context, paaAuthContext: undefined }, tool.name, draft)).toMatchObject({ status: "error" });
    expect(await executor.execute(auth, context, tool.name, { ...draft, name: "other-skill" })).toMatchObject({ status: "error" });
    expect((await experts.settings(page.id)).files).toEqual(settings.files);
    const saved = await executor.execute(auth, context, tool.name, draft);
    expect(saved).toMatchObject({
      status: "ok", output: { page_id: page.id, skill_name: draft.name, files: [
        { path: "skills/stock-sort/SKILL.md", content: expect.stringContaining(draft.instructions) },
        { path: "skills/stock-sort/assets/inventory.md", content: draft.templates[0].content },
      ] },
    });
    expect(await executor.execute(auth, context, tool.name, draft)).toMatchObject({ status: "error" });
    const current = await experts.editorSettings(page.id);
    await expect(experts.addChatSkill(page.id, draft, current.package_revision)).rejects.toThrow(/already exists/);
    const skill = path.join(memoryRoot, "plugins", page.expert_instance_id!, "package", "skills/stock-sort/SKILL.md");
    expect((await historyForPath(memoryRoot, skill))[0]?.message).toBe("Add Expert skill stock-sort");
  });

  it("rejects invalid Expert declarations and conflicting package paths", async () => {
    const files = newExpertFiles("test-expert", "Run a fixture", "Use test rules.");
    await expect(writeExpertArchive([...files, { path: "Plugin.json", content: "{}" }])).rejects.toThrow(/duplicate/i);
    await expect(writeExpertArchive([...files, { path: "skills/test-expert/scripts/test.sh", content: "echo test" }]))
      .rejects.toThrow(/scripts/i);
    const invalidManifest = files.map((file) => file.path === "plugin.json"
      ? { ...file, content: file.content.replace('"format_version": 1', '"format_version": 1, "format_version": 2') }
      : file);
    await expect(writeExpertArchive(invalidManifest)).rejects.toThrow(/duplicate keys/i);
  });

  it("restores exact reviewed bytes and rejects a stale restore", async () => {
    const page = await projects.createBlankExpertPage();
    await experts.create(page.id, "Seed", "Help with testing", "Use first wording.");
    const relative = `documents/${page.id}/plan.md`;
    const previous = "# Your Plan\n\n1. First version.\n";
    await writeFile(path.join(memoryRoot, relative), previous);
    await commitMemoryChange(memoryRoot, "Save first plan version");
    const version = (await historyForPath(memoryRoot, path.join(memoryRoot, relative)))[0]!.commit;
    await projects.writeProjectFile(page.id, relative, "# Your Plan\n\n1. Change to undo.\n");
    const tool = expertFileRestoreTool(projects, page.id);
    const input = { path: relative, version };
    const context = { memoryRoot, auth: { permissions: { memory_access: true } } as AuthContext, correlationId: "restore-test" };
    await expect(tool.execute(context, input)).rejects.toThrow(/owner review/);
    await expect(tool.approvalSummary!(input)).resolves.toContain(version);
    await projects.writeProjectFile(page.id, relative, "A newer owner edit.\n");
    await expect(tool.execute(context, input)).rejects.toThrow(/changed during review/);
    expect(await readFile(path.join(memoryRoot, relative), "utf8")).toBe("A newer owner edit.\n");
    await expect(tool.approvalSummary!(input)).resolves.toContain(relative);
    await expect(tool.execute(context, input)).resolves.toEqual({ path: relative, version, restored: true });
    expect(await readFile(path.join(memoryRoot, relative), "utf8")).toBe(previous);
    await expect(tool.approvalSummary!({ path: `documents/${page.id}/AGENT.md`, version })).rejects.toThrow(/protected/);
  });

  it("resumes provisioning with the same IDs and never reseeds a deleted default", async () => {
    const first = new Set<string>();
    await expect(provisionDefaultExperts(memoryRoot, {
      fresh: true,
      provision: async (name) => {
        first.add(name);
        if (name === "career") {
          throw new Error("Interrupted setup");
        }
      },
    })).rejects.toThrow("Interrupted setup");
    expect(first).toEqual(new Set(["finance", "fitness", "career"]));
    const before = await readExpertSetup(memoryRoot);
    expect(before?.status).toBe("in_progress");
    await experts.provisionBundled(bundles, false);
    const after = await readExpertSetup(memoryRoot);
    expect(after).toEqual({ ...before, status: "complete" });
    expect(await readFile(path.join(memoryRoot, "starter/starter.md"), "utf8")).toBe(bundles.starter);
    expect((await projects.listProjects()).projects.filter((page) => page.expert_instance_id).length).toBe(5);
    const removed = after!.defaults.finance.page_id;
    expect(await projects.deleteProject(removed)).toBe(true);
    await experts.provisionBundled(bundles, true);
    expect(await projects.getProject(removed)).toBeNull();
    expect(await readFile(path.join(memoryRoot, EXPERT_SETUP_PATH), "utf8")).toContain('"status": "complete"');
  });

  it("reserves setup before creating the page manifest and provisions all five release ZIPs", async () => {
    const rootDir = path.resolve(".");
    const bundled = await loadBundledExperts(rootDir);
    expect(bundled).not.toBeNull();
    await mkdir(path.join(memoryRoot, "preferences"), { recursive: true });
    await writeFile(path.join(memoryRoot, "preferences/auth-state.json"), JSON.stringify({ mode: "local-owner" }));
    await initializeMemoryLayout(rootDir, memoryRoot, { seedStarterSkills: false });
    const reserved = await readExpertSetup(memoryRoot);
    expect(reserved?.status).toBe("in_progress");
    const safetyRules = path.join(memoryRoot, "safety-rules.md");
    expect(await readFile(safetyRules, "utf8")).toContain("Your safety rules");
    await writeFile(safetyRules, "My own rules.\n");
    expect((await projects.listProjects()).projects.map((page) => page.id)).toEqual(["your-agent"]);

    const { page_id, instance_id } = reserved!.defaults.fitness;
    await projects.createBlankExpertPage(page_id);
    const transactions = path.join(memoryRoot, "preferences/expert-transactions");
    await mkdir(transactions, { recursive: true });
    const unwrittenTransaction = `.${page_id}.json.14b6ce1b-67c0-4921-b1ec-2c9031ecb1aa.tmp`;
    await writeFile(path.join(transactions, unwrittenTransaction), "Interrupted transaction write");
    await writeFile(path.join(transactions, `${page_id}.json`), JSON.stringify({ page_id, instance_id }));
    const interruptedPackage = path.join(memoryRoot, "plugins", instance_id, "package");
    await mkdir(interruptedPackage, { recursive: true });
    await writeFile(path.join(interruptedPackage, "partial.txt"), "Interrupted install");
    const interruptedPage = path.join(memoryRoot, "documents", page_id);
    await mkdir(interruptedPage, { recursive: true });
    await writeFile(path.join(interruptedPage, "spec.md"), "Interrupted document");
    await writeFile(path.join(interruptedPage, ".journal.md.14b6ce1b-67c0-4921-b1ec-2c9031ecb1aa.tmp"), "Interrupted atomic write");
    await experts.recoverInterruptedInstalls();
    expect(await readdir(transactions)).toEqual([]);

    await initializeMemoryLayout(rootDir, memoryRoot, { seedStarterSkills: false });
    expect(await readFile(safetyRules, "utf8")).toBe("My own rules.\n");
    expect(await readExpertSetup(memoryRoot)).toEqual(reserved);
    await Promise.all([experts.provisionBundled(bundled!, false), experts.provisionBundled(bundled!, false)]);
    expect(await readExpertSetup(memoryRoot)).toEqual({ ...reserved, status: "complete" });
    expect((await projects.listProjects()).projects.map((page) => page.name).sort()).toEqual([
      "Career", "Finance", "Fitness", "Relationships", "Start a Business", "Your Agent",
    ]);
    const starter = path.join(memoryRoot, "starter/starter.md");
    expect(await readFile(starter, "utf8")).toBe(bundled!.starter);
    for (const name of DEFAULT_EXPERTS) {
      const identity = reserved!.defaults[name];
      const actual = await experts.settings(identity.page_id);
      expect(actual.record).toMatchObject({ instance_id: identity.instance_id, package_name: name, acquisition_source: "included" });
      const pack = bundled!.packages.get(name)!;
      for (const [file, template] of pack.pageFiles) {
        expect(await readFile(path.join(memoryRoot, "documents", identity.page_id, file), "utf8")).toBe(template);
      }
      const review = await experts.reviewExport(identity.page_id);
      const releaseFile = await readFile(path.join(rootDir, "memory/starter-pack/experts", `${name}.zip`));
      expect(review.archive).toEqual(releaseFile);
    }

    await writeFile(starter, "Owner-edited Starter\n");
    await projects.deleteProject(page_id);
    await initializeMemoryLayout(rootDir, memoryRoot, { seedStarterSkills: false });
    await experts.provisionBundled(bundled!, false);
    expect(await readFile(starter, "utf8")).toBe("Owner-edited Starter\n");
    expect(await projects.getProject(page_id)).toBeNull();
  });

  it("keeps the owner's Starter when a release bundles new guidance", async () => {
    const bundled = (await loadBundledExperts(path.resolve(".")))!;
    await experts.provisionBundled(bundled, false);
    const starter = path.join(memoryRoot, "starter/starter.md");
    const previous = "# BrainDrive Starter\n\n## Start the interview\n\nUse the owner's answers to propose an Expert.\n";

    const customized = previous + "\nOwner-edited Starter guidance\n";
    await writeFile(starter, customized);
    await experts.provisionBundled(bundled, false);
    expect(await experts.starterGuidance()).toBe(customized);

    await writeFile(starter, previous);
    await commitMemoryChange(memoryRoot, "Record previous Starter");
    await experts.provisionBundled(bundled, false);
    expect(await experts.starterGuidance()).toBe(previous);
    expect((await historyForPath(memoryRoot, starter))[0]?.message).toBe("Record previous Starter");
  });

  it("delivers Finance balance and correction checks to new pages while retaining reviewed owner instructions", async () => {
    const bundled = (await loadBundledExperts(path.resolve(".")))!;
    await experts.provisionBundled(bundled, true);
    const { page_id: id } = (await readExpertSetup(memoryRoot))!.defaults.finance;
    const { file } = await experts.chatContext(id);
    expect(file.content).toContain("A paycheck deposit increases savings");
    expect(file.content).toContain("Check every active section of both Goals and Plan");
    expect(file.content).toContain("Read both saved files again");

    const settings = await experts.editorSettings(id);
    const custom = { ...file, content: file.content + "\nUse the owner's preferred currency.\n" };
    const { review_token } = await experts.reviewInstructionEdit(id, settings.instructions_revision, custom);
    await experts.saveFile(id, custom.path, custom.content, review_token);
    await experts.provisionBundled(bundled, false);
    expect((await experts.chatContext(id)).file).toEqual(custom);
  });

  it("rereads corrected Finance milestones in the same turn without changing the starting snapshot", async ({ onTestFinished }) => {
    configureAuditFileSink(memoryRoot);
    onTestFinished(() => disableAuditFileSink());
    const bundled = (await loadBundledExperts(path.resolve(".")))!;
    await experts.provisionBundled(bundled, true);
    const { page_id: id } = (await readExpertSetup(memoryRoot))!.defaults.finance;
    const auth = { permissions: { memory_access: true } } as AuthContext;
    const authService = createLocalPaaAuthService(() => ({
      actor_id: "owner", actor_type: "owner", created_at: new Date().toISOString(),
    }), memoryRoot);
    const paaAuthContext = await authService.authenticate({ authentication_id: "fixture", correlation_id: "finance-correction" });
    const context = { memoryRoot, auth, authService, paaAuthContext, correlationId: "finance-correction" };
    const reader = createExpertContextTool(id, await experts.chatContext(id), () => experts.sharedGuidance());
    const { pageWorkTools } = await import("../memory-tools/file-ops/page-work.js");
    const tools = pageWorkTools();
    const original = "$120 saved toward $600.";
    const action = "Add $40 from pay to reach $160.";
    const history = "## Changelog\n\n- Original goal was $600.";
    const firstPlan = tools.find((tool) => tool.name === "memory_save_first_plan")!;
    await firstPlan.execute(context, {
      page_id: id, starting_point: original, first_action: action,
      goals_edits: [{ find: "**Status:** Not started", replace: `**Status:** Active\n\n${original}` }],
      plan_edits: [
        { find: "**Status:** Not started", replace: `**Status:** Active\n\n${action}` },
        { find: "## Destination", replace: "## Destination\n\nReach $600 in 12 deposits." },
        { find: "## Evidence and checkpoint", replace: "## Evidence and checkpoint\n\nReview at $600." },
        { find: "## Changelog", replace: history },
      ],
    });
    const include = ["goals", "plan"];
    await expect(reader.execute(context, { include })).resolves.toMatchObject({
      files: [{ content: expect.stringContaining(original) }, { content: expect.stringContaining("Review at $600.") }],
    });

    const update = tools.find((tool) => tool.name === "memory_update_page_work")!;
    const correction = { change: "Start at $160 toward $720.", reason: "Owner corrected both amounts." };
    await update.execute(context, {
      path: `documents/${id}/goals.md`, find: original, replace: correction.change, ...correction,
    });
    await update.execute(context, {
      path: `documents/${id}/plan.md`, find: action, replace: "Add $40 from pay to reach $200.", ...correction,
      additional_edits: [
        { find: "Reach $600 in 12 deposits.", replace: "Reach $720 in 14 deposits." },
        { find: "Review at $600.", replace: "Review at $720." },
      ],
    });
    const result = await reader.execute(context, { include }) as { files: { content: string }[] };
    expect(result.files[0]!.content).toContain(correction.change);
    const plan = result.files[1]!.content;
    expect(plan).toContain("Add $40 from pay to reach $200.");
    expect(plan).toContain("Reach $720 in 14 deposits.");
    expect(plan).toContain("Review at $720.");
    expect(plan.split("## Changelog")[0]).not.toContain("$600");
    expect(plan).toContain(history);
    const journal = await readFile(path.join(memoryRoot, "documents", id, "journal.md"), "utf8");
    expect(journal).toContain(`- Entry: ${original}\n- First action: ${action}`);
  });

  it("adds bundled welcomes to existing pages while preserving the owner's files and welcome choices", async () => {
    const bundled = (await loadBundledExperts(path.resolve(".")))!;
    await experts.provisionBundled(bundles, true);
    const setup = (await readExpertSetup(memoryRoot))!;
    const finance = setup.defaults.finance;
    const fitness = setup.defaults.fitness;
    const financeManifest = path.join(memoryRoot, "plugins", finance.instance_id, "package/plugin.json");
    const financeGoals = `documents/${finance.page_id}/spec.md`;
    await rename(path.join(memoryRoot, "documents", finance.page_id, "goals.md"), path.join(memoryRoot, financeGoals));
    const previous = JSON.parse(await readFile(financeManifest, "utf8"));
    previous.description = "My custom Finance description.";
    await experts.saveFile(finance.page_id, "plugin.json", JSON.stringify(previous) + "\n");
    await projects.writeProjectFile(finance.page_id, financeGoals, "My own goals.\n");

    const fitnessFile = (await experts.settings(fitness.page_id)).files.find((file) => file.path === "plugin.json")!;
    const fitnessManifest = JSON.parse(fitnessFile.content);
    const ownerWelcome = { title: "Move a little today", description: "Start with a short walk." };
    fitnessManifest.extensions[EXPERT_WELCOME_EXTENSION] = ownerWelcome;
    await experts.saveFile(fitness.page_id, "plugin.json", JSON.stringify(fitnessManifest));
    await projects.deleteProject(setup.defaults.career.page_id);

    await experts.provisionBundled(bundled, false);
    const updated = JSON.parse(await readFile(financeManifest, "utf8"));
    const expected = bundled.packages.get("finance")!.welcome;
    expect(expected?.title).toBe("Let's get your finances organized");
    expect(updated).toEqual({ ...previous, extensions: { ...previous.extensions, [EXPERT_WELCOME_EXTENSION]: expected } });
    expect(await readFile(path.join(memoryRoot, financeGoals), "utf8")).toBe("My own goals.\n");
    const pages = (await experts.listProjectsWithWelcome()).projects;
    expect(pages.find((page) => page.id === finance.page_id)?.expert_welcome).toEqual({
      title: expected?.title, description: expected?.description,
    });
    expect(pages.find((page) => page.id === fitness.page_id)?.expert_welcome).toEqual(ownerWelcome);
    expect(await projects.getProject(setup.defaults.career.page_id)).toBeNull();

    const previousHistory = await historyForPath(memoryRoot, financeManifest);
    await experts.provisionBundled(bundled, false);
    expect(await historyForPath(memoryRoot, financeManifest)).toEqual(previousHistory);
  });

  it("offers the authored opening question only while Goals and Plan are unstarted", async () => {
    const bundled = (await loadBundledExperts(path.resolve(".")))!;
    await experts.provisionBundled(bundled, true);
    const finance = (await readExpertSetup(memoryRoot))!.defaults.finance;
    const welcome = () => experts.listProjectsWithWelcome().then(({ projects }) =>
      projects.find((page) => page.id === finance.page_id)?.expert_welcome);

    expect((await welcome())?.opening_question).toBe("What would you most like your money to make possible right now?");
    await projects.writeProjectFile(finance.page_id, `documents/${finance.page_id}/plan.md`, "# Your Plan\n\nSave $400.\n");
    expect((await welcome())?.opening_question).toBeUndefined();
  });

  it("fits the first context read for every bundled Expert into a 16K interview budget", async () => {
    const bundled = (await loadBundledExperts(path.resolve(".")))!;
    await initializeMemoryLayout(path.resolve("."), memoryRoot, { seedStarterSkills: false });
    await experts.provisionBundled(bundled, true);
    const { defaults } = (await readExpertSetup(memoryRoot))!;
    await mkdir(path.join(memoryRoot, "me"), { recursive: true });
    await writeFile(path.join(memoryRoot, "me/profile.md"),
      "# Your Profile\n\n" + "The owner prefers to discuss one practical next step at a time.\n".repeat(40));
    const auth = { permissions: { tool_access: true, memory_access: true } } as AuthContext;
    const paaAuthContext = { actor: { id: "fixture-owner", type: "owner", status: "active" } } as PaaAuthContext;
    const messages: GatewayMessage[] = [
      { role: "system", content: buildBootstrapPrompt("2026-12-20") },
      { role: "user", content: "I have a goal and want help choosing a first step." },
    ];
    const promptBudget = 16384 - 4096;
    const include = ["instructions", "root", "page_overlay", "profile", "goals", "plan", "recent_journal"];
    for (const name of DEFAULT_EXPERTS) {
      const { page_id: id } = defaults[name];
      const snapshot = await experts.chatContext(id);
      expect(snapshot.openingQuestion, name).toBeTruthy();
      let resultBudget = 0;
      const tool = createExpertContextTool(id, snapshot, (compact) => experts.sharedGuidance(compact),
        { resultBudget: () => resultBudget, readPageWorkSection: (heading) => experts.pageWorkGuidance(heading) });
      const resolver = createExpertSkillTool(() => experts.settings(id));
      const executor = new ToolExecutor([tool, resolver], { alwaysSend: [tool.name, resolver.name] });
      const beforeTool = estimateMessagesTokens(messages) + estimateContextOverhead(executor.listTools(auth));
      const reservedForToolCall = 768;
      resultBudget = promptBudget - beforeTool - reservedForToolCall;
      const result = await executor.execute(auth, { memoryRoot, auth, paaAuthContext, correlationId: "16k-expert" }, tool.name, { include });
      expect(result, name).toMatchObject({ status: "ok", output: {
        opening_question: snapshot.openingQuestion,
        files: expect.arrayContaining([{ kind: "instructions", path: expect.any(String), content: snapshot.file.content }]),
      } });
      const toolMessage: GatewayMessage = { role: "tool", tool_call_id: "fixture-context", content: JSON.stringify(result) };
      const initialTokens = beforeTool + reservedForToolCall + estimateMessagesTokens([toolMessage]);
      expect(initialTokens, name).toBeLessThanOrEqual(promptBudget);
      const heading = "Save the first plan and starting snapshot together";
      const section = await executor.execute(auth, { memoryRoot, auth, paaAuthContext, correlationId: "16k-expert" },
        tool.name, { include: [], page_work_section: heading });
      expect(section, name).toMatchObject({ status: "ok", output: {
        page_work: { heading, content: expect.stringContaining("memory_save_first_plan") },
      } });
      expect(section.output).not.toHaveProperty("host_guidance");
    }
  });

  it("returns selected Expert files only after tool authorization and loads extra capabilities on demand", async () => {
    const bundled = (await loadBundledExperts(path.resolve(".")))!;
    await experts.provisionBundled(bundled, true);
    const finance = (await readExpertSetup(memoryRoot))!.defaults.finance;
    const snapshot = await experts.chatContext(finance.page_id);
    await mkdir(path.join(memoryRoot, "me"), { recursive: true });
    await writeFile(path.join(memoryRoot, "me/profile.md"), "A synthetic preference.\n");
    const loadGuidance = vi.fn(() => experts.sharedGuidance());
    const tool = createExpertContextTool(finance.page_id, snapshot, loadGuidance);
    const extra = createExpertSkillTool(() => experts.settings(finance.page_id));
    const auth = { permissions: { tool_access: true, memory_access: true } } as AuthContext;
    const paaAuthContext = { actor: { id: "fixture-owner", type: "owner", status: "active" } } as PaaAuthContext;
    const context = { memoryRoot, auth, paaAuthContext, correlationId: "expert-context-test" };
    const executor = new ToolExecutor([tool, extra], { alwaysSend: [tool.name] });
    expect(executor.listTools(auth).map(({ name }) => name)).toEqual([tool.name, "tool_discover"]);
    expect(executor.getTool(extra.name)).toBeUndefined();
    expect(loadGuidance).not.toHaveBeenCalled();
    const revoked = { ...paaAuthContext, actor: { ...paaAuthContext.actor, status: "revoked" as const } };
    expect(await executor.execute(auth, { ...context, paaAuthContext: revoked }, tool.name, { include: ["profile"] }))
      .toMatchObject({ status: "denied", output: { code: "not_permitted" } });
    expect(loadGuidance).not.toHaveBeenCalled();

    const workingFiles = await executor.execute(auth, context, tool.name, { include: ["profile"] });
    expect(workingFiles).toMatchObject({ status: "ok", output: {
      primary_instructions: { path: `plugins/${finance.instance_id}/package/skills/finance/SKILL.md`, content: snapshot.file.content },
      host_guidance: [bundled.skillGuidance, bundled.pageGuidance, bundled.sourceGuidance].join("\n\n"),
      skills: [{ name: "finance-journal" }, { name: "finance-planning" }],
      files: [{ kind: "profile", path: "me/profile.md", content: "A synthetic preference.\n" }],
    } });
    const laterRead = await executor.execute(auth, context, tool.name, { include: ["profile"] });
    expect(laterRead.output).not.toHaveProperty("primary_instructions");
    expect(laterRead.output).not.toHaveProperty("host_guidance");
    expect(laterRead.output).not.toHaveProperty("skills");
    expect(loadGuidance).toHaveBeenCalledTimes(1);

    const result = await executor.execute(auth, context, tool.name, { include: ["instructions", "profile", "page_overlay"] });
    expect(result).toMatchObject({ status: "ok", output: { page_id: finance.page_id, files: [
      { kind: "instructions", path: `plugins/${finance.instance_id}/package/skills/finance/SKILL.md`, content: snapshot.file.content },
      { kind: "profile", path: "me/profile.md", content: "A synthetic preference.\n" },
      { kind: "page_overlay", status: "missing" },
    ] } });
    const journalPath = `documents/${finance.page_id}/journal.md`;
    const journalFile = path.join(memoryRoot, journalPath);
    const template = await readFile(journalFile, "utf8");
    expect(template).toContain(PAGE_JOURNAL_ANCHOR);
    const entries = Array.from({ length: 6 }, (_, index) => `\n## 2026-12-0${6 - index} - Check-in\n\n- Entry: Fixture ${index + 1}.\n`);
    await writeFile(journalFile, template + entries.join(""));
    const withJournal = await executor.execute(auth, context, tool.name, { include: ["recent_journal"] });
    expect(withJournal).toMatchObject({ status: "ok", output: { files: [
      { kind: "recent_journal", path: journalPath, content: expect.stringContaining("Fixture 5."), older_entries_omitted: true },
    ] } });
    expect(JSON.stringify(withJournal)).not.toContain("Fixture 6.");
    const { files: exported } = await readExpertArchive((await experts.reviewExport(finance.page_id)).archive);
    expect(exported.find(({ path }) => path === "skills/finance/assets/journal.md")?.content)
      .not.toContain(PAGE_JOURNAL_ANCHOR);
    expect(exported.every(({ content }) => !/\b(?:memory_\w+|calculate_\w+|tool_discover|show_change_notice)\b|starter\/expert-|Fixture [1-6]\./u.test(content)))
      .toBe(true);
    await writeFile(journalFile, template + "\n## 2026-12-06 - Malformed entry\n");
    expect(await executor.execute(auth, context, tool.name, { include: ["recent_journal"] }))
      .toMatchObject({ status: "ok", output: { files: [{ kind: "recent_journal", path: journalPath, journal_status: "needs_repair" }] } });
    expect(await executor.execute(auth, { ...context, paaAuthContext: revoked }, "tool_discover", { name: extra.name }))
      .toMatchObject({ status: "denied", output: { code: "not_permitted" } });
    expect(executor.getTool(extra.name)).toBeUndefined();
    const restricted = { ...auth, permissions: { ...auth.permissions, memory_access: false } };
    const denied = await executor.execute(restricted, { ...context, auth: restricted }, "tool_discover", { query: "not a tool name" });
    expect(denied).toMatchObject({ status: "ok", output: {
      matches: [], alternatives: [{ name: extra.name, authorization: "not_permitted" }],
    } });
    const miss = await executor.execute(auth, context, "tool_discover", { query: "not a tool name" });
    expect(miss).toMatchObject({ status: "ok", output: {
      matches: [], alternatives: [{ name: extra.name, authorization: "available" }],
    } });
    expect(executor.getTool(extra.name)).toBeUndefined();
    const query = { query: "expert_skill" };
    const blocked = await executor.execute(restricted, { ...context, auth: restricted }, "tool_discover", query);
    expect(blocked).toMatchObject({ status: "ok", output: { matches: [{ name: extra.name, authorization: "not_permitted" }] } });
    expect(blocked.output).not.toHaveProperty("matches.0.load");
    const search = await executor.execute(auth, context, "tool_discover", query);
    expect(search).toMatchObject({ status: "ok", output: {
      matches: [{ name: extra.name, authorization: "available", load: { name: extra.name } }],
    } });
    expect(executor.getTool(extra.name)).toBeUndefined();
    const { load } = (search.output as { matches: [{ load: { name: string } }] }).matches[0];
    expect(await executor.execute(auth, { ...context, paaAuthContext: revoked }, "tool_discover", load))
      .toMatchObject({ status: "denied" });
    expect(executor.getTool(extra.name)).toBeUndefined();
    expect(await executor.execute(auth, context, "tool_discover", load))
      .toEqual({ status: "ok", output: { name: extra.name, status: "loaded" } });
    expect(executor.listTools(auth).map(({ name }) => name)).toEqual([tool.name, extra.name, "tool_discover"]);
  });

  it("does not reserve defaults in existing Memory even if the page manifest needs repair", async () => {
    const rootDir = path.resolve(".");
    await writeFile(path.join(memoryRoot, "AGENT.md"), "Existing owner instructions\n");
    const bundled = await loadBundledExperts(rootDir);
    expect(bundled).not.toBeNull();
    await initializeMemoryLayout(rootDir, memoryRoot, { seedStarterSkills: false });
    await experts.provisionBundled(bundled!, false);
    expect(await readExpertSetup(memoryRoot)).toBeNull();
    expect((await projects.listProjects()).projects.map((page) => page.id)).toEqual(["your-agent"]);
    expect(await readFile(path.join(memoryRoot, "AGENT.md"), "utf8")).toBe("Existing owner instructions\n");
    const skillGuidance = path.join(memoryRoot, EXPERT_SKILL_GUIDANCE_PATH);
    expect(await readFile(skillGuidance, "utf8")).toBe(bundled!.skillGuidance);
    const sourceGuidance = path.join(memoryRoot, EXPERT_SOURCE_GUIDANCE_PATH);
    expect(await experts.sharedGuidance()).toBe([bundled!.skillGuidance, bundled!.pageGuidance, bundled!.sourceGuidance].join("\n\n"));
    const prior = bundled!.skillGuidance.replace(/^## Save a new skill from chat\n[\s\S]*?(?=^If the owner does not name a skill)/mu, "");
    const previous = prior.split(/\r?\n## If a skill needs an unavailable tool/u)[0]!;
    await writeFile(skillGuidance, previous);
    await commitMemoryChange(memoryRoot, "Record previous Expert skill guidance");
    await experts.provisionBundled(bundled!, false);
    expect(await readFile(skillGuidance, "utf8")).toBe(bundled!.skillGuidance);
    expect((await historyForPath(memoryRoot, skillGuidance))[0]?.message).toBe(`Update bundled guidance: ${EXPERT_SKILL_GUIDANCE_PATH}`);
    const previousSource = bundled!.sourceGuidance.replace(/^Keep the owner's current message separate[^\n]+\n\n/mu, "");
    expect(previousSource).not.toBe(bundled!.sourceGuidance);
    await writeFile(sourceGuidance, previousSource);
    await commitMemoryChange(memoryRoot, "Record previous Expert source guidance");
    await experts.provisionBundled(bundled!, false);
    expect(await readFile(sourceGuidance, "utf8")).toBe(bundled!.sourceGuidance);
    expect((await historyForPath(memoryRoot, sourceGuidance))[0]?.message).toBe(`Update bundled guidance: ${EXPERT_SOURCE_GUIDANCE_PATH}`);
    await writeFile(sourceGuidance, "Owner-edited source guidance\n");
    await writeFile(skillGuidance, "Owner-edited skill guidance\n");
    await experts.provisionBundled(bundled!, false);
    expect(await experts.sharedGuidance()).toBe(["Owner-edited skill guidance\n", bundled!.pageGuidance, "Owner-edited source guidance\n"].join("\n\n"));
    expect(await readFile(skillGuidance, "utf8")).toBe("Owner-edited skill guidance\n");
  });

  it("updates the previous bundled Page guidance and preserves customized copies", async () => {
    const bundled = (await loadBundledExperts(path.resolve(".")))!;
    await experts.provisionBundled(bundled, false);
    const pageGuidance = path.join(memoryRoot, EXPERT_PAGE_GUIDANCE_PATH);
    const previousGoalsName = bundled.pageGuidance.replace(
      /^Point the owner to their page[^\n]+/mu,
      "Point the owner to their page in the BrainDrive sidebar, then Your Files, then Goals, Plan or Journal. When the owner asks where the files are actually stored, also give their exact paths relative to Your Memory. Use the current page's actual folder from your workspace context. Its files are `spec.md` for Goals, `plan.md` for Plan, and `journal.md` for Journal. Read saved files before relying on their current content or editing them.",
    );
    const previousAvailabilityGuidance = previousGoalsName.replace(
      /^When saving or changing a timed action[^\n]+\n\n/mu,
      "",
    ).replace(
      "To add a changelog entry under a unique heading, match the heading itself and include it with the new entry in the replacement. Keep earlier entries and template comments. ",
      "",
    );
    expect(previousAvailabilityGuidance).not.toBe(previousGoalsName);
    const previousSnapshotGuidance = previousAvailabilityGuidance.replace(
      /^## Preserve the starting snapshot\n[\s\S]*?(?=^## Keep journal corrections and routing precise)/mu,
      "",
    );
    expect(previousSnapshotGuidance).not.toBe(previousAvailabilityGuidance);
    const previousSaveGuidance = previousSnapshotGuidance
      .replace(/^A handoff follows[^\n]+/mu,
        "Save the starting snapshot yourself before confirming the handoff.")
      .replace(/^For a first plan, the combined[^\n]+/mu,
        "When handing off the first saved plan, add a dated starting snapshot to Your Journal in the same turn. Record the owner's starting point and their first agreed action. Use the journal's insertion anchor and a dated `## YYYY-MM-DD - Title` heading followed by `- Entry:`. Keep existing entries and tell the owner how to start and when to return. Close with the actual page name and the navigation, for example: “Open Fitness in the sidebar, then Your Files, to see Your Goals, Your Plan and Your Journal.”")
      .replace(/^When the owner accepts a reviewed first plan[^\n]+\n\nA calculation,[^\n]+/mu,
        "When the Expert's review and eligibility rules allow a first plan to be saved, use `memory_save_first_plan` with the current page ID, exact edits to Goals and Plan, the owner's starting point, and their first agreed action. This is the first-plan Journal write referenced in the Expert's package. Omit `goals_edits` when approved Goals are already saved and need no changes. For a Goals-only save, continue to use the ordinary page-work tool. If an exact edit fails, read the affected files and retry the combined save. Confirm the snapshot when the result includes `snapshot_saved: true`. If the host lacks the tool, save through its authorized storage and verify the snapshot separately.")
      .replace(/^If the skill requires verification[^\n]+/mu,
        "If the skill requires verification before a plan save, call the appropriate calculator in the acceptance turn, even if the earlier proposal used the same figures. Save from that result and the owner's latest corrections.");
    const previousBundled = previousSaveGuidance
      .replace(/^When the owner starts an interview, goals, or planning conversation,[^\n]+/mu,
        "When the owner starts an interview, goals, or planning conversation, call `memory_read_profile` with no arguments before the first reply. In BrainDrive this is the Profile read referred to in the Expert's instructions. If the host does not offer the tool, read the exact path `me/profile.md` through its Memory file tool. Use relevant facts from the file in that reply and ask only about information that is missing or needs confirmation. Do not ask a broad question the saved Profile already answers. If the read fails, tell the owner when the missing context affects your reply.")
      .replace(/^When `memory_read_expert_context`[\s\S]*?(?=^## Give advice)/mu, "")
      .replace(/^Use unique, non-overlapping verbatim[^\n]+\n\n/mu, "")
      .replace(/^Supply the entry body[^\n]+\n\nIf the owner asks to both update a Plan[^\n]+\n\n/mu, "")
      .replace(/^Before summarizing a Journal[\s\S]*$/mu,
        "Before summarizing a journal, read it with `memory_read_page_journal`. If it reports that the journal needs attention, use `memory_repair_page_journal`. Tell the owner what happened and read the repaired journal again before summarizing. If the original remains unreadable, skip that page's summary and tell the owner where to find the recovery file.\n");
    const previousProfilePolicy = previousBundled.replace(
      /^When the active Expert's instructions require an explicit owner request[^\n]+\n\n/mu,
      "",
    );
    expect(previousProfilePolicy).not.toBe(bundled.pageGuidance);
    const previousFirstPlan = previousProfilePolicy.replace(
      /^## Save the first plan and starting snapshot together\n[\s\S]*?(?=^## Keep journal corrections and routing precise)/mu,
      "",
    );
    expect(previousFirstPlan).not.toBe(previousProfilePolicy);
    const previousProfileRead = previousFirstPlan.replace(
      /^When the owner starts an interview, goals, or planning conversation,[^\n]+/mu,
      "When the owner starts an interview, goals, or planning conversation, call `memory_read` on `me/profile.md` before the first reply. Use relevant facts from the file in that reply and ask only about information that is missing or needs confirmation. Do not ask a broad question the saved Profile already answers. If you cannot read the Profile, say so when it matters.",
    );
    expect(previousProfileRead).not.toBe(previousFirstPlan);
    const previousStock = previousFirstPlan.replace(
      /(?<=^## Record confirmed Profile facts\n\n)[\s\S]*?(?=^## Identify the owner's entry)/mu,
      "When the owner states a new standing preference or reusable constraint, save one concise summary to `me/profile.md` in the same turn, before moving on with the task. Read the Profile first so you can avoid duplicates and leave other entries intact. Keep temporary or one-time details in the current task. When the tool confirms the save, tell the owner what changed in Your Profile. If the tool reports a failure, tell the owner the summary could not be saved.\n\n",
    ).replace(
      /^Use `memory_update_page_work` when revising an existing Goals or Plan\.[\s\S]*?(?=^A clearly identified completed step)/mu,
      "Use `memory_update_page_work` when revising an existing Goals or Plan. Copy a unique passage exactly for `find`, preserve everything outside it, and use the owner's words for `change` and `reason`. The tool commits the edit and its journal entry together. Use that entry as the record of the change. The app draws the saved-change notice from the tool result. Initial document creation follows the interview and planning instructions.\n\n",
    );
    const previousRouting = previousStock.replace(
      /^For a new Journal entry,[\s\S]*?(?=^## Keep Goals and Plan current)/mu,
      "When a journal-worthy update fits a particular page, keep the details relevant to that page and name where it was saved. If the owning page is unclear, make the entire reply a single question naming the possible pages. When both could apply, include “both” as an option in that same question. For example, “Did this affect your work in Career, your walking routine in Fitness, or both?” End the turn there. Wait for the answer before asking for more details or writing to Memory. Use only the existing page journals. The owner's conversation record remains available while they clarify.\n\n",
    );
    const priorProfileGuidance = previousRouting.replace(
      /^## Record confirmed Profile facts\n[\s\S]*?(?=^## Identify the owner's entry)/mu,
      "",
    );
    const previous = priorProfileGuidance.replace(
      /^## Identify the owner's entry before correcting it\n[\s\S]*?(?=^## Find and use the current files)/mu,
      "",
    );
    const earlier = previous.replace(
      /^## Give advice without writing page files\n[\s\S]*?(?=^## Make the route measurable)/mu,
      "",
    );
    expect(earlier).not.toBe(previous);
    expect(previous).not.toBe(bundled.pageGuidance);

    const customized = previousProfilePolicy + "\nOwner-edited Page guidance\n";
    await writeFile(pageGuidance, customized);
    await experts.provisionBundled(bundled, false);
    expect(await readFile(pageGuidance, "utf8")).toBe(customized);

    for (const stock of [
      earlier, previous, priorProfileGuidance, previousRouting, previousStock, previousProfileRead,
      previousFirstPlan, previousProfilePolicy, previousBundled, previousSnapshotGuidance, previousAvailabilityGuidance,
      previousGoalsName,
    ]) {
      await writeFile(pageGuidance, stock);
      await commitMemoryChange(memoryRoot, "Record previous Page guidance");
      await experts.provisionBundled(bundled, false);
      expect(await readFile(pageGuidance, "utf8")).toBe(bundled.pageGuidance);
      expect((await historyForPath(memoryRoot, pageGuidance))[0]?.message).toBe(`Update bundled guidance: ${EXPERT_PAGE_GUIDANCE_PATH}`);
    }
  });

  it("replaces destination setup with imported IDs, edits and deletions", async () => {
    const workspace = await mkdtemp(path.join(os.tmpdir(), "braindrive-expert-migration-"));
    try {
      const destination = path.join(workspace, "destination");
      const homeDir = path.join(workspace, "secrets");
      const secretsPaths = { homeDir, keyPath: path.join(homeDir, "key.json"), vaultPath: path.join(homeDir, "vault.json") };
      const targetProjects = new GatewayProjectService(destination);
      const targetExperts = new GatewayExpertService(destination, targetProjects);
      await targetExperts.provisionBundled(bundles, true);
      const previousDestination = await readExpertSetup(destination);

      const unmarkedMemory = path.join(workspace, "unmarked");
      await mkdir(unmarkedMemory);
      const unmarked = await exportMigrationArchive(unmarkedMemory, { secretsPaths });
      const importOptions = { memoryRoot: destination, secretsPaths, validateMemory: requireExpertSetup };
      await expect(importMigrationArchive(unmarked.archive_path, importOptions)).rejects.toThrow(/no supported Phase 1 Expert setup/);
      expect(await readExpertSetup(destination)).toEqual(previousDestination);

      await experts.provisionBundled(bundles, true);
      const source = (await readExpertSetup(memoryRoot))!;
      const removed = source.defaults.finance.page_id;
      const changed = source.defaults.career.page_id;
      await projects.deleteProject(removed);
      const filePath = `documents/${changed}/plan.md`;
      await projects.writeProjectFile(changed, filePath, "Keep the owner's imported plan.\n");
      const exported = await exportMigrationArchive(memoryRoot, { secretsPaths });
      await importMigrationArchive(exported.archive_path, importOptions);
      await targetExperts.provisionBundled(bundles, false);

      expect(await readExpertSetup(destination)).toEqual(source);
      expect(await targetProjects.getProject(removed)).toBeNull();
      expect(await targetProjects.getProject(previousDestination!.defaults.career.page_id)).toBeNull();
      expect((await targetProjects.getProject(changed))?.expert_instance_id).toBe(source.defaults.career.instance_id);
      expect(await readFile(path.join(destination, filePath), "utf8")).toBe("Keep the owner's imported plan.\n");
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });
});
