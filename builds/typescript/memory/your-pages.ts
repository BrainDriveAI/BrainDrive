import { lstat, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";

import { auditLog } from "../logger.js";
import { writeMemoryFileAtomically } from "./expert-setup.js";
import { readPageJournal, restoreJournalAnchor } from "./page-journal.js";

export const PAGE_WORK_FILES = {
  "goals.md": "Your Goals",
  "spec.md": "Your Goals",
  "plan.md": "Your Plan",
  "journal.md": "Your Journal",
};

const indexPath = "me/pages.md";
const uuid = z.uuid();
const page = z.object({ id: uuid, name: z.string(), expert_instance_id: uuid.nullable() });
const expertDetails = z.object({ name: z.string().regex(/^[a-z0-9-]+$/u), description: z.string() });
const install = z.object({ acquisition_source: z.string() });
const pending = new Map<string, Promise<void>>();

export const GOALS_FILE = "goals.md";
export const LEGACY_GOALS_FILE = "spec.md";
export const GOALS_FILE_CONFLICT = "Both goals.md and spec.md exist on this Expert page. Review both files in Your Files before updating Your Goals.";

export function isGoalsFile(name: string) {
  return name === GOALS_FILE || name === LEGACY_GOALS_FILE;
}

export async function resolveExpertGoals(memoryRoot: string, pageId: string): Promise<{
  status: "ready" | "missing" | "unavailable" | "conflict";
  name: typeof GOALS_FILE | typeof LEGACY_GOALS_FILE;
}> {
  const folder = path.join(await realpath(memoryRoot), "documents", uuid.parse(pageId));
  async function inspect(name: string) {
    const file = path.join(folder, name);
    const details = await lstat(file).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (!details) return "missing";
    return details.isFile() && details.nlink === 1 && await realpath(file) === file ? "ready" : "unavailable";
  }
  const [canonical, legacy] = await Promise.all([inspect(GOALS_FILE), inspect(LEGACY_GOALS_FILE)]);
  if (canonical !== "missing" && legacy !== "missing") return { status: "conflict", name: GOALS_FILE };
  return canonical === "missing" && legacy !== "missing"
    ? { status: legacy, name: LEGACY_GOALS_FILE }
    : { status: canonical, name: GOALS_FILE };
}

async function readMemoryText(root: string, relative: string): Promise<string | null> {
  const file = path.join(root, relative);
  try {
    const details = await lstat(file);
    if (!details.isFile() || details.nlink !== 1 || await realpath(file) !== file) return null;
    return await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export async function readYourPages(memoryRoot: string): Promise<string | null> {
  return readMemoryText(await realpath(memoryRoot), indexPath);
}

async function livePages(root: string) {
  const source = await readMemoryText(root, "documents/projects.json");
  const records: unknown = source ? JSON.parse(source) : [];
  if (!Array.isArray(records)) return [];
  return records.flatMap((record) => {
    const result = page.safeParse(record);
    return result.success ? [result.data] : [];
  });
}

export async function activePageWorkFile(memoryRoot: string, file: string) {
  const match = /^documents\/([^/]+)\/([^/]+)$/u.exec(path.relative(memoryRoot, file).split(path.sep).join("/"));
  if (!match || !Object.hasOwn(PAGE_WORK_FILES, match[2]!) || !uuid.safeParse(match[1]).success) return undefined;
  return (await livePages(await realpath(memoryRoot))).find((entry) => entry.id === match[1] && entry.expert_instance_id);
}

export async function activePageFile(memoryRoot: string, file: string): Promise<boolean> {
  return Boolean(await activePageWorkFile(memoryRoot, file));
}

export async function findActiveExpertPages(memoryRoot: string, name: string) {
  const key = (value: string) => value.trim().normalize("NFC").toLowerCase();
  return (await livePages(await realpath(memoryRoot))).filter((page) =>
    page.expert_instance_id && key(page.name) === key(name));
}

function normalized(text: string): string {
  return text.replace(/\r\n/gu, "\n").trim();
}

function oneLine(text: string): string {
  return text.replace(/\s+/gu, " ").trim();
}

function parseJson(text: string | null): unknown {
  try {
    return text ? JSON.parse(text) : null;
  } catch {
    return null;
  }
}

export function refreshYourPages(memoryRoot: string): Promise<void> {
  const update = (pending.get(memoryRoot) ?? Promise.resolve()).catch(() => {}).then(async () => {
    const root = await realpath(memoryRoot);
    const lines = await Promise.all((await livePages(root)).map(async (entry) => {
      const name = oneLine(entry.name);
      if (!entry.expert_instance_id) return `- ${name}: no Expert yet.`;
      const instance = `plugins/${entry.expert_instance_id}`;
      const raw = await readMemoryText(root, `${instance}/package/plugin.json`);
      const expert = expertDetails.safeParse(parseJson(raw));
      const record = await readMemoryText(root, `${instance}/install-record.json`);
      const source = install.safeParse(parseJson(record));
      const goals = await resolveExpertGoals(root, entry.id);
      const states = await Promise.all(([goals.name, "plan.md", "journal.md"] as const).map(async (file) => {
        const title = PAGE_WORK_FILES[file];
        let content: string | null;
        if (isGoalsFile(file) && goals.status === "conflict") return "Goals: conflict (goals.md and spec.md).";
        if (file === "journal.md") {
          const journal = await readPageJournal(path.join(root, "documents", entry.id, file));
          content = "content" in journal ? journal.content : null;
        } else {
          content = await readMemoryText(root, `documents/${entry.id}/${file}`);
        }
        const assets = source.data?.acquisition_source === "included" && expert.success
          ? `${instance}/package/skills/${expert.data.name}/assets`
          : null;
        const template = assets ? await readMemoryText(root, `${assets}/${file}`)
          ?? (isGoalsFile(file) ? await readMemoryText(root, `${assets}/${file === GOALS_FILE ? LEGACY_GOALS_FILE : GOALS_FILE}`) : null) : null;
        const baseline = template ?? `# ${title}`;
        const hasContent = !!content?.trim() && normalized(content) !== normalized(baseline)
          && (file !== "journal.md" || normalized(content) !== normalized(restoreJournalAnchor(`${baseline}\n\n`)));
        return `${title.slice(5)}: ${hasContent ? "filled" : "not yet"}.`;
      }));
      const purpose = oneLine(expert.data?.description ?? "Expert details unavailable").replace(/\.+$/u, "");
      return `- ${name}: ${purpose}. ${states.join(" ")}`;
    }));
    const content = ["# Your pages", "", ...lines, ""].join("\n");
    if (content !== await readMemoryText(root, indexPath)) await writeMemoryFileAtomically(path.join(root, indexPath), content);
  }).catch((error: unknown) => {
    auditLog("memory.pages_index_update_failed", { error_code: (error as NodeJS.ErrnoException).code ?? "unknown" });
  });
  pending.set(memoryRoot, update);
  void update.finally(() => { if (pending.get(memoryRoot) === update) pending.delete(memoryRoot); }).catch(() => {});
  return update;
}
