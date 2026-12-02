import { readFile, realpath } from "node:fs/promises";
import path from "node:path";

import { commitMemoryChange, historyForPath, readFileAtCommit } from "../git.js";
import { writeMemoryFileAtomically } from "../memory/expert-setup.js";
import { resolveMemoryPath } from "../memory/paths.js";
import type { GatewayProjectFile } from "./projects.js";

const pageFileNames = new Map([
  ["goals", "spec.md"],
  ["plan", "plan.md"],
  ["journal", "journal.md"],
]);

export function pageRollbackRequest(content: string): string | undefined {
  return content.trim().match(/^(?:please\s+)?(?:restore|roll back to)\s+the (?:previous|earlier) version of (.{1,180}?)[.!]?$/iu)?.[1]?.trim();
}

function choosePageFile(files: GatewayProjectFile[], target: string): GatewayProjectFile | undefined {
  const requested = target.replace(/^["']|["']$/gu, "").trim().toLowerCase();
  const standardFile = pageFileNames.get(requested.replace(/^your\s+/u, ""));
  const matches = files.filter((file) => {
    const name = file.name.toLowerCase();
    return standardFile ? name === standardFile : name === requested || file.path.toLowerCase() === requested;
  });
  return matches.length === 1 ? matches[0] : undefined;
}

export async function restorePreviousPageVersion(
  memoryRoot: string,
  files: GatewayProjectFile[],
  target: string,
): Promise<string> {
  const file = choosePageFile(files, target);
  if (!file) {
    return "I couldn't identify one saved file on this page. Ask me to restore Your Goals, Your Plan, Your Journal, or give its exact file name.";
  }
  if (/(^|\/)(?:AGENT(?:-user)?\.md|[^/]+-rules(?:-user)?\.md|run-[^/]+\.md)$/iu.test(file.name)) {
    return "That file controls how BrainDrive works. Changes to protected instructions need your approval.";
  }

  const absolute = resolveMemoryPath(memoryRoot, file.path);
  const physicalRoot = await realpath(memoryRoot);
  if (await realpath(absolute) !== path.join(physicalRoot, file.path)) {
    return "I couldn't restore that file because it points outside its expected location.";
  }

  const current = await readFile(absolute, "utf8");
  const history = await historyForPath(memoryRoot, absolute);
  for (const entry of history) {
    const earlier = await readFileAtCommit(memoryRoot, absolute, entry.commit).catch(() => undefined);
    if (earlier === undefined || earlier === current) {
      continue;
    }
    if (await readFile(absolute, "utf8") !== current) {
      return "The file changed while I was checking its history. Ask again to retry.";
    }
    await writeMemoryFileAtomically(absolute, earlier);
    try {
      await commitMemoryChange(memoryRoot, `Restore earlier version of ${file.path}`);
    } catch (error) {
      await writeMemoryFileAtomically(absolute, current);
      throw error;
    }
    return `Restored the previous saved version of ${file.name}.`;
  }
  return `I couldn't find an earlier saved version of ${file.name}.`;
}
