import { lstat, realpath, unlink } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";

import type { ToolContext } from "../../contracts.js";
import { commitMemoryPathWithNewFiles, withWorkFileLock } from "../../git.js";
import { writeMemoryFileAtomically } from "../../memory/expert-setup.js";
import { PAGE_JOURNAL_ANCHOR, prependJournalEntry, readPageJournal, repairReadableJournal } from "../../memory/page-journal.js";
import { toMemoryRelativePath } from "../../memory/paths.js";
import { readExistingFile, WorkFileHistoryError } from "../../memory/work-file-history.js";
import { activePageFile, PAGE_WORK_FILES, refreshYourPages } from "../../memory/your-pages.js";
import { ToolExecutionFailure } from "../../tool-error.js";

const sentence = z.string().trim().min(1).max(500).regex(/^[^\r\n\x00-\x1f]+$/u);
const changePayload = z.object({
  find: z.string().min(1),
  replace: z.string(),
  change: sentence,
  reason: sentence,
}).strict();

export async function updatePageWork(context: ToolContext, file: string, input: Record<string, unknown>) {
  const { memoryRoot } = context;
  const { path: _filePath, ...fields } = input;
  const parsed = changePayload.safeParse(fields);
  const name = path.basename(file);
  if (!parsed.success || (name !== "spec.md" && name !== "plan.md") || !await activePageFile(memoryRoot, file)) {
    throw new ToolExecutionFailure("invalid_input", "Choose Goals or Plan on an active Expert page and include an exact edit, a change and a reason.");
  }
  const { find, replace, change, reason } = parsed.data;
  return withWorkFileLock(memoryRoot, file, async () => {
    const root = await realpath(memoryRoot);
    const relative = toMemoryRelativePath(memoryRoot, file);
    const target = path.join(root, relative);
    if (await realpath(target) !== target) throw new ToolExecutionFailure("invalid_input", "That page file is unavailable.");
    const details = await lstat(target);
    if (!details.isFile() || details.nlink !== 1) throw new ToolExecutionFailure("invalid_input", "That page file is unavailable.");
    const before = await readExistingFile(target);
    const original = before?.toString("utf8") ?? "";
    const start = original.indexOf(find);
    if (start === -1 || start !== original.lastIndexOf(find) || find === replace || !before) {
      throw new ToolExecutionFailure("invalid_input", "The requested change must match exactly one passage and change its wording.");
    }
    const next = Buffer.from(original.slice(0, start) + replace + original.slice(start + find.length));
    const journalFile = path.join(path.dirname(target), "journal.md");
    const journal = await readPageJournal(journalFile);
    if (journal.status === "unreadable" || journal.status === "needs_repair") {
      throw new ToolExecutionFailure("execution_failed", "The page journal needs repair before this change can be saved. Use memory_repair_page_journal.");
    }
    const title = PAGE_WORK_FILES[name];
    const date = new Date().toISOString().slice(0, 10);
    const entry = `## ${date} - ${title} updated\n\n- Context: ${name}\n- Entry: ${reason}\n- Signals:\n  - Change: ${change}. Reason: ${reason}\n`;
    const journalNext = Buffer.from(prependJournalEntry("content" in journal ? journal.content : "", entry));
    const journalRelative = path.posix.join(path.posix.dirname(relative), "journal.md");
    await savePageChanges(memoryRoot, `Update ${relative} and record the change`, [
      { file: target, relative, before, next },
      { file: journalFile, relative: journalRelative, before: "bytes" in journal ? journal.bytes : null, next: journalNext },
    ]);
    await refreshYourPages(memoryRoot);
    return { path: relative, page_change: { document: title, change }, journal_path: journalRelative };
  }, true);
}

export async function repairPageJournal(context: ToolContext, file: string) {
  const { memoryRoot } = context;
  if (path.basename(file) !== "journal.md" || !await activePageFile(memoryRoot, file)) {
    throw new ToolExecutionFailure("invalid_input", "Choose the journal of an active Expert page.");
  }
  return withWorkFileLock(memoryRoot, file, async () => {
    const root = await realpath(memoryRoot);
    const relative = toMemoryRelativePath(memoryRoot, file);
    const target = path.join(root, relative);
    if (await realpath(path.dirname(target)) !== path.dirname(target)) {
      throw new ToolExecutionFailure("invalid_input", "That journal location is unavailable.");
    }
    const journal = await readPageJournal(target);
    if (journal.status === "ok") return { path: relative, status: "ok" };
    const template = `# Your Journal\n\n${PAGE_JOURNAL_ANCHOR}\n`;
    if (journal.status === "unreadable") {
      const stamp = new Date().toISOString().replace(/[:.]/gu, "-");
      const backup = target.replace(/\.md$/u, `-recovery-${stamp}.md`);
      const backupRelative = path.relative(root, backup).split(path.sep).join("/");
      await savePageChanges(memoryRoot, `Create journal recovery file for ${relative}`, [
        { file: backup, relative: backupRelative, before: null, next: Buffer.from(template) },
      ]);
      return { path: relative, status: "unreadable", recovery_path: backupRelative,
        message: "The original journal is still in place. A new recovery file is available. Skip the page summary until the original journal is repaired." };
    }
    const next = Buffer.from("content" in journal ? repairReadableJournal(journal.content) : template);
    await savePageChanges(memoryRoot, `Repair ${relative}`, [
      { file: target, relative, before: "bytes" in journal ? journal.bytes : null, next },
    ]);
    await refreshYourPages(memoryRoot);
    return { path: relative, status: "repaired", message: "Journal structure restored. Existing entry wording was kept." };
  }, true);
}

type Change = { file: string; relative: string; before: Buffer | null; next: Buffer };

async function savePageChanges(memoryRoot: string, message: string, changes: Change[]): Promise<void> {
  const written: Array<Change & { mode?: number }> = [];
  try {
    for (const change of changes) {
      const details = change.before ? await lstat(change.file) : undefined;
      const mode = details && (details.mode & 0o777);
      if (change.before && !(await readExistingFile(change.file))?.equals(change.before)) {
        throw new WorkFileHistoryError("A page file changed while it was being saved. Try again.");
      }
      await writeMemoryFileAtomically(change.file, change.next, { exclusive: change.before === null, mode });
      written.push({ ...change, mode });
    }
    const [first, ...others] = changes.map(({ relative }) => relative);
    await commitMemoryPathWithNewFiles(memoryRoot, message, first, ...others);
  } catch {
    for (const { file, before, next, mode } of written.reverse()) {
      if (!(await readExistingFile(file))?.equals(next)) continue;
      if (before) await writeMemoryFileAtomically(file, before, { mode });
      else await unlink(file);
    }
    throw new WorkFileHistoryError("The page change could not be saved to history. Try again.");
  }
}
