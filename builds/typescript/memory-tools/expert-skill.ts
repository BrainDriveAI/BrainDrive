import { createHash } from "node:crypto";
import { lstat, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";

import { authorize, authorizeApprovalDecision } from "../auth/authorize.js";
import { estimateContextTokens } from "../context-budget.js";
import type { ToolDefinition } from "../contracts.js";
import { GOALS_FILE_CONFLICT, LEGACY_GOALS_FILE, resolveExpertGoals } from "../memory/your-pages.js";
import { newExpertSkillFiles, type ExpertFile, type ExpertPackage } from "../memory/expert-package.js";
import { ExpertPortabilityError, inspectExpertFiles } from "../memory/expert-portability.js";
import { ToolExecutionFailure } from "../tool-error.js";
import { readActivePageJournal } from "./file-ops/page-work.js";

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
    approvalPolicy: "always",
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
      const files = newExpertSkillFiles(draft.name, draft.description, draft.instructions, { templates: draft.templates });
      const findings = inspectExpertFiles(files);
      if (findings.some((finding) => finding.severity === "block")) throw new ExpertPortabilityError(findings);
      return [`Save the new Expert skill ${draft.name}`, draft.description, draft.instructions,
        ...(draft.templates ?? []).map((template) => `${template.name}\n${template.content}`),
        ...findings.map((item) => `${item.path}, line ${item.line}. ${item.message}`)].join("\n\n");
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

const contextFiles = ["root", "instructions", "page_overlay", "profile", "goals", "plan", "recent_journal"] as const;
type ContextFileResult = { kind: typeof contextFiles[number]; path: string; content?: string; status?: string };
// Only the known bundled file can use a predictable excerpt. Owner edits
// may carry instructions in any section and always travel as written.
const bundledRootDigest = "5314bba3029c53777f7dc35221b1a55a1ce63efbd23d6851de437d619a27fd57";
const contextInput = z.object({
  include: z.array(z.enum(contextFiles)).max(contextFiles.length),
  page_work_section: z.string().trim().min(1).max(160).optional(),
}).strict().refine(({ include, page_work_section }) => include.length > 0 || page_work_section);

export function createExpertContextTool(pageId: string, expert: {
  file: ExpertFile;
  instanceId: string;
  openingQuestion?: string;
  taskSkills: ExpertPackage["skills"];
  packageFiles?: string[];
}, loadGuidance: (compact?: boolean) => Promise<string>, options?: {
  resultBudget: () => number | undefined;
  readPageWorkSection: (heading: string) => Promise<{ heading: string; content: string } | { headings: string[] }>;
}): ToolDefinition {
  const page = `documents/${pageId}`;
  const packageRoot = `plugins/${expert.instanceId}/package`;
  const paths = {
    root: "AGENT.md",
    instructions: `${packageRoot}/${expert.file.path}`,
    page_overlay: `${page}/AGENT-user.md`,
    profile: "me/profile.md",
    goals: `${page}/goals.md`,
    plan: `${page}/plan.md`,
    recent_journal: `${page}/journal.md`,
  };
  const primaryInstructions = { path: paths.instructions, content: expert.file.content };
  let deliveredInstructions = false;
  let pendingGuidance: Promise<string> | undefined;
  return {
    name: "memory_read_expert_context",
    description: "Load the Expert's instructions, skill inventory, and BrainDrive host guidance on the first context read of your turn. Request only the current files needed to answer. To start or resume an interview, select root, page_overlay, profile, goals, and plan as needed. Use the owner's answer to the opening question and continue from what they shared. For follow-up with Journal history, select recent_journal for a bounded read of the latest entries. Use memory_read_page_journal with the returned next_page fields when you need more. Reuse current results and follow the host guidance for tools and owner files. Use tool_discover by exact name for a tool that is not listed.",
    readOnly: true,
    requiresApproval: false,
    inputSchema: {
      type: "object",
      properties: {
        include: { type: "array", items: { type: "string", enum: contextFiles }, maxItems: contextFiles.length },
        ...(options ? { page_work_section: { type: "string", maxLength: 160,
          description: "Read one exact page-work guidance heading listed in the compact host guidance. Use an empty include list if no other files are needed." } } : {}),
      },
      required: ["include"],
      additionalProperties: false,
    },
    execute: async (context, input) => {
      authorize(context.auth, "memory_access");
      const parsed = contextInput.safeParse(input);
      if (!parsed.success) throw new ToolExecutionFailure("invalid_input", "Select the Expert context files you need.");
      const root = await realpath(context.memoryRoot);
      const goals = await resolveExpertGoals(root, pageId);
      const files: ContextFileResult[] = await Promise.all([...new Set(parsed.data.include)].map(async (kind) => {
        const relative = kind === "goals" ? `${page}/${goals.name}` : paths[kind];
        if (kind === "instructions") return { kind, ...primaryInstructions };
        if (kind === "goals" && goals.status === "conflict") {
          return { kind, path: relative, status: "conflict", paths: [relative, `${page}/${LEGACY_GOALS_FILE}`], message: GOALS_FILE_CONFLICT };
        }
        const target = path.join(root, relative);
        if (kind === "recent_journal") {
          const journal = await readActivePageJournal(root, target);
          return { ...journal, kind, path: relative };
        }
        try {
          const details = await lstat(target);
          if (!details.isFile() || details.nlink !== 1 || await realpath(target) !== target) {
            return { kind, path: relative, status: "unavailable" };
          }
          return { kind, path: relative, content: await readFile(target, "utf8") };
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
          return { kind, path: relative, status: "missing" };
        }
      }));
      const hostGuidance = deliveredInstructions ? undefined : await (pendingGuidance ??= loadGuidance().catch((error: unknown) => {
        pendingGuidance = undefined;
        throw error;
      }));
      const firstRead = !deliveredInstructions;
      const pageWork = parsed.data.page_work_section && await options?.readPageWorkSection(parsed.data.page_work_section);
      const result = {
        page_id: pageId, package_root: packageRoot, opening_question: expert.openingQuestion, files,
        ...(pageWork ? { page_work: pageWork } : {}),
        ...(goals.status === "ready" ? { goals_path: `${page}/${goals.name}` } : {}),
        ...(goals.status === "conflict" ? { goals_conflict: GOALS_FILE_CONFLICT } : {}),
        ...(firstRead ? {
          host_guidance: hostGuidance,
          ...(expert.packageFiles?.length ? { package_files: expert.packageFiles.map((name) => `${packageRoot}/${name}`) } : {}),
          skills: expert.taskSkills.map(({ name, description, path: relative }) => ({ name, description, path: `${packageRoot}/${relative}` })),
          ...(!parsed.data.include.includes("instructions") ? { primary_instructions: primaryInstructions } : {}),
        } : {}),
      };
      const available = options?.resultBudget();
      // Leave space for edits and a verification read in the same turn. Only
      // bundled guidance is shortened. Requested work files remain complete.
      const resultBudget = firstRead && available !== undefined ? Math.floor(available * 2 / 3) : available;
      if (firstRead && resultBudget !== undefined && estimateContextTokens(JSON.stringify(result)) > resultBudget) {
        result.host_guidance = await loadGuidance(true);
      }
      if (resultBudget !== undefined && estimateContextTokens(JSON.stringify(result)) > resultBudget) {
        result.files = files.map((file) => {
          if (file.kind !== "root" || typeof file.content !== "string" ||
              createHash("sha256").update(file.content).digest("hex") !== bundledRootDigest) return file;
          const generalRules = file.content.slice(file.content.indexOf("## Communication\n"));
          return { ...file, status: "excerpt",
            content: "Communication and operating rules from AGENT.md. Read AGENT.md for workflows outside this Expert's instructions.\n\n" + generalRules };
        });
      }
      deliveredInstructions = true;
      return result;
    },
  };
}

export function createExpertSkillTool(loadExpert: () => Promise<InstalledExpert | null>): ToolDefinition {
  return {
    name: "memory_resolve_expert_skill",
    description: "When the owner asks to run a skill by name, always resolve it here, even if earlier turns did not list it. Skills can change between messages. Read the returned skill_path with memory_read before answering. On an unavailable result, available_skills is the complete list of names to report in your reply.",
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
