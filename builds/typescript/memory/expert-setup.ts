import { randomUUID } from "node:crypto";
import { link, lstat, mkdir, open, readFile, realpath, rename, rm } from "node:fs/promises";
import path from "node:path";

import { z } from "zod";

import { resolveMemoryPath } from "./paths.js";

export const EXPERT_SETUP_PATH = "preferences/experts-setup-v1.json";
export const EXPERT_STARTER_PATH = "starter/starter.md";
export const EXPERT_SKILL_GUIDANCE_PATH = "starter/expert-skills.md";
export const EXPERT_SOURCE_GUIDANCE_PATH = "starter/expert-source-trust.md";
export const EXPERT_PAGE_GUIDANCE_PATH = "starter/expert-page-work.md";

export const expertDraftSaveSchema = z.object({
  conversation_id: z.string().min(1),
  owner_turns: z.number().int().nonnegative(),
});

export type ExpertDraftSave = z.infer<typeof expertDraftSaveSchema>;

const identitySchema = z.object({ page_id: z.uuid(), instance_id: z.uuid() }).strict();
export const DEFAULT_EXPERTS = ["finance", "fitness", "career", "relationships", "start-a-business"] as const;
type DefaultExpertName = typeof DEFAULT_EXPERTS[number];

const setupSchema = z.object({
  schema_version: z.literal(1),
  status: z.enum(["in_progress", "complete"]),
  defaults: z.record(z.enum(DEFAULT_EXPERTS), identitySchema),
}).strict().refine(({ defaults }) => {
  const pairs = Object.values(defaults);
  const ids = pairs.flatMap(({ page_id, instance_id }) => [page_id, instance_id]);
  return new Set(ids).size === ids.length;
}, "Each default has distinct page and instance identifiers");

export type ExpertSetupRecord = z.infer<typeof setupSchema>;

export async function bundledExpertsDirectory(starterPack: string | null): Promise<string | null> {
  if (!starterPack) return null;
  const directory = path.join(starterPack, "experts");
  try {
    if (!(await lstat(directory)).isDirectory()) {
      throw new Error("The bundled Experts resource must be a directory.");
    }
    return directory;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export function parseExpertSetup(text: string): ExpertSetupRecord {
  try {
    return setupSchema.parse(JSON.parse(text));
  } catch {
    throw new Error("Memory has an invalid or unsupported Expert setup record.");
  }
}

export async function readExpertSetup(memoryRoot: string): Promise<ExpertSetupRecord | null> {
  const target = resolveMemoryPath(memoryRoot, EXPERT_SETUP_PATH);
  try {
    const details = await lstat(target);
    const physicalPath = path.join(await realpath(memoryRoot), EXPERT_SETUP_PATH);
    if (!details.isFile() || details.nlink !== 1 || details.size > 64 * 1024 || await realpath(target) !== physicalPath) {
      throw new Error("Memory has an invalid or unsupported Expert setup record.");
    }
    return parseExpertSetup(await readFile(target, "utf8"));
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return null;
    }
    throw error;
  }
}

export async function requireExpertSetup(memoryRoot: string): Promise<void> {
  if (!await readExpertSetup(memoryRoot)) {
    throw new Error("This Memory download has no supported Phase 1 Expert setup record.");
  }
}

export async function writeMemoryFileAtomically(target: string, content: string | Uint8Array, {
  exclusive = false, stagingDirectory = path.dirname(target), mode = 0o600,
} = {}): Promise<void> {
  const temporary = path.join(stagingDirectory, `.${path.basename(target)}.${randomUUID()}.tmp`);
  await mkdir(path.dirname(target), { recursive: true });
  try {
    const handle = await open(temporary, "wx", mode);
    try {
      await handle.writeFile(content, "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    if (exclusive) {
      await link(temporary, target);
    } else {
      await rename(temporary, target);
    }
  } finally {
    await rm(temporary, { force: true });
  }
}

export async function reserveExpertSetup(memoryRoot: string, fresh: boolean): Promise<ExpertSetupRecord | null> {
  const existing = await readExpertSetup(memoryRoot);
  if (existing || !fresh) {
    return existing;
  }
  const defaults = Object.fromEntries(DEFAULT_EXPERTS.map((name) => [
    name, { page_id: randomUUID(), instance_id: randomUUID() },
  ]));
  const record = setupSchema.parse({ schema_version: 1, status: "in_progress", defaults });
  await writeMemoryFileAtomically(resolveMemoryPath(memoryRoot, EXPERT_SETUP_PATH), JSON.stringify(record, null, 2) + "\n");
  return record;
}

export async function provisionDefaultExperts(
  memoryRoot: string,
  options: {
    fresh: boolean;
    provision: (name: DefaultExpertName, identity: z.infer<typeof identitySchema>) => Promise<void>;
  },
): Promise<ExpertSetupRecord | null> {
  const record = await reserveExpertSetup(memoryRoot, options.fresh);
  if (!record || record.status === "complete") {
    return record;
  }
  for (const name of DEFAULT_EXPERTS) {
    await options.provision(name, record.defaults[name]);
  }
  const complete: ExpertSetupRecord = { ...record, status: "complete" };
  await writeMemoryFileAtomically(resolveMemoryPath(memoryRoot, EXPERT_SETUP_PATH), JSON.stringify(complete, null, 2) + "\n");
  return complete;
}
