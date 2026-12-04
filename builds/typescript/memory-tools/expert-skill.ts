import { z } from "zod";

import { authorize, authorizeApprovalDecision } from "../auth/authorize.js";
import type { ToolDefinition } from "../contracts.js";
import type { ExpertFile, ExpertPackage } from "../memory/expert-package.js";
import { ToolExecutionFailure } from "../tool-error.js";

const skillName = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const templateName = /^[a-z0-9][a-z0-9._-]*\.md$/iu;
const draftSchema = z.object({
  name: z.string().max(64).regex(skillName),
  description: z.string().trim().min(1).max(1024),
  instructions: z.string().trim().min(1).max(24_000),
  templates: z.array(z.object({
    name: z.string().max(120).regex(templateName),
    content: z.string().min(1).max(24_000),
  }).strict()).max(8).optional(),
}).strict();
type SkillDraft = z.infer<typeof draftSchema>;
const ownerAction = z.object({ page_id: z.string(), name: z.string().max(64).regex(skillName).optional() }).strict();

export function createExpertSkillSaveTool(
  action: unknown,
  pageId: string,
  save: (draft: SkillDraft) => Promise<ExpertFile[]>,
): ToolDefinition[] {
  const owner = ownerAction.safeParse(action);
  if (!owner.success || owner.data.page_id !== pageId) return [];
  const requestedName = owner.data.name;
  let used = false;
  return [{
    name: "memory_create_expert_skill",
    description: "Save one new skill in this Expert using the owner's action for this turn. Use the requested name if given. Supply a description saying what it does and when to use it, the complete instructions, and any necessary Markdown templates. Show the saved files in full after success.",
    requiresApproval: true,
    readOnly: false,
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", maxLength: 64 },
        description: { type: "string", maxLength: 1024 },
        instructions: { type: "string", maxLength: 24000 },
        templates: {
          type: "array", maxItems: 8,
          items: {
            type: "object",
            properties: { name: { type: "string", maxLength: 120 }, content: { type: "string", maxLength: 24000 } },
            required: ["name", "content"],
            additionalProperties: false,
          },
        },
      },
      required: ["name", "description", "instructions"],
      additionalProperties: false,
    },
    approvalSummary: (input) => {
      const draft = draftSchema.parse(input);
      return [`Save the new Expert skill ${draft.name}`, draft.description, draft.instructions,
        ...(draft.templates ?? []).map((template) => `${template.name}\n${template.content}`)].join("\n\n");
    },
    execute: async (context, input) => {
      if (context.paaAuthContext?.actor.type !== "owner") {
        throw new ToolExecutionFailure("permission_denied", "Only the owner can create a skill from chat.");
      }
      authorize(context.auth, "administration");
      authorize(context.auth, "memory_access");
      authorizeApprovalDecision(context.auth);
      const draft = draftSchema.parse(input);
      if (requestedName && draft.name !== requestedName) {
        throw new ToolExecutionFailure("invalid_input", "Use the exact skill name the owner requested.");
      }
      if (used) throw new ToolExecutionFailure("permission_denied", "This owner action creates only one new skill.");
      used = true;
      try {
        return { page_id: pageId, skill_name: draft.name, files: await save(draft) };
      } catch (error) {
        used = false;
        throw error;
      }
    },
  }];
}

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
