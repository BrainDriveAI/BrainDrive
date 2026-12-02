import path from "node:path";
import { readFile } from "node:fs/promises";

import type { HistoryEntry } from "../contracts.js";
import { commitMemoryChange, historyForPath, readFileAtCommit } from "../git.js";
import { auditLog } from "../logger.js";
import { ToolExecutionFailure } from "../tool-error.js";
import { writeMemoryFileAtomically } from "./expert-setup.js";

export type FileRestore = {
  path: string;
  version: string;
  current: string;
  earlier: string;
};

export async function prepareFileRestore(memoryRoot: string, file: string, version: string): Promise<FileRestore> {
  const versions = await historyForPath(memoryRoot, file);
  if (!versions.some((entry) => entry.commit === version)) {
    throw new ToolExecutionFailure("not_found", "That version does not belong to the requested file.");
  }
  const earlier = await readFileAtCommit(memoryRoot, file, version).catch(() => {
    throw new ToolExecutionFailure("not_found", "That saved version has no file contents to restore.");
  });
  const current = await readFile(file, "utf8");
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
  if (await readFile(file, "utf8") !== restore.current) {
    throw new ToolExecutionFailure("invalid_input", "The file changed during review. Ask to review the restore again.");
  }
  await writeMemoryFileAtomically(file, restore.earlier);
  try {
    await commitMemoryChange(memoryRoot, `Restore saved version of ${restore.path}`, restore.path);
  } catch (error) {
    if (await readFile(file, "utf8") === restore.earlier) {
      await writeMemoryFileAtomically(file, restore.current);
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
