import { lstatSync } from "node:fs";
import path from "node:path";

import type { ToolExecutionResult } from "../contracts.js";
import { resolveMemoryPath, toMemoryRelativePath } from "../memory/paths.js";

const fileMutations = new Set(["memory_write", "memory_edit", "memory_delete"]);
const protectedRoots = /^(?:preferences|plugins|starter|skills)(?:\/|$)/u;
const protectedPageFiles = /^documents(?:$|\/projects\.json$|\/[^/]+$|\/[^/]+\/(?:agent(?:-user)?|[^/]+-rules(?:-user)?|run-[^/]+)\.md$)/u;
const protectedOwnerFiles = /^(?:safety-rules\.md|agent(?:-user)?\.md|me|me\/pages\.md|me\/preferences\.md)$/u;

export function createChatMemoryGuard(memoryRoot: string) {
  const root = path.resolve(memoryRoot);
  const denied: ToolExecutionResult = {
    status: "denied",
    recoverable: false,
    output: { code: "owner_action_required", message: "Only an owner action can change protected BrainDrive files." },
  };

  return (tool: string, input: Record<string, unknown>): ToolExecutionResult | null => {
    if (!fileMutations.has(tool)) return null;

    try {
      const absolute = resolveMemoryPath(root, String(input.path ?? ""));
      const target = toMemoryRelativePath(root, absolute).toLowerCase();
      if (!target || protectedRoots.test(target) || protectedPageFiles.test(target) || protectedOwnerFiles.test(target)) {
        return denied;
      }

      for (let current = absolute; current !== root; current = path.dirname(current)) {
        const entry = lstatSync(current, { throwIfNoEntry: false });
        if (entry?.isSymbolicLink() || (entry?.isFile() && entry.nlink > 1)) return denied;
      }
      return null;
    } catch {
      return denied;
    }
  };
}
