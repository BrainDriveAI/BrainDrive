import { z } from "zod";

import { authorize } from "../auth/authorize.js";
import type { ToolDefinition } from "../contracts.js";
import type { ExpertPackage } from "../memory/expert-package.js";
import { EXPERT_SKILL_GUIDANCE_PATH } from "../memory/expert-setup.js";

type InstalledExpert = Pick<ExpertPackage, "skills" | "instructions_path"> & { record: { instance_id: string } };
const requestedName = z.string().trim().min(1).max(256);

export function createExpertSkillTool(loadExpert: () => Promise<InstalledExpert>): ToolDefinition {
  return {
    name: "memory_resolve_expert_skill",
    description: `Resolve a skill the owner explicitly requests by name for this Expert, before choosing any skill. Returns its Memory path if available, or all available skill names to report to the owner if unavailable. Read ${EXPERT_SKILL_GUIDANCE_PATH} with memory_read for the Expert's named-skill instructions.`,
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
      const skills = expert.skills.filter((skill) => skill.path !== expert.instructions_path);
      const match = skills.find((skill) => skill.name === normalized);
      return match
        ? { status: "available", name: match.name, skill_path: `plugins/${expert.record.instance_id}/package/${match.path}` }
        : { status: "unavailable", name, available_skills: skills.map((skill) => skill.name) };
    },
  };
}
