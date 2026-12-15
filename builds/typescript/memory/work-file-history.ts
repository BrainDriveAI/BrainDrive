import { lstat, mkdtemp, readFile, rename, rm, unlink, utimes } from "node:fs/promises";
import type { Stats } from "node:fs";
import path from "node:path";

import { commitMemoryPathWithNewFiles, memoryGitDirectory } from "../git.js";
import { writeMemoryFileAtomically } from "./expert-setup.js";
import { removeProjectIndexEntryContent } from "./folder-index.js";
import { toMemoryRelativePath } from "./paths.js";

export class WorkFileHistoryError extends Error {}

export async function readExistingFile(file: string): Promise<Buffer | null> {
  try {
    return await readFile(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export async function deleteWorkPath(memoryRoot: string, target: string): Promise<void> {
  const relative = toMemoryRelativePath(memoryRoot, target);
  const [area, page, ...name] = relative.split("/");
  const details = await lstat(target);
  const indexPath = path.join(memoryRoot, area, page, "index.md");
  const before = await readExistingFile(indexPath);
  const indexText = before?.toString("utf8") ?? "";
  const next = removeProjectIndexEntryContent(indexText, name.join("/"), details.isDirectory());
  const indexStat = before && next !== indexText ? await lstat(indexPath) : undefined;
  if (indexStat && !indexStat.isFile()) {
    throw new WorkFileHistoryError("The Work file index could not be updated.");
  }
  const staging = await mkdtemp(path.join(await memoryGitDirectory(memoryRoot), "work-file-delete-"));
  const saved = path.join(staging, "deleted");
  try {
    await rename(target, saved);
  } catch (error) {
    await rm(staging, { recursive: true, force: true });
    throw error;
  }

  try {
    if (indexStat) {
      await writeMemoryFileAtomically(indexPath, next, { stagingDirectory: staging, mode: indexStat.mode & 0o777 });
    }
    const indexScope = indexStat ? [toMemoryRelativePath(memoryRoot, indexPath)] : [];
    await commitMemoryPathWithNewFiles(memoryRoot, `Delete ${relative}`, relative, ...indexScope);
  } catch {
    await rename(saved, target);
    if (indexStat && before && (await readExistingFile(indexPath))?.equals(Buffer.from(next))) {
      await writeMemoryFileAtomically(indexPath, before, { stagingDirectory: staging, mode: indexStat.mode & 0o777 });
      await utimes(indexPath, indexStat.atime, indexStat.mtime);
    }
    await rm(staging, { recursive: true, force: true });
    throw new WorkFileHistoryError("File history could not be saved. Try again.");
  }
  await rm(staging, { recursive: true, force: true });
}

export async function recordWorkFileChange(memoryRoot: string, file: string, before: Buffer | null, after: Buffer | null, message: string, previousStat?: Stats): Promise<void> {
  try {
    await commitMemoryPathWithNewFiles(memoryRoot, message, toMemoryRelativePath(memoryRoot, file));
  } catch {
    const current = await readExistingFile(file);
    // Preserve a change written by another Memory process while Git was running.
    if (current === after || (current && after && current.equals(after))) {
      if (before) {
        await writeMemoryFileAtomically(file, before, {
          exclusive: after === null, mode: previousStat && (previousStat.mode & 0o777),
        });
        if (previousStat) await utimes(file, previousStat.atime, previousStat.mtime);
      } else {
        await unlink(file);
      }
    }
    throw new WorkFileHistoryError("File history could not be saved. Try again.");
  }
}
