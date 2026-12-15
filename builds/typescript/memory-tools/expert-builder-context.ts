import { lstat, readFile, realpath } from "node:fs/promises";
import path from "node:path";

import { authorize } from "../auth/authorize.js";
import { expertCreationContext } from "../expert-creation-context.js";
import type { ToolDefinition } from "../contracts.js";
import { inspectExpertFiles } from "../memory/expert-portability.js";
import { ToolExecutionFailure } from "../tool-error.js";

const headings = new Set(["How To Work With Me", "BrainDrive Preferences"]);

async function profilePreferences(memoryRoot: string): Promise<string[]> {
  const root = await realpath(memoryRoot);
  const file = path.join(root, "me/profile.md");
  let profile: string;
  try {
    const stat = await lstat(file);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 64 * 1024 || await realpath(file) !== file) return [];
    profile = await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  let inPreferences = false;
  const preferences: string[] = [];
  for (const line of profile.split(/\r?\n/u)) {
    const heading = line.match(/^#{1,2}\s+(.*?)\s*#*$/u);
    if (heading) inPreferences = headings.has(heading[1]!);
    const content = line.trim();
    if (!inPreferences || !content || heading || content.startsWith("*") || content.startsWith("<!--")
        || content === "To be filled through conversation." || content.length > 400) continue;
    if (!inspectExpertFiles([{ path: "profile.md", content }]).length) preferences.push(content);
    if (preferences.length === 12) break;
  }
  return preferences;
}

export function createExpertBuilderContextTool(listExpertNames: () => Promise<string[]>, clientContext?: unknown): ToolDefinition {
  const creation = expertCreationContext.safeParse(clientContext).data;
  return {
    name: "expert_builder_context",
    description: [
      "Check existing Expert page names for overlap. Include working preferences from Your Profile only when they would affect the new Expert.",
      creation ? `Current interface step: ${creation.stage}. Submitted action: ${creation.action}. Available actions: ${creation.available_actions.join(", ")}.` : "",
    ].filter(Boolean).join(" "),
    readOnly: true,
    requiresApproval: false,
    inputSchema: { type: "object", properties: { preferences: { type: "boolean" } }, additionalProperties: false },
    execute: async (context, input) => {
      authorize(context.auth, "memory_access");
      if (Object.keys(input).some((key) => key !== "preferences") ||
          (input.preferences !== undefined && typeof input.preferences !== "boolean")) {
        throw new ToolExecutionFailure("invalid_input", "Choose whether the draft needs working preferences.");
      }
      const [expert_names, preferences] = await Promise.all([
        listExpertNames(),
        input.preferences === true ? profilePreferences(context.memoryRoot) : [],
      ]);
      return { expert_names, preferences, ...(creation ? { creation } : {}) };
    },
  };
}
