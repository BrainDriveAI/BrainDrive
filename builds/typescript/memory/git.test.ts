import { execFile as execFileCallback } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

import { describe, expect, it, vi } from "vitest";

import { commitMemoryChange, commitMemoryPathWithNewFiles, ensureGitReady, historyForPath, withWorkFileLock } from "../git.js";
import { gitStatusPorcelain } from "./backup-git.js";

const execFileAsync = promisify(execFileCallback);

describe("memory git checkpoints", () => {
  it.skipIf(process.platform === "win32")("uses desktop Git for initialization, locking, history, and backup without Git on PATH", async () => {
    const { stdout } = await execFileAsync("which", ["git"]);
    const root = await mkdtemp(path.join(os.tmpdir(), "memory-bundled-git-"));
    const workFile = "documents/finance/added/note.md";

    try {
      vi.stubEnv("PATH", root);
      vi.stubEnv("BRAINDRIVE_GIT_EXECUTABLE", stdout.trim());
      await ensureGitReady(root);
      const file = path.join(root, workFile);
      await withWorkFileLock(root, file, async (isWorkFile) => {
        expect(isWorkFile).toBe(true);
        await mkdir(path.dirname(file), { recursive: true });
        await writeFile(file, "Persisted note\n");
        await commitMemoryPathWithNewFiles(root, "Save work file", workFile);
      });
      expect(await historyForPath(root, file)).toEqual([
        expect.objectContaining({ message: "Save work file" }),
      ]);
      expect(await gitStatusPorcelain(root)).toBe("");
    } finally {
      vi.unstubAllEnvs();
      await rm(root, { recursive: true, force: true });
    }
  });

  it("preserves operation-specific messages after the baseline commit", async () => {
    const tempRoot = await mkdtemp(path.join(os.tmpdir(), "memory-git-test-"));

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
});
