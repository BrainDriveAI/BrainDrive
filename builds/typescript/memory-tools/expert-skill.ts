import { z } from "zod";

import { authorize } from "../auth/authorize.js";
import type { ToolDefinition } from "../contracts.js";
import type { ExpertPackage } from "../memory/expert-package.js";

type InstalledExpert = Pick<ExpertPackage, "skills" | "instructions_path"> & { record: { instance_id: string } };
const requestedName = z.string().trim().min(1).max(256);

export function createExpertSkillTool(loadExpert: () => Promise<InstalledExpert | null>): ToolDefinition {
  return {
    name: "memory_resolve_expert_skill",
    description: "Resolve a skill the owner explicitly requests by name for this Expert. On an unavailable result, available_skills is the complete list of names to report in your reply.",
    readOnly: true,
    requiresApproval: false,
    inputSchema: {
      type: "object",
      properties: { name: { type: "string", minLength: 1, maxLength: 256 } },
      required: ["name"],
      additionalProperties: false,
    },
    execute: async (context, input) => {
      authorize(context.auth, "memory_access");
      const name = requestedName.parse(input.name);
      const normalized = name.toLowerCase().replace(/\s+/gu, "-");
      const expert = await loadExpert();
      if (!expert) return { status: "unavailable", name, available_skills: [] };
      const skills = expert.skills.filter((skill) => skill.path !== expert.instructions_path);
      const match = skills.find((skill) => skill.name === normalized);
      return match
        ? { status: "available", name: match.name, skill_path: `plugins/${expert.record.instance_id}/package/${match.path}` }
        : { status: "unavailable", name, available_skills: skills.map((skill) => skill.name) };
    },
  };
}
