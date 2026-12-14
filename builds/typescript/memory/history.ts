import path from "node:path";
import { readFile, unlink } from "node:fs/promises";

import type { HistoryEntry } from "../contracts.js";
import { commitMemoryPathWithNewFiles, historyForPath, readFileAtCommit } from "../git.js";
import { auditLog } from "../logger.js";
import { ToolExecutionFailure } from "../tool-error.js";
import { writeMemoryFileAtomically } from "./expert-setup.js";

export type FileRestore = {
  path: string;
  version: string;
  current: string | null;
  earlier: string;
};

async function currentText(file: string): Promise<string | null> {
  try {
    return await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export async function prepareFileRestore(memoryRoot: string, file: string, version: string): Promise<FileRestore> {
  const versions = await historyForPath(memoryRoot, file);
  if (!versions.some((entry) => entry.commit === version)) {
    throw new ToolExecutionFailure("not_found", "That version does not belong to the requested file.");
  }
  const earlier = await readFileAtCommit(memoryRoot, file, version).catch(() => {
    throw new ToolExecutionFailure("not_found", "That saved version has no file contents to restore.");
  });
  const current = await currentText(file);
  if (current === earlier) {
    throw new ToolExecutionFailure("invalid_input", "That saved version is already current.");
  }
  return {
    path: path.relative(memoryRoot, file).split(path.sep).join("/"),
    version,
    current,
    earlier,
  };
}

export async function applyFileRestore(memoryRoot: string, file: string, restore: FileRestore): Promise<void> {
  if (await currentText(file) !== restore.current) {
    throw new ToolExecutionFailure("invalid_input", "The file changed during review. Ask to review the restore again.");
  }
  await writeMemoryFileAtomically(file, restore.earlier, { exclusive: restore.current === null });
  try {
    await commitMemoryPathWithNewFiles(memoryRoot, `Restore saved version of ${restore.path}`, restore.path);
  } catch (error) {
    if (await currentText(file) === restore.earlier) {
      if (restore.current === null) await unlink(file);
      else await writeMemoryFileAtomically(file, restore.current);
    }
    throw error;
  }
}

export async function getMemoryHistory(memoryRoot: string, targetPath: string, commit?: string): Promise<HistoryEntry[]> {
  const absolutePath = path.resolve(memoryRoot, targetPath);
  auditLog("memory.history", {
    path: absolutePath,
    commit: commit ?? null,
  });
  const history = await historyForPath(memoryRoot, absolutePath);

  const results: HistoryEntry[] = [];
  for (const entry of history) {
    const includePreviousState = commit === undefined || commit === entry.commit;
    results.push({
      commit: entry.commit,
      message: entry.message,
      timestamp: entry.timestamp,
      path: targetPath,
      previous_state: includePreviousState ? await readFileAtCommit(memoryRoot, absolutePath, entry.commit).catch(() => undefined) : undefined,
    });
  }

  return commit ? results.filter((entry) => entry.commit === commit) : results;
}
