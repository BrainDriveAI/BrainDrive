import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { execFile as execFileCallback } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

import { describe, expect, it, vi } from "vitest";

import { commitMemoryChange, ensureGitReady, withWorkFileLock } from "../../src/git.js";
import { deleteMemoryPath, editMemoryFile, getMemoryHistory, listProjects, readMemoryFile, writeMemoryFile } from "../../src/memory-core.js";

const execFileAsync = promisify(execFileCallback);

describe("memory git checkpoints", () => {
  it("resolves both Goals names on installed Experts without creating duplicates or overwriting a conflict", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "mcp-expert-goals-"));
    const page = "documents/10000000-0000-4000-8000-000000000001";
    const legacy = "documents/10000000-0000-4000-8000-000000000002";
    const goal = `${page}/goals.md`;
    const oldGoal = `${page}/spec.md`;
    try {
      await mkdir(path.join(root, "documents"));
      await writeFile(path.join(root, "documents/projects.json"), JSON.stringify([page, legacy].map((file) => ({
        id: path.basename(file), name: path.basename(file), expert_instance_id: "10000000-0000-4000-8000-000000000003",
      }))));
      await mkdir(path.join(root, legacy));
      await writeFile(path.join(root, legacy, "spec.md"), "Old goal\n");
      await expect(writeMemoryFile(root, oldGoal, "New goal\n")).resolves.toMatchObject({ path: path.join(root, goal) });
      await editMemoryFile(root, oldGoal, "New goal", "Updated goal");
      await editMemoryFile(root, `${legacy}/goals.md`, "Old goal", "Updated old goal");
      await expect(readMemoryFile(root, oldGoal)).resolves.toMatchObject({ content: "Updated goal\n", path: path.join(root, goal) });
      await expect(readMemoryFile(root, `${legacy}/goals.md`)).resolves.toMatchObject({ content: "Updated old goal\n" });
      await expect(readFile(path.join(root, oldGoal))).rejects.toMatchObject({ code: "ENOENT" });
      await expect(readFile(path.join(root, legacy, "goals.md"))).rejects.toMatchObject({ code: "ENOENT" });
      expect((await getMemoryHistory(root, `${legacy}/goals.md`)).map((entry) => entry.previous_state)).toEqual(["Updated old goal\n", "Old goal\n"]);
      await writeFile(path.join(root, oldGoal), "Second file\n");
      await expect(writeMemoryFile(root, oldGoal, "Overwrite")).rejects.toThrow(/Both goals.md and spec.md/);
      await expect(editMemoryFile(root, goal, "Updated", "Overwrite")).rejects.toThrow(/Both goals.md and spec.md/);
      await expect(deleteMemoryPath(root, goal)).rejects.toThrow(/Both goals.md and spec.md/);
      await expect(readMemoryFile(root, goal)).resolves.toMatchObject({ content: "Updated goal\n" });
      await expect(readMemoryFile(root, oldGoal)).resolves.toMatchObject({ content: "Second file\n" });
      await writeMemoryFile(root, "documents/notes/spec.md", "Unrelated specification\n");
      await expect(readMemoryFile(root, "documents/notes/goals.md")).rejects.toMatchObject({ code: "not_found" });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform === "win32")("saves a Work file with desktop Git and no system Git on PATH", async () => {
    const { stdout } = await execFileAsync("which", ["git"]);
    const git = stdout.trim();
    const root = await mkdtemp(path.join(os.tmpdir(), "mcp-bundled-git-"));
    const file = "documents/fitness/added/weekly.md";

    try {
      vi.stubEnv("PATH", root);
      vi.stubEnv("BRAINDRIVE_GIT_EXECUTABLE", git);
      await writeMemoryFile(root, file, "First draft\n");
      await editMemoryFile(root, file, "First draft", "Saved edit");
      const saved = await execFileAsync(git, ["-C", root, "show", `HEAD:${file}`]);
      expect(saved.stdout).toBe("Saved edit\n");
    } finally {
      vi.unstubAllEnvs();
      await rm(root, { recursive: true, force: true });
    }
  });

  it("preserves operation-specific messages after the baseline commit", async () => {
    const tempRoot = await mkdtemp(path.join(os.tmpdir(), "mcp-memory-git-test-"));

    try {
      await mkdir(path.join(tempRoot, "documents"), { recursive: true });
      await ensureGitReady(tempRoot);
      await writeFile(path.join(tempRoot, "documents", "note.md"), "one\n", "utf8");
      await ensureGitReady(tempRoot);
      await commitMemoryChange(tempRoot, "Write documents/note.md");

      const result = await execFileAsync("git", ["-C", tempRoot, "log", "--format=%s", "-2"]);
      expect(result.stdout.split(/\r?\n/).filter(Boolean)).toEqual([
        "Write documents/note.md",
        "Initialize memory root",
      ]);
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("rejects duplicate Journal edits and accepts a literal replacement with unique context", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "mcp-journal-edit-test-"));
    const file = "documents/finance/journal.md";
    const original = "## 2026-01-01 - Check-in\n\n- Entry: banana in a banana bowl.\n";
    const gitHead = () => execFileAsync("git", ["-C", root, "rev-parse", "HEAD"]).then(({ stdout }) => stdout);

    try {
      await writeMemoryFile(root, file, original);
      const before = await gitHead();

      await expect(editMemoryFile(root, file, "banana", "pear")).rejects.toMatchObject({
        code: "invalid_input", message: "Edit target appears 2 times; add surrounding context",
      });
      await expect(editMemoryFile(root, file, "ana", "pear")).rejects.toMatchObject({
        code: "invalid_input", message: "Edit target appears 4 times; add surrounding context",
      });
      await expect(readFile(path.join(root, file), "utf8")).resolves.toBe(original);
      expect(await gitHead()).toBe(before);

      await editMemoryFile(root, file, "banana bowl", "$& bowl");
      await expect(readFile(path.join(root, file), "utf8")).resolves.toBe(
        "## 2026-01-01 - Check-in\n\n- Entry: banana in a $& bowl.\n",
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("rejects overlapping Work file saves and rolls back when history cannot be recorded", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "mcp-work-file-test-"));
    const file = "documents/fitness/added/weekly.md";
    const newFile = "documents/fitness/added/later.md";
    const indexLock = path.join(root, ".git", "index.lock");

    try {
      await writeMemoryFile(root, file, "original\n");
      await withWorkFileLock(root, path.join(root, file), async () => {
        await expect(editMemoryFile(root, file, "original", "overlap")).rejects.toMatchObject({
          message: "Work files on this page are being saved. Try again.", recoverable: true,
        });
      });

      await writeFile(indexLock, "");
      await expect(editMemoryFile(root, file, "original", "failed")).rejects.toMatchObject({
        message: "File history could not be saved. Try again.", recoverable: true,
      });
      await expect(writeMemoryFile(root, newFile, "failed\n")).rejects.toMatchObject({ recoverable: true });
      await expect(readFile(path.join(root, file), "utf8")).resolves.toBe("original\n");
      await expect(readFile(path.join(root, newFile))).rejects.toMatchObject({ code: "ENOENT" });

      await rm(indexLock);
      await editMemoryFile(root, file, "original", "retried");
      const saved = await execFileAsync("git", ["-C", root, "show", `HEAD:${file}`]);
      expect(saved.stdout.replace(/\r\n/g, "\n")).toBe("retried\n");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("restores a Work folder and its index on failure and scopes the successful deletion", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "mcp-work-delete-test-"));
    const folder = "documents/fitness/added/archive";
    const nested = `${folder}/fixture.bin`;
    const index = "documents/fitness/index.md";
    const bytes = Buffer.from([0, 1, 255]);
    const originalIndex = "# Folder Index\n\n## Supporting Documents\n\n| `added/archive/fixture.bin` | Archive |\n";
    const lock = path.join(root, ".git", "index.lock");
    const git = (...args: string[]) => execFileAsync("git", ["-C", root, ...args]);

    try {
      await mkdir(path.join(root, folder), { recursive: true });
      await writeFile(path.join(root, nested), bytes);
      await writeFile(path.join(root, index), originalIndex);
      await ensureGitReady(root);
      await writeFile(path.join(root, "unrelated.md"), "An unrelated draft.");
      await git("add", "--", "unrelated.md");

      await writeFile(lock, "");
      await expect(deleteMemoryPath(root, folder)).rejects.toMatchObject({
        message: "File history could not be saved. Try again.", recoverable: true,
      });
      await expect(readFile(path.join(root, nested))).resolves.toEqual(bytes);
      await expect(readFile(path.join(root, index), "utf8")).resolves.toBe(originalIndex);

      await rm(lock);
      await expect(deleteMemoryPath(root, folder)).resolves.toMatchObject({ deleted: true });
      await expect(readFile(path.join(root, nested))).rejects.toMatchObject({ code: "ENOENT" });
      expect(await readFile(path.join(root, index), "utf8")).not.toContain("added/archive/");
      expect((await git("diff", "--cached", "--name-only")).stdout.trim()).toBe("unrelated.md");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("preserves the previous Profile when its history cannot be recorded", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "mcp-profile-history-test-"));
    const file = "me/profile.md";
    try {
      await writeMemoryFile(root, file, "Previous preference\n");
      await withWorkFileLock(root, path.join(root, file), async () => {
        await expect(editMemoryFile(root, file, "Previous", "Concurrent")).rejects.toMatchObject({
          message: "The profile is being saved. Try again.",
        });
      });
      await writeFile(path.join(root, ".git", "index.lock"), "");
      await expect(editMemoryFile(root, file, "Previous", "Rejected")).rejects.toMatchObject({
        message: "File history could not be saved. Try again.",
      });
      await expect(readFile(path.join(root, file), "utf8")).resolves.toBe("Previous preference\n");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("memory-core file reads", () => {
  it("reports that a missing-file read leaves Memory files unchanged", async () => {
    const tempRoot = await mkdtemp(path.join(os.tmpdir(), "mcp-memory-read-missing-test-"));
    const existing = path.join(tempRoot, "existing.md");

    try {
      await writeFile(existing, "Owner work\n");

      await expect(readMemoryFile(tempRoot, "missing.md")).rejects.toMatchObject({
        code: "not_found",
        message: "The requested file could not be found. This read did not change any files.",
        recoverable: true,
      });
      await expect(readFile(existing, "utf8")).resolves.toBe("Owner work\n");
      await expect(readFile(path.join(tempRoot, "missing.md"))).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("returns a recoverable validation error when a directory is requested as a file", async () => {
    const tempRoot = await mkdtemp(path.join(os.tmpdir(), "mcp-memory-read-directory-test-"));

    try {
      await mkdir(path.join(tempRoot, "current-conversation"), { recursive: true });

      await expect(readMemoryFile(tempRoot, "current-conversation")).rejects.toMatchObject({
        code: "invalid_input",
        message: "Requested path is a directory; use memory_list to inspect it",
        recoverable: true,
      });
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
  });
});

describe("memory-core project listing", () => {
  it("uses projects.json as the active project source of truth", async () => {
    const tempRoot = await mkdtemp(path.join(os.tmpdir(), "mcp-project-list-manifest-test-"));
    const memoryRoot = path.join(tempRoot, "memory");

    try {
      await mkdir(path.join(memoryRoot, "documents", "your-agent"), { recursive: true });
      await mkdir(path.join(memoryRoot, "documents", "braindrive-plus-one"), { recursive: true });
      await writeFile(path.join(memoryRoot, "documents", "your-agent", "AGENT.md"), "# Your Agent\n", "utf8");
      await writeFile(path.join(memoryRoot, "documents", "braindrive-plus-one", "AGENT.md"), "# Legacy\n", "utf8");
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

      const result = await listProjects(memoryRoot);

      expect(result.projects.map((project) => project.name)).toEqual(["your-agent"]);
      expect(result.projects[0]?.path).toBe(path.join(memoryRoot, "documents", "your-agent"));
      expect(result.projects[0]?.files_present).toEqual(["AGENT.md"]);
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("canonicalizes legacy root agent manifest entries", async () => {
    const tempRoot = await mkdtemp(path.join(os.tmpdir(), "mcp-project-list-legacy-manifest-test-"));
    const memoryRoot = path.join(tempRoot, "memory");

    try {
      await mkdir(path.join(memoryRoot, "documents", "braindrive-plus-one"), { recursive: true });
      await writeFile(path.join(memoryRoot, "documents", "braindrive-plus-one", "AGENT.md"), "# Legacy\n", "utf8");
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

      const result = await listProjects(memoryRoot);

      expect(result.projects.map((project) => project.name)).toEqual(["your-agent"]);
      expect(result.projects[0]?.path).toBe(path.join(memoryRoot, "documents", "your-agent"));
      expect(result.projects[0]?.files_present).toEqual([]);
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("falls back to directory scanning when projects.json is missing", async () => {
    const tempRoot = await mkdtemp(path.join(os.tmpdir(), "mcp-project-list-fallback-test-"));
    const memoryRoot = path.join(tempRoot, "memory");

    try {
      await mkdir(path.join(memoryRoot, "documents", "finance"), { recursive: true });
      await writeFile(path.join(memoryRoot, "documents", "finance", "AGENT.md"), "# Finance\n", "utf8");

      const result = await listProjects(memoryRoot);

      expect(result.projects.map((project) => project.name)).toEqual(["finance"]);
      expect(result.projects[0]?.files_present).toEqual(["AGENT.md"]);
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
  });
});
