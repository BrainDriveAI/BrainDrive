import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";

import { describe, expect, it, vi } from "vitest";

import type { ToolContext } from "../../contracts.js";
import { commitMemoryChange, ensureGitReady, historyForPath } from "../../git.js";
import { configureAuditFileSink, disableAuditFileSink } from "../../logger.js";
import { ToolExecutor } from "../../engine/tool-executor.js";
import { defaultFolderIndexContent, upsertProjectIndexEntryContent } from "../../memory/folder-index.js";
import { PAGE_JOURNAL_ANCHOR } from "../../memory/page-journal.js";
import { ToolExecutionFailure } from "../../tool-error.js";
import { createLocalPaaAuthService } from "../../auth/policy.js";
import { pageWorkTools } from "./page-work.js";
import { fileOpsTools } from "./server.js";

function toolContext(memoryRoot: string): ToolContext {
  return {
    memoryRoot,
    correlationId: "test-correlation",
    auth: {
      actorId: "owner",
      actorType: "owner",
      mode: "local-owner",
      permissions: {
        memory_access: true,
        tool_access: true,
        system_actions: true,
        delegation: true,
        approval_authority: true,
        administration: true,
      },
    },
  };
}

describe("Expert page work", () => {
  it.each([
    { mode: "with fresh Goals", savedGoals: false },
    { mode: "with previously approved Goals", savedGoals: true },
  ])("saves the first Plan and snapshot together $mode, rolls back on failure, and retries safely", async ({ savedGoals }) => {
    const root = await mkdtemp(path.join(tmpdir(), "bd-first-plan-"));
    const page = "10000000-0000-4000-8000-000000000001";
    const instance = "20000000-0000-4000-8000-000000000001";
    const folder = path.join(root, "documents", page);
    const files = ["spec.md", "plan.md", "journal.md"].map((name) => path.join(folder, name));
    const original = [
      savedGoals ? "# Your Goals\n\n**Status:** Active\n\nSave $3,000.\n\nOwner note: keep a car-repair buffer.\n"
        : "# Your Goals\n\n**Status:** Not started\n\nOwner note: keep a car-repair buffer.\n",
      "# Your Plan\n\n**Status:** Not started\n",
      `# Your Journal\n\n${PAGE_JOURNAL_ANCHOR}\n\n## 2025-03-01 - Existing note\n\n- Entry: Keep this entry.\n`,
    ];
    const input = {
      page_id: page,
      ...(savedGoals ? {} : {
        goals_edits: [{ find: "**Status:** Not started", replace: "**Status:** Active\n\nSave $3,000." }],
      }),
      plan_edits: [{ find: "**Status:** Not started", replace: "**Status:** Active\n\nTransfer $400 each month." }],
      starting_point: "The owner has $600 saved.",
      first_action: "Make the first $400 transfer.",
    };
    const tool = pageWorkTools().find(({ name }) => name === "memory_save_first_plan")!;
    try {
      await mkdir(folder, { recursive: true });
      await writeFile(path.join(root, "documents/projects.json"), JSON.stringify([
        { id: page, name: "Finance", expert_instance_id: instance },
      ]));
      for (const [index, file] of files.entries()) await writeFile(file, original[index]!);
      await ensureGitReady(root);
      await commitMemoryChange(root, "Record the first-plan fixtures");
      configureAuditFileSink(root);
      const local = createLocalPaaAuthService(() => ({
        actor_id: "owner", actor_type: "owner", created_at: new Date().toISOString(),
      }), root);
      const authorize = vi.fn(local.authorize);
      const context: ToolContext = {
        ...toolContext(root),
        authService: { ...local, authorize },
        paaAuthContext: await local.authenticate({ authentication_id: "test-auth", correlation_id: "test-correlation" }),
      };
      const readFiles = () => Promise.all(files.map((file) => readFile(file, "utf8")));
      expect(tool.requiresApproval).toBe(true);
      await expect(tool.execute(context, {
        ...input,
        starting_point: "A\nB",
        first_action: "",
      })).rejects.toMatchObject({
        code: "invalid_input",
        message: expect.stringMatching(/starting_point.*single line.*first_action.*single line/),
      });
      await expect(tool.execute(context, { ...input, page_id: "Career" })).rejects.toMatchObject({
        code: "invalid_input",
        message: expect.stringContaining("page_id must be the active Expert page UUID"),
      });
      expect(await readFiles()).toEqual(original);
      authorize.mockImplementation(async (request) => request.resource_id?.endsWith("/journal.md")
        ? { allowed: false, reason: "policy_denied" }
        : local.authorize(request));
      await expect(tool.execute(context, input)).rejects.toMatchObject({ code: "permission_denied" });
      expect(await readFiles()).toEqual(original);
      authorize.mockImplementation(local.authorize);
      await expect(tool.execute(context, {
        ...input,
        plan_edits: [...input.plan_edits, { find: "missing text", replace: "new" }],
      })).rejects.toMatchObject({
        code: "invalid_input",
        message: expect.stringMatching(/Edit 2 to Your Plan.*Reread Your Plan/u),
      });
      expect(await readFiles()).toEqual(original);

      const indexLock = path.join(root, ".git/index.lock");
      await writeFile(indexLock, "", { flag: "wx" });
      await expect(tool.execute(context, input)).rejects.toMatchObject({ code: "execution_failed" });
      await rm(indexLock);
      expect(await readFiles()).toEqual(original);

      await expect(tool.execute(context, input)).resolves.toMatchObject({
        status: "saved", snapshot_saved: true, goals_changed: !savedGoals,
      });
      const [goals, plan, journal] = await readFiles();
      expect(goals).toContain("Owner note: keep a car-repair buffer.");
      expect(goals).toContain("Save $3,000.");
      if (savedGoals) expect(goals).toBe(original[0]);
      expect(plan).toContain("Transfer $400 each month.");
      expect(journal).toContain("- Entry: Keep this entry.");
      expect(journal).toContain(input.starting_point);
      expect(journal).toContain(input.first_action);
      expect(journal?.match(/ - Starting snapshot/g)).toHaveLength(1);
      const histories = await Promise.all(files.map((file) => historyForPath(root, file)));
      expect(histories.map((history) => history.length)).toEqual([savedGoals ? 1 : 2, 2, 2]);
      expect(new Set(histories.slice(savedGoals ? 1 : 0).map((history) => history[0]?.commit)).size).toBe(1);
      await expect(tool.execute(context, input)).resolves.toMatchObject({ status: "already_saved" });
      expect(await readFiles()).toEqual([goals, plan, journal]);
      expect(await Promise.all(files.map((file) => historyForPath(root, file)))).toEqual(histories);
    } finally {
      disableAuditFileSink();
      await rm(root, { recursive: true, force: true });
    }
  });

  it("reads the canonical Profile without guessing a path, using the ordinary Memory authorization", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "bd-profile-read-"));
    const profile = path.join(root, "me/profile.md");
    const content = "# Your Profile\n\n- I prefer a monthly check-in.\n";
    try {
      await mkdir(path.dirname(profile), { recursive: true });
      await writeFile(profile, content);
      const genericRead = fileOpsTools().find(({ name }) => name === "memory_read")!;
      await expect(genericRead.execute(toolContext(root), { path: "profile.md" }))
        .rejects.toMatchObject({ code: "not_found" });
      await writeFile(path.join(root, "profile.md"), "# A separate file\n");

      const tool = pageWorkTools().find(({ name }) => name === "memory_read_profile")!;
      const local = createLocalPaaAuthService(() => ({
        actor_id: "owner", actor_type: "owner", created_at: new Date().toISOString(),
      }), root);
      const authorize = vi.fn(local.authorize);
      const executor = new ToolExecutor([tool], { authService: { ...local, authorize } });
      const context: ToolContext = {
        ...toolContext(root),
        paaAuthContext: await local.authenticate({ authentication_id: "test-auth", correlation_id: "test-correlation" }),
      };
      expect(tool).toMatchObject({ readOnly: true, requiresApproval: false });
      expect(executor.listTools({
        ...context.auth, permissions: { ...context.auth.permissions, memory_access: false },
      })).toEqual([]);
      await expect(executor.execute(context.auth, context, tool.name, {})).resolves.toEqual({
        status: "ok", output: { path: "me/profile.md", content },
      });
      expect(authorize).toHaveBeenCalledWith(expect.objectContaining({
        resource: "tool", resource_id: "memory_read_profile", action: "execute",
      }));
      await expect(executor.execute(context.auth, context, tool.name, { path: "profile.md" }))
        .resolves.toMatchObject({ status: "error", output: { code: "invalid_input" } });

      await rm(profile);
      await expect(executor.execute(context.auth, context, tool.name, {}))
        .resolves.toMatchObject({ status: "error", output: { code: "not_found" } });
      expect(await readFile(path.join(root, "profile.md"), "utf8")).toBe("# A separate file\n");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("appends an authorized Profile fact once and preserves the existing owner text", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "bd-profile-fact-"));
    const profile = path.join(root, "me/profile.md");
    const original = "# Your Profile\n\n- I prefer written instructions.\n";
    const input = { fact: "I have led onboarding workshops." };
    const tool = pageWorkTools().find(({ name }) => name === "memory_append_profile_fact")!;
    try {
      await mkdir(path.dirname(profile), { recursive: true });
      await writeFile(profile, original);
      await ensureGitReady(root);
      await commitMemoryChange(root, "Record baseline Profile");
      configureAuditFileSink(root);
      const local = createLocalPaaAuthService(() => ({ actor_id: "owner", actor_type: "owner", created_at: new Date().toISOString() }), root);
      const authorize = vi.fn(local.authorize).mockResolvedValueOnce({ allowed: false, reason: "policy_denied" });
      const context: ToolContext = { ...toolContext(root), authService: { ...local, authorize },
        paaAuthContext: await local.authenticate({ authentication_id: "test-auth", correlation_id: "test-correlation" }) };

      expect(tool.requiresApproval).toBe(true);
      await expect(tool.execute(context, input)).rejects.toMatchObject({ code: "permission_denied" });
      expect(authorize).toHaveBeenCalledWith(expect.objectContaining({ resource: "memory_file", resource_id: "me/profile.md", action: "write" }));
      await expect(tool.execute(context, { fact: "A fact.\n## New section" })).rejects.toMatchObject({ code: "invalid_input" });
      const lock = path.join(root, ".git/index.lock");
      await writeFile(lock, "held");
      await expect(tool.execute(context, input)).rejects.toThrow(/history/u);
      await rm(lock);
      expect(await readFile(profile, "utf8")).toBe(original);
      await expect(tool.execute(context, input)).resolves.toMatchObject({ status: "saved", fact: input.fact });
      await expect(tool.execute(context, input)).resolves.toMatchObject({ status: "already_present" });
      expect(await readFile(profile, "utf8")).toBe(`${original}\n\n## Additional facts\n\n- ${input.fact}\n`);
      expect(await historyForPath(root, profile)).toHaveLength(2);
    } finally {
      disableAuditFileSink();
      await rm(root, { recursive: true, force: true });
    }
  });

  it("authorizes the named Journal and commits the entry only to that destination", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "bd-journal-destination-"));
    const source = "10000000-0000-4000-8000-000000000001";
    const destination = "10000000-0000-4000-8000-000000000002";
    const instance = "20000000-0000-4000-8000-000000000001";
    const old = `# Your Journal\n\n${PAGE_JOURNAL_ANCHOR}\n\n## 2026-12-01 - Existing entry\n\n- Entry: Checked the shelf.\n`;
    const file = `documents/${destination}/journal.md`;
    const tool = pageWorkTools().find(({ name }) => name === "memory_append_page_journal")!;
    const input = { page_name: "Clay Inventory", entry: "Counted fourteen unpainted pots.\n## Next shelf\nCheck the labels." };
    try {
      for (const id of [source, destination]) {
        await mkdir(path.join(root, "documents", id), { recursive: true });
        await writeFile(path.join(root, "documents", id, "journal.md"), old);
      }
      const manifest = path.join(root, "documents/projects.json");
      const pages = [
        { id: source, name: "Paper Workshop", expert_instance_id: instance },
        { id: destination, name: "Clay Inventory", expert_instance_id: instance },
      ];
      await writeFile(manifest, JSON.stringify(pages));
      await ensureGitReady(root);
      await commitMemoryChange(root, "Record baseline Journals");
      configureAuditFileSink(root);
      const local = createLocalPaaAuthService(() => ({ actor_id: "owner", actor_type: "owner", created_at: new Date().toISOString() }), root);
      const authorize = vi.fn(local.authorize).mockResolvedValueOnce({ allowed: false, reason: "policy_denied" });
      const context: ToolContext = { ...toolContext(root), authService: { ...local, authorize },
        paaAuthContext: await local.authenticate({ authentication_id: "test-auth", correlation_id: "test-correlation" }) };

      await expect(tool.execute(context, input)).rejects.toMatchObject({ code: "permission_denied" });
      expect(await readFile(path.join(root, file), "utf8")).toBe(old);
      expect(authorize).toHaveBeenCalledWith(expect.objectContaining({ resource: "memory_file", resource_id: file, action: "write" }));

      await expect(tool.execute(context, {
        page_name: input.page_name, entry: "## 2026-12-10 - Progress\n\n- Entry: Counted the pots.",
      })).rejects.toMatchObject({ code: "invalid_input" });
      await expect(tool.execute(context, {
        page_name: input.page_name, entry: "- Entry: Four pots are drying.", extend_entry_contains: "Checked the shelf.",
      })).rejects.toMatchObject({ code: "invalid_input" });
      expect(await readFile(path.join(root, file), "utf8")).toBe(old);
      expect(await historyForPath(root, path.join(root, file))).toHaveLength(1);

      const lock = path.join(root, ".git/index.lock");
      await writeFile(lock, "", { flag: "wx" });
      await expect(tool.execute(context, input)).rejects.toThrow(/history/u);
      await rm(lock);
      expect(await readFile(path.join(root, file), "utf8")).toBe(old);
      await expect(tool.execute(context, { ...input, extend_entry_contains: null })).resolves.toMatchObject({ path: file, page_change: {
        page: "Clay Inventory", document: "Your Journal", change: input.entry,
      } });
      expect(await readFile(path.join(root, "documents", source, "journal.md"), "utf8")).toBe(old);
      expect(await readFile(path.join(root, file), "utf8")).toContain("- Entry: Counted fourteen unpainted pots.\n  ## Next shelf\n  Check the labels.");
      expect(await readFile(path.join(root, file), "utf8")).toContain("- Entry: Checked the shelf.");
      expect(await historyForPath(root, path.join(root, file))).toHaveLength(2);

      const beforeExtension = await readFile(path.join(root, file), "utf8");
      const extension = { page_name: input.page_name, entry: "Four pots are drying." };
      await expect(tool.execute(context, { ...extension, extend_entry_contains: "- Entry:" })).rejects.toMatchObject({ code: "invalid_input" });
      await expect(tool.execute(context, { ...extension, extend_entry_contains: "missing text" })).rejects.toMatchObject({ code: "invalid_input" });
      expect(await readFile(path.join(root, file), "utf8")).toBe(beforeExtension);
      const exactExtension = { ...extension, extend_entry_contains: "Counted fourteen unpainted pots." };
      await expect(tool.execute(context, exactExtension)).resolves.toMatchObject({ path: file, page_change: {
        page: input.page_name, document: "Your Journal", change: extension.entry,
      } });
      await expect(tool.execute(context, exactExtension)).resolves.toMatchObject({ path: file, status: "already_present" });
      const after = await readFile(path.join(root, file), "utf8");
      expect(after).toBe(beforeExtension.replace("Check the labels.", "Check the labels.\n\n  Four pots are drying."));
      expect(await historyForPath(root, path.join(root, file))).toHaveLength(3);

      const quietExtension = { ...exactExtension, entry: "The shelf label helped.", show_change_notice: false };
      await expect(tool.execute(context, quietExtension)).resolves.toEqual({ path: file, status: "saved" });
      const afterQuiet = await readFile(path.join(root, file), "utf8");
      expect(afterQuiet).toBe(after.replace("Four pots are drying.", "Four pots are drying.\n\n  The shelf label helped."));
      await expect(tool.execute(context, quietExtension)).resolves.toEqual({ path: file, status: "already_present" });
      expect(await historyForPath(root, path.join(root, file))).toHaveLength(4);

      await writeFile(manifest, JSON.stringify(pages.map((page) => ({ ...page, name: "Clay Inventory" }))));
      await expect(tool.execute(context, input)).rejects.toMatchObject({ code: "invalid_input" });
      expect(await readFile(path.join(root, file), "utf8")).toBe(afterQuiet);
    } finally {
      disableAuditFileSink();
      await rm(root, { recursive: true, force: true });
    }
  });
  it("commits an exact Plan edit and journal entry together, and restores both on a Git failure", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "bd-page-work-"));
    const pageId = "10000000-0000-4000-8000-000000000001";
    const instanceId = "20000000-0000-4000-8000-000000000001";
    const page = `documents/${pageId}`;
    const plan = `${page}/plan.md`;
    const journal = `${page}/journal.md`;
    const original = "# Your Plan\n\n**Last updated:** -\n\nOwner note: keep a free evening.\n\nTarget: four walks.\n\n## Changelog\n\n- Starter template created.\n";
    const history = `# Your Journal\n\n${PAGE_JOURNAL_ANCHOR}\n\n## 2025-03-01 - Baseline\n\n- Entry: Used the walking route.\n`;
    const edit = fileOpsTools().find(({ name }) => name === "memory_update_page_work")!;
    const args = { path: plan, find: "four walks", replace: "three walks", change: "Four walks → three walks", reason: "The owner has three free days" };
    try {
      await mkdir(path.join(root, page), { recursive: true });
      await writeFile(path.join(root, "documents/projects.json"), JSON.stringify([{ id: pageId, name: "Walking", expert_instance_id: instanceId }]));
      await writeFile(path.join(root, plan), original);
      await writeFile(path.join(root, journal), history);
      await ensureGitReady(root);
      await commitMemoryChange(root, "Seed Expert page work");
      await writeFile(path.join(root, ".git/index.lock"), "held");
      await expect(edit.execute(toolContext(root), args)).rejects.toThrow(/could not be saved/u);
      expect(await readFile(path.join(root, plan), "utf8")).toBe(original);
      expect(await readFile(path.join(root, journal), "utf8")).toBe(history);
      await rm(path.join(root, ".git/index.lock"));
      const additional_edits = [
        { find: "**Last updated:** -", replace: "**Last updated:** 2026-12-05" },
        { find: "## Changelog\n\n", replace: "## Changelog\n\n- 2026-12-05: Adjusted the walk target.\n" },
      ];
      await expect(edit.execute(toolContext(root), {
        ...args, additional_edits: [additional_edits[0], { find: "Target: four walks.", replace: "Target: five walks." }],
      })).rejects.toThrow(/overlap/u);
      await expect(edit.execute(toolContext(root), {
        ...args, additional_edits: [{ find: "**Last updated:** 2026-12-01", replace: "**Last updated:** 2026-12-05" }],
      })).rejects.toThrow(/exactly one passage/u);
      expect(await readFile(path.join(root, plan), "utf8")).toBe(original);
      expect(await readFile(path.join(root, journal), "utf8")).toBe(history);
      await expect(edit.execute(toolContext(root), { ...args, additional_edits })).resolves.toMatchObject({
        page_change: { page: "Walking", document: "Your Plan", change: args.change }, journal_path: journal,
      });
      expect(await readFile(path.join(root, plan), "utf8")).toBe(additional_edits.reduce(
        (content, { find, replace }) => content.replace(find, replace), original.replace(args.find, args.replace),
      ));
      const newJournal = await readFile(path.join(root, journal), "utf8");
      expect(newJournal).toContain(`- Change: ${args.change}\n    Reason: ${args.reason}`);
      expect(newJournal).toContain(history.slice(history.indexOf("## 2025")));
      const [planVersion] = await historyForPath(root, path.join(root, plan));
      const [journalVersion] = await historyForPath(root, path.join(root, journal));
      expect(planVersion.commit).toBe(journalVersion.commit);
      expect(await readFile(path.join(root, "me/pages.md"), "utf8")).toContain("Plan: filled. Journal: filled.");
      await expect(edit.execute(toolContext(root), args)).rejects.toThrow(/exactly one passage/u);
      expect(await readFile(path.join(root, journal), "utf8")).toBe(newJournal);
      await expect(edit.execute(toolContext(root), {
        path: plan, find: "three walks", replace: "two walks", change: "Corrected the reported walks", reason: "The owner said two",
        journal_correction: { entry_contains: "Your Plan updated", find: "three free days", replace: "two free days" },
      })).resolves.toMatchObject({ journal_path: journal, journal_update: "corrected_entry" });
      expect(await readFile(path.join(root, journal), "utf8")).toBe(newJournal.replaceAll("three free days", "two free days"));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("preserves dated history during work edits and permits a separate exact correction to history", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "bd-page-history-"));
    const id = "10000000-0000-4000-8000-000000000001";
    const folder = `documents/${id}`;
    const file = `${folder}/goals.md`;
    const journal = `${folder}/journal.md`;
    const earlier = "- 2026-12-22: Agreed to two walks.";
    const today = "- 2026-12-23: Agreed to three walks.";
    const original = `# Your Goals\n\nWalk twice.\n\n## Changelog\n\n${earlier}\n\n## Notes\n\nKeep Friday free.\n`;
    const history = `# Your Journal\n\n${PAGE_JOURNAL_ANCHOR}\n`;
    const edit = fileOpsTools().find(({ name }) => name === "memory_update_page_work")!;
    const change = { path: file, change: "Adjust walks.", reason: "The owner changed the schedule." };
    const update = { ...change, find: "Walk twice.", replace: "Walk three times." };
    try {
      await mkdir(path.join(root, folder), { recursive: true });
      await writeFile(path.join(root, "documents/projects.json"), JSON.stringify([{ id, name: "Walking", expert_instance_id: id }]));
      await writeFile(path.join(root, file), original);
      await writeFile(path.join(root, journal), history);
      await ensureGitReady(root);
      await commitMemoryChange(root, "Seed walking history");
      await expect(edit.execute(toolContext(root), {
        ...update, additional_edits: [{ find: earlier, replace: earlier }],
      })).rejects.toThrow(/change its wording/u);
      await expect(edit.execute(toolContext(root), {
        ...update, additional_edits: [{ find: "two walks", replace: "three walks" }],
      })).rejects.toThrow(/Keep earlier Changelog/u);
      expect(await readFile(path.join(root, file), "utf8")).toBe(original);
      expect(await readFile(path.join(root, journal), "utf8")).toBe(history);

      const appended = earlier + "\n" + today;
      await edit.execute(toolContext(root), { ...update, additional_edits: [{ find: earlier, replace: appended }] });
      const expected = original.replace(update.find, update.replace).replace(earlier, appended);
      expect(await readFile(path.join(root, file), "utf8")).toBe(expected);
      const corrected = "- 2026-12-21: Agreed to two walks.";
      await edit.execute(toolContext(root), {
        ...change, find: earlier, replace: corrected, change: "Correct the original date.", reason: "Owner clarified the date.",
      });
      expect(await readFile(path.join(root, file), "utf8")).toBe(expected.replace(earlier, corrected));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it.each(["goals.md", "plan.md"])("requires review of partially replaced amounts in active %s before journaling", async (name) => {
    const root = await mkdtemp(path.join(tmpdir(), "bd-page-amount-"));
    const id = "10000000-0000-4000-8000-000000000001";
    const folder = `documents/${id}`;
    const file = `${folder}/${name}`;
    const journal = `${folder}/journal.md`;
    const history = `# Your Journal\n\n${PAGE_JOURNAL_ANCHOR}\n`;
    const original = "Target $600. Start $120. First $160. Confirm $160.\nReserve $120. Other $6000.\n" +
      "## Changelog\n- 2026-12-22: Target $600.\n## Review\nStop at $600.\n";
    const edit = fileOpsTools().find(({ name }) => name === "memory_update_page_work")!;
    const update = { path: file, find: "Target $600. Start $120. First $160. Confirm $160.", replace: "Target $720. Start $160. First $200.",
      change: "Update savings.", reason: "Owner corrected both amounts." };
    try {
      await mkdir(path.join(root, folder), { recursive: true });
      await writeFile(path.join(root, "documents/projects.json"), JSON.stringify([{ id, name: "Finance", expert_instance_id: id }]));
      await writeFile(path.join(root, file), original);
      await writeFile(path.join(root, journal), history);
      await ensureGitReady(root);
      await commitMemoryChange(root, "Seed savings plan");
      const stale = { ...toolContext(root), pageSaveProgress: { pageId: id, readFile: { path: file, content: original + "Changed." } } };
      const partial = edit.execute(stale, update);
      await expect(partial).rejects.toMatchObject({ details: undefined });
      await expect(partial).rejects.toThrow(/line 2, line 6 \(section 2, nonblank line 1\)/u);
      await expect(partial).rejects.not.toThrow(/\$|Reserve|Stop at/u);
      expect(await readFile(path.join(root, file), "utf8")).toBe(original);
      expect(await readFile(path.join(root, journal), "utf8")).toBe(history);

      const complete = { ...update, additional_edits: [{ find: "Stop at $600.", replace: "Stop at $720." }] };
      await expect(edit.execute(toolContext(root), complete)).rejects.toThrow(/line 2 of/u);
      await expect(edit.execute(toolContext(root), { ...complete, reviewed_lines: ["$120"] })).rejects.toThrow(/line 2 of/u);
      const unchanged = { find: "Other $6000.", replace: "Other $6000." };
      await expect(edit.execute(toolContext(root), { ...update, ...unchanged })).rejects.toThrow(/change its wording/u);
      const reserve = "Reserve $120. Other $6000.";
      await expect(edit.execute(toolContext(root), {
        ...complete, additional_edits: [...complete.additional_edits, unchanged],
      })).rejects.toThrow(/line 2 of/u);
      await edit.execute(toolContext(root), name === "plan.md"
        ? { ...complete, additional_edits: [...complete.additional_edits, { find: reserve, replace: reserve }] }
        : { ...complete, reviewed_lines: [reserve], additional_edits: [...complete.additional_edits, unchanged] });
      expect(await readFile(path.join(root, file), "utf8")).toBe(
        original.replace(update.find, update.replace).replace("Stop at $600.", "Stop at $720."));
      expect((await readFile(path.join(root, journal), "utf8")).match(/ - Your .* updated/g)).toHaveLength(1);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it.each([
    { scenario: "a balance correction on an existing page", balanceCorrection: true, spendingChange: false, fresh: false },
    { scenario: "a new spending decision on an existing page", balanceCorrection: false, spendingChange: true, fresh: false },
    { scenario: "both changes on an existing page", balanceCorrection: true, spendingChange: true, fresh: false },
    { scenario: "both changes after the first plan on a new page", balanceCorrection: true, spendingChange: true, fresh: true },
  ])("keeps the Finance starting snapshot visible after $scenario", async ({ balanceCorrection, spendingChange, fresh }) => {
    const root = await mkdtemp(path.join(tmpdir(), "bd-finance-history-"));
    const pageId = "10000000-0000-4000-8000-000000000001";
    const page = `documents/${pageId}`;
    const goals = `${page}/spec.md`;
    const plan = `${page}/plan.md`;
    const journal = `${page}/journal.md`;
    const header = `# Your Journal\n\n${PAGE_JOURNAL_ANCHOR}\n`;
    const startingBalance = "Savings: $7,200";
    const firstAction = "Cut monthly extras by $500. Keep $250 for takeout, $150 for shopping and $100 for subscriptions.";
    const startingPlan = `${startingBalance}. ${firstAction} Monthly margin: $700.`;
    const earlierEntry = "## 2025-03-01 - Check-in\n\n- Entry: Keep the existing spending records.\n";
    const startingSnapshot = `## 2025-03-02 - Starting snapshot\n\n- Entry: ${startingPlan}\n- First action: ${firstAction}\n`;
    const balance = balanceCorrection ? "Savings: $5,400" : startingBalance;
    const spending = spendingChange ? "Cut monthly extras by $350. Keep $400 for takeout, $150 for shopping and $100 for subscriptions." : firstAction;
    const currentPlan = `${balance}. ${spending} Monthly margin: ${spendingChange ? "$550" : "$700"}.`;
    const goalsText = `${startingBalance}. Cut monthly extras by $500.`;
    const currentGoals = `${balance}. Cut monthly extras by ${spendingChange ? "$350" : "$500"}.`;
    const reason = [
      ...(balanceCorrection ? ["Corrected starting savings from $7,200 to $5,400."] : []),
      ...(spendingChange ? ["Chose a $350 cut after the original $500 decision."] : []),
    ].join(" ");
    const tools = fileOpsTools();
    const update = tools.find(({ name }) => name === "memory_update_page_work")!;
    const read = tools.find(({ name }) => name === "memory_read_page_journal")!;
    try {
      await mkdir(path.join(root, page), { recursive: true });
      await writeFile(path.join(root, "documents/projects.json"), JSON.stringify([{ id: pageId, name: "Finance", expert_instance_id: pageId }]));
      await writeFile(path.join(root, goals), fresh ? "# Your Goals\n" : goalsText);
      await writeFile(path.join(root, plan), fresh ? "# Your Plan\n" : startingPlan);
      await writeFile(path.join(root, journal), fresh ? header : `${header}\n${startingSnapshot}\n${earlierEntry}`);
      await ensureGitReady(root);
      await commitMemoryChange(root, "Record Finance before the update");

      if (fresh) {
        configureAuditFileSink(root);
        const authService = createLocalPaaAuthService(() => ({ actor_id: "owner", actor_type: "owner", created_at: new Date().toISOString() }), root);
        const paaAuthContext = await authService.authenticate({ authentication_id: "test-auth", correlation_id: "test-correlation" });
        const save = tools.find(({ name }) => name === "memory_save_first_plan")!;
        await expect(save.execute({ ...toolContext(root), authService, paaAuthContext }, {
          page_id: pageId, goals_edits: [{ find: "# Your Goals\n", replace: goalsText }],
          plan_edits: [{ find: "# Your Plan\n", replace: startingPlan }], starting_point: startingPlan, first_action: firstAction,
        })).resolves.toMatchObject({ status: "saved", snapshot_saved: true });
      }
      const before = await readFile(path.join(root, journal), "utf8");
      const originalEntries = before.slice(before.indexOf("## "));
      const journalCorrection = {
        entry_contains: " - Starting snapshot", find: startingPlan, replace: currentPlan,
      };
      const goalsUpdate = { path: goals, find: goalsText, replace: currentGoals, change: currentGoals, reason };
      const planUpdate = { path: plan, find: startingPlan, replace: currentPlan, change: currentPlan, reason };
      await update.execute(toolContext(root), goalsUpdate);
      // Older guidance can still send an in-place correction that targets the starting snapshot.
      const result = await update.execute(toolContext(root), {
        ...planUpdate, journal_correction: journalCorrection,
      });
      expect(await readFile(path.join(root, goals), "utf8")).toBe(currentGoals);
      expect(await readFile(path.join(root, plan), "utf8")).toBe(currentPlan);

      const saved = await readFile(path.join(root, journal), "utf8");
      expect(saved.endsWith(originalEntries)).toBe(true);
      const added = saved.slice(header.length, -originalEntries.length);
      expect(added).toContain(` - Your Plan updated\n\n- Context: plan.md\n- Entry: ${reason}`);
      expect(added).toContain(`- Change: ${currentPlan}`);
      expect(added).toContain(" - Your Goals updated");
      expect(result).toMatchObject({ journal_path: journal, journal_update: "dated_change" });
      await expect(read.execute(toolContext(root), { path: journal })).resolves.toMatchObject({ content: saved });
      await expect(update.execute(toolContext(root), planUpdate)).rejects.toThrow(/exactly one passage/u);
      expect(await readFile(path.join(root, journal), "utf8")).toBe(saved);
    } finally {
      disableAuditFileSink();
      await rm(root, { recursive: true, force: true });
    }
  });

  it("preserves the starting snapshot when editing, replacing or extending through Journal tools", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "bd-journal-snapshot-"));
    const pageId = "10000000-0000-4000-8000-000000000001";
    const page = `documents/${pageId}`;
    const journal = `${page}/journal.md`;
    const before = [
      "# Your Journal", "", PAGE_JOURNAL_ANCHOR, "",
      "## 2025-03-02 - Check-in", "", "- Entry: Made one deposit.", "",
      "## 2025-03-01 - Starting snapshot", "", "- Entry: Savings are $7,200.", "- First action: Track spending.", "",
    ].join("\r\n");
    const tools = fileOpsTools();
    const edit = tools.find(({ name }) => name === "memory_edit")!;
    const write = tools.find(({ name }) => name === "memory_write")!;
    const append = tools.find(({ name }) => name === "memory_append_page_journal")!;
    try {
      await mkdir(path.join(root, page), { recursive: true });
      await writeFile(path.join(root, "documents/projects.json"), JSON.stringify([{ id: pageId, name: "Finance", expert_instance_id: pageId }]));
      await writeFile(path.join(root, journal), before);
      await ensureGitReady(root);
      await commitMemoryChange(root, "Record the original starting snapshot");
      configureAuditFileSink(root);
      const authService = createLocalPaaAuthService(() => ({ actor_id: "owner", actor_type: "owner", created_at: new Date().toISOString() }), root);
      const paaAuthContext = await authService.authenticate({ authentication_id: "test-auth", correlation_id: "test-correlation" });
      const context = { ...toolContext(root), authService, paaAuthContext };
      const followUp = { page_name: "Finance", entry: "Corrected starting savings to $5,400.", show_change_notice: false };
      const rejected = { code: "invalid_input", message: expect.stringContaining("Add a separate dated Journal entry") };
      await expect(edit.execute(context, { path: journal, find: "Savings are $7,200", replace: "Savings are $5,400" })).rejects.toMatchObject(rejected);
      await expect(write.execute(context, { path: journal, content: before.replace("$7,200", "$5,400") })).rejects.toMatchObject(rejected);
      await expect(append.execute(context, { ...followUp, extend_entry_contains: "Starting snapshot" })).rejects.toMatchObject(rejected);
      expect(await readFile(path.join(root, journal), "utf8")).toBe(before);
      expect(await historyForPath(root, path.join(root, journal))).toHaveLength(1);

      await expect(edit.execute(context, { path: journal, find: "Made one deposit", replace: "Made two deposits" })).resolves.toMatchObject({ updated: true });
      await expect(append.execute(context, { ...followUp, extend_entry_contains: null })).resolves.toMatchObject({ status: "saved" });
      const saved = await readFile(path.join(root, journal), "utf8");
      expect(saved).toContain(` - Check-in\r\n\r\n- Entry: ${followUp.entry}`);
      expect(saved.endsWith(before.slice(before.indexOf("## ")).replace("Made one deposit", "Made two deposits"))).toBe(true);
    } finally {
      disableAuditFileSink();
      await rm(root, { recursive: true, force: true });
    }
  });

  it("can read the newest complete journal entries without changing the saved history", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "bd-recent-page-journal-"));
    const pageId = "10000000-0000-4000-8000-000000000004";
    const page = `documents/${pageId}`;
    const journal = `${page}/journal.md`;
    const prefix = `# Your Journal\r\n\r\n${PAGE_JOURNAL_ANCHOR}\r\n\r\n`;
    const newest = "## 2025-03-02 - Check-in\r\n\r\n- Entry: Two walks.\r\n  One was in the rain.\r\n\r\n";
    const older = "## 2025-03-01 - Baseline\r\n\r\n- Entry: One walk.\r\n";
    const read = pageWorkTools().find(({ name }) => name === "memory_read_page_journal")!;
    try {
      await mkdir(path.join(root, page), { recursive: true });
      await writeFile(path.join(root, "documents/projects.json"), JSON.stringify([{ id: pageId, name: "Walking", expert_instance_id: pageId }]));
      await writeFile(path.join(root, journal), prefix + newest + older);
      await expect(read.execute(toolContext(root), { path: journal, recent_entries: 1 })).resolves.toMatchObject({
        content: prefix + newest, older_entries_omitted: true,
      });
      await expect(read.execute(toolContext(root), { path: journal, recent_entries: 2 })).resolves.toMatchObject({
        content: prefix + newest + older, older_entries_omitted: false,
      });
      await expect(read.execute(toolContext(root), { path: journal })).resolves.toEqual({
        path: path.join(root, journal), content: prefix + newest + older, older_entries_omitted: false,
      });
      const wide = prefix + newest.replace("Two walks.", "details 🧾 ".repeat(750)) + older;
      await writeFile(path.join(root, journal), wide);
      const firstPage = await read.execute(toolContext(root), { path: journal }) as {
        content: string; next_page: Record<string, number>;
      };
      expect(Buffer.byteLength(firstPage.content, "utf8")).toBeLessThanOrEqual(6_000);
      expect(firstPage.content).not.toContain("�");
      expect(firstPage.next_page.text_offset).toBeGreaterThan(0);
      const next = await read.execute(toolContext(root), { path: journal, ...firstPage.next_page }) as { content: string };
      expect(wide.startsWith(firstPage.content + next.content)).toBe(true);
      expect(await readFile(path.join(root, journal), "utf8")).toBe(wide);
      await writeFile(path.join(root, journal), prefix + newest + older);
      await expect(read.execute(toolContext(root), { path: journal, recent_entries: 0 })).rejects.toMatchObject({
        code: "invalid_input",
      });
      expect(await readFile(path.join(root, journal), "utf8")).toBe(prefix + newest + older);

      await writeFile(path.join(root, journal), prefix + newest + "## 2025-03-01 - Damaged older entry\r\n");
      await expect(read.execute(toolContext(root), { path: journal, recent_entries: 1 })).resolves.toMatchObject({
        journal_status: "needs_repair",
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("withholds an invalid journal from the model until an authorized repair preserves the original wording", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "bd-page-journal-"));
    const pageId = "10000000-0000-4000-8000-000000000002";
    const page = `documents/${pageId}`;
    const journal = `${page}/journal.md`;
    const original = "# Your Journal\n\n## 2025-03-01 - Baseline\n\nThe owner's original walking note.\n";
    const tools = fileOpsTools();
    const read = tools.find(({ name }) => name === "memory_read")!;
    const repair = tools.find(({ name }) => name === "memory_repair_page_journal")!;
    try {
      await mkdir(path.join(root, page), { recursive: true });
      await writeFile(path.join(root, "documents/projects.json"), JSON.stringify([{ id: pageId, name: "Walking", expert_instance_id: pageId }]));
      await writeFile(path.join(root, journal), original);
      await ensureGitReady(root);
      await expect(read.execute(toolContext(root), { path: journal })).resolves.toMatchObject({ journal_status: "needs_repair" });
      expect(await readFile(path.join(root, journal), "utf8")).toBe(original);
      await expect(repair.execute(toolContext(root), { path: journal })).resolves.toMatchObject({ status: "repaired" });
      expect(await read.execute(toolContext(root), { path: journal })).toMatchObject({ content: expect.stringContaining("The owner's original walking note.") });
      const repaired = await readFile(path.join(root, journal), "utf8");
      expect(repaired.indexOf(PAGE_JOURNAL_ANCHOR)).toBeLessThan(repaired.indexOf("## 2025"));
      expect(repaired).toContain("- Entry:");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("saves a pending check-in in recovery without changing the unreadable Journal", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "bd-journal-pending-recovery-"));
    const pageId = "10000000-0000-4000-8000-000000000002";
    const journal = `documents/${pageId}/journal.md`;
    const unreadable = Buffer.from([0xff, 0x00, 0x61]);
    const repair = pageWorkTools().find(({ name }) => name === "memory_repair_page_journal")!;
    const args = { path: journal, pending_entry: "Set aside $80 for registration." };
    try {
      await mkdir(path.dirname(path.join(root, journal)), { recursive: true });
      await writeFile(path.join(root, "documents/projects.json"), JSON.stringify([{ id: pageId, name: "Finance", expert_instance_id: pageId }]));
      await writeFile(path.join(root, journal), unreadable);
      await ensureGitReady(root);
      await commitMemoryChange(root, "Record unreadable Journal fixture");
      configureAuditFileSink(root);
      const local = createLocalPaaAuthService(() => ({ actor_id: "owner", actor_type: "owner", created_at: new Date().toISOString() }), root);
      const authorize = vi.fn(local.authorize);
      const context: ToolContext = { ...toolContext(root), authService: { ...local, authorize },
        localDate: "2026-12-16",
        paaAuthContext: await local.authenticate({ authentication_id: "test-auth", correlation_id: "test-correlation" }) };

      await expect(repair.execute(toolContext(root), args)).rejects.toMatchObject({ code: "permission_denied" });
      authorize.mockImplementationOnce(local.authorize).mockResolvedValueOnce({ allowed: false, reason: "policy_denied" });
      await expect(repair.execute(context, args)).rejects.toMatchObject({ code: "permission_denied" });
      const result = await repair.execute(context, args) as { recovery_path: string };
      expect(result).toMatchObject({ status: "unreadable", pending_entry_saved: true });
      expect(authorize).toHaveBeenCalledWith(expect.objectContaining({ resource_id: result.recovery_path, action: "write" }));
      const recovered = path.join(root, result.recovery_path);
      expect(await readFile(recovered, "utf8")).toContain("## 2026-12-16 - Check-in\n\n- Entry: Set aside $80 for registration.");
      await expect(repair.execute(context, args)).resolves.toEqual(result);
      expect(await historyForPath(root, recovered)).toHaveLength(1);
      expect(await readFile(path.join(root, journal))).toEqual(unreadable);
    } finally {
      disableAuditFileSink();
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("file ops memory_delete", () => {
  it("does not report success for a missing path", async () => {
    const memoryRoot = await mkdtemp(path.join(tmpdir(), "bd-file-ops-"));
    const deleteTool = fileOpsTools().find((tool) => tool.name === "memory_delete");

    await expect(
      deleteTool?.execute(toolContext(memoryRoot), { path: "documents/missing.md" })
    ).rejects.toBeInstanceOf(ToolExecutionFailure);
  });

  it("removes a deleted project document from index.md", async () => {
    const memoryRoot = await mkdtemp(path.join(tmpdir(), "bd-file-ops-index-"));
    const deleteTool = fileOpsTools().find((tool) => tool.name === "memory_delete");

    try {
      await mkdir(path.join(memoryRoot, "documents", "finance"), { recursive: true });
      await writeFile(path.join(memoryRoot, "documents", "finance", "statement.md"), "# Statement\n", "utf8");
      await writeFile(
        path.join(memoryRoot, "documents", "finance", "index.md"),
        upsertProjectIndexEntryContent(defaultFolderIndexContent(), {
          fileName: "statement.md",
          type: "Bank statement",
          summary: "Checking account statement.",
          readWhen: "User asks about balances.",
          importedAt: "2026-05-14T16:00:00.000Z",
        }),
        "utf8"
      );
      await ensureGitReady(memoryRoot);

      await deleteTool?.execute(toolContext(memoryRoot), { path: "documents/finance/statement.md" });

      const index = await readFile(path.join(memoryRoot, "documents", "finance", "index.md"), "utf8");
      expect(index).not.toContain("`statement.md`");
      expect(index).toContain("_No supporting documents yet._");
    } finally {
      await rm(memoryRoot, { recursive: true, force: true });
    }
  });

  it("removes a deleted nested project document from index.md", async () => {
    const memoryRoot = await mkdtemp(path.join(tmpdir(), "bd-file-ops-nested-index-"));
    const deleteTool = fileOpsTools().find((tool) => tool.name === "memory_delete");

    try {
      await mkdir(path.join(memoryRoot, "documents", "finance", "statements"), { recursive: true });
      await writeFile(
        path.join(memoryRoot, "documents", "finance", "statements", "2026-05-capital-one.md"),
        "# Statement\n",
        "utf8"
      );
      await writeFile(
        path.join(memoryRoot, "documents", "finance", "index.md"),
        upsertProjectIndexEntryContent(defaultFolderIndexContent(), {
          fileName: "statements/2026-05-capital-one.md",
          type: "Credit card statement",
          summary: "Capital One credit card statement for May 2026.",
          readWhen: "User asks about May 2026 Capital One spending.",
          importedAt: "2026-05-14T16:00:00.000Z",
        }),
        "utf8"
      );
      await ensureGitReady(memoryRoot);

      await deleteTool?.execute(toolContext(memoryRoot), {
        path: "documents/finance/statements/2026-05-capital-one.md",
      });

      const index = await readFile(path.join(memoryRoot, "documents", "finance", "index.md"), "utf8");
      expect(index).not.toContain("`statements/2026-05-capital-one.md`");
      expect(index).toContain("_No supporting documents yet._");
    } finally {
      await rm(memoryRoot, { recursive: true, force: true });
    }
  });

  it("does not rewrite index.md when deleting a core project file", async () => {
    const memoryRoot = await mkdtemp(path.join(tmpdir(), "bd-file-ops-core-"));
    const deleteTool = fileOpsTools().find((tool) => tool.name === "memory_delete");

    try {
      await mkdir(path.join(memoryRoot, "documents", "finance"), { recursive: true });
      await writeFile(path.join(memoryRoot, "documents", "finance", "spec.md"), "# Spec\n", "utf8");
      await writeFile(path.join(memoryRoot, "documents", "finance", "index.md"), defaultFolderIndexContent(), "utf8");
      await ensureGitReady(memoryRoot);

      await deleteTool?.execute(toolContext(memoryRoot), { path: "documents/finance/spec.md" });

      const index = await readFile(path.join(memoryRoot, "documents", "finance", "index.md"), "utf8");
      expect(index).toBe(defaultFolderIndexContent());
    } finally {
      await rm(memoryRoot, { recursive: true, force: true });
    }
  });
});

describe("file ops memory_read", () => {
  it("reports that a missing-file read leaves Memory files unchanged", async () => {
    const memoryRoot = await mkdtemp(path.join(tmpdir(), "bd-file-ops-read-missing-"));
    const readTool = fileOpsTools().find((tool) => tool.name === "memory_read")!;
    const existing = path.join(memoryRoot, "existing.md");

    try {
      await writeFile(existing, "Owner work\n");

      await expect(readTool.execute(toolContext(memoryRoot), { path: "missing.md" })).rejects.toMatchObject({
        code: "not_found",
        message: "The requested file could not be found. This read did not change any files.",
        recoverable: true,
      });
      await expect(readFile(existing, "utf8")).resolves.toBe("Owner work\n");
      await expect(readFile(path.join(memoryRoot, "missing.md"))).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await rm(memoryRoot, { recursive: true, force: true });
    }
  });

  it("returns a recoverable directory error instead of treating a directory as a file", async () => {
    const memoryRoot = await mkdtemp(path.join(tmpdir(), "bd-file-ops-read-directory-"));
    const readTool = fileOpsTools().find((tool) => tool.name === "memory_read");

    try {
      await mkdir(path.join(memoryRoot, "current-conversation"), { recursive: true });

      await expect(readTool?.execute(toolContext(memoryRoot), { path: "current-conversation" })).rejects.toMatchObject({
        code: "invalid_input",
        message: "Requested path is a directory; use memory_list to inspect it",
        recoverable: true,
      });
    } finally {
      await rm(memoryRoot, { recursive: true, force: true });
    }
  });
});

describe("file ops memory_edit", () => {
  it("edits a uniquely matching target", async () => {
    const memoryRoot = await mkdtemp(path.join(tmpdir(), "bd-file-ops-edit-"));
    const editTool = fileOpsTools().find((tool) => tool.name === "memory_edit");

    try {
      await mkdir(path.join(memoryRoot, "documents", "fitness"), { recursive: true });
      await writeFile(path.join(memoryRoot, "documents", "fitness", "journal.md"), "before\n- Status: captured\n", "utf8");
      await ensureGitReady(memoryRoot);

      await editTool?.execute(toolContext(memoryRoot), {
        path: "documents/fitness/journal.md",
        find: "- Status: captured",
        replace: "- Status: corrected",
      });

      await expect(readFile(path.join(memoryRoot, "documents", "fitness", "journal.md"), "utf8"))
        .resolves.toBe("before\n- Status: corrected\n");
    } finally {
      await rm(memoryRoot, { recursive: true, force: true });
    }
  });

  it("rejects ambiguous targets without changing the file", async () => {
    const memoryRoot = await mkdtemp(path.join(tmpdir(), "bd-file-ops-edit-ambiguous-"));
    const editTool = fileOpsTools().find((tool) => tool.name === "memory_edit");

    try {
      await mkdir(path.join(memoryRoot, "documents", "fitness"), { recursive: true });
      const original = [
        "## 2026-07-01",
        "- Status: captured",
        "",
        "## 2026-07-02",
        "- Status: captured",
        "",
      ].join("\n");
      const filePath = path.join(memoryRoot, "documents", "fitness", "journal.md");
      await writeFile(filePath, original, "utf8");

      await expect(editTool?.execute(toolContext(memoryRoot), {
        path: "documents/fitness/journal.md",
        find: "- Status: captured",
        replace: "- Status: corrected",
      })).rejects.toMatchObject({
        code: "invalid_input",
        message: "Edit target appears 2 times; add surrounding context",
      });

      await expect(readFile(filePath, "utf8")).resolves.toBe(original);
    } finally {
      await rm(memoryRoot, { recursive: true, force: true });
    }
  });

  it("rejects empty edit targets", async () => {
    const memoryRoot = await mkdtemp(path.join(tmpdir(), "bd-file-ops-edit-empty-"));
    const editTool = fileOpsTools().find((tool) => tool.name === "memory_edit");

    try {
      await mkdir(path.join(memoryRoot, "documents", "fitness"), { recursive: true });
      await writeFile(path.join(memoryRoot, "documents", "fitness", "journal.md"), "# Journal\n", "utf8");

      await expect(editTool?.execute(toolContext(memoryRoot), {
        path: "documents/fitness/journal.md",
        find: "",
        replace: "unexpected",
      })).rejects.toMatchObject({
        code: "invalid_input",
        message: "Edit target must not be empty",
      });
    } finally {
      await rm(memoryRoot, { recursive: true, force: true });
    }
  });
});

describe("file ops memory_search", () => {
  it("excludes diagnostics audit files from model-facing search results", async () => {
    const memoryRoot = await mkdtemp(path.join(tmpdir(), "bd-file-ops-search-diagnostics-"));
    const searchTool = fileOpsTools().find((tool) => tool.name === "memory_search");

    try {
      await mkdir(path.join(memoryRoot, "diagnostics", "prompt-audit"), { recursive: true });
      await mkdir(path.join(memoryRoot, "documents", "finance"), { recursive: true });
      await writeFile(
        path.join(memoryRoot, "diagnostics", "prompt-audit", "2026-05-28.jsonl"),
        JSON.stringify({ messages: [{ content: "MJP Services recursive prompt audit payload" }] }),
        "utf8"
      );
      await writeFile(
        path.join(memoryRoot, "documents", "finance", "plan.md"),
        "Check MJP Services in the April statement.\n",
        "utf8"
      );

      const result = await searchTool?.execute(toolContext(memoryRoot), { query: "MJP Services" }) as {
        matches: Array<{ path: string; content: string }>;
      };

      expect(result.matches).toHaveLength(1);
      expect(result.matches[0]?.path).toContain(path.join("documents", "finance", "plan.md"));
      expect(result.matches.map((match) => match.path).join("\n")).not.toContain(
        path.join("diagnostics", "prompt-audit")
      );
    } finally {
      await rm(memoryRoot, { recursive: true, force: true });
    }
  });

  it("hides diagnostics from memory_list so audit logs are not discoverable through browsing", async () => {
    const memoryRoot = await mkdtemp(path.join(tmpdir(), "bd-file-ops-list-diagnostics-"));
    const listTool = fileOpsTools().find((tool) => tool.name === "memory_list");

    try {
      await mkdir(path.join(memoryRoot, "diagnostics", "prompt-audit"), { recursive: true });
      await mkdir(path.join(memoryRoot, "documents", "finance"), { recursive: true });

      const result = await listTool?.execute(toolContext(memoryRoot), { path: "." }) as {
        entries: string[];
      };

      expect(result.entries).toContain("documents/");
      expect(result.entries).not.toContain("diagnostics/");
    } finally {
      await rm(memoryRoot, { recursive: true, force: true });
    }
  });

  it("caps search result size and returns an excerpt around the query", async () => {
    const memoryRoot = await mkdtemp(path.join(tmpdir(), "bd-file-ops-search-cap-"));
    const searchTool = fileOpsTools().find((tool) => tool.name === "memory_search");

    try {
      await mkdir(path.join(memoryRoot, "documents", "finance"), { recursive: true });
      await writeFile(
        path.join(memoryRoot, "documents", "finance", "statement.md"),
        `${"A".repeat(5_000)} Blue Door ${"B".repeat(5_000)}\n`,
        "utf8"
      );

      const result = await searchTool?.execute(toolContext(memoryRoot), { query: "Blue Door" }) as {
        matches: Array<{ content: string }>;
        limits: { max_match_content_chars: number };
      };

      expect(result.matches).toHaveLength(1);
      expect(result.matches[0]?.content).toContain("Blue Door");
      expect(result.matches[0]?.content.length).toBeLessThanOrEqual(result.limits.max_match_content_chars + 16);
      expect(result.matches[0]?.content).toMatch(/^\[\.\.\.\]/);
      expect(result.matches[0]?.content).toMatch(/\[\.\.\.\]$/);
    } finally {
      await rm(memoryRoot, { recursive: true, force: true });
    }
  });
});
