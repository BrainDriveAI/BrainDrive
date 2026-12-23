import { lstatSync } from "node:fs";
import path from "node:path";

import { PagePlanSave } from "./page-plan-save.js";
import type { ConversationTurnFailure, ToolDefinition, ToolExecutionResult } from "../contracts.js";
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

type PageRecovery = {
  pageId: string;
  userMessageId: string;
  persist: (failure: ConversationTurnFailure) => void;
  clear: (id: string) => void;
  retry?: ConversationTurnFailure;
};

// Bind the same per-turn checkpoint to the pre-approval guard and the authorized writes.
export function createChatMemorySession(memoryRoot: string, tools: ToolDefinition[], page?: PageRecovery) {
  const protect = createChatMemoryGuard(memoryRoot);
  const save = page && new PagePlanSave(memoryRoot, page.pageId, page.userMessageId, page.persist, page.clear, page.retry);
  const byName = new Map(tools.map((tool) => [tool.name, tool]));
  return {
    tools: save ? tools.map((tool) => save.wrap(tool)) : tools,
    guard: (name: string, input: Record<string, unknown>) =>
      protect(name, input) ?? save?.guard(byName.get(name), input) ?? null,
    reconcileRetry: () => save?.reconcileRetry() ?? true,
    get failure() { return save?.failure; },
  };
}
