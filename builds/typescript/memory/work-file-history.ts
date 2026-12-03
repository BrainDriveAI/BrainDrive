import { readFile, unlink, utimes } from "node:fs/promises";
import type { Stats } from "node:fs";

import { commitMemoryPathWithNewFiles } from "../git.js";
import { writeMemoryFileAtomically } from "./expert-setup.js";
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
