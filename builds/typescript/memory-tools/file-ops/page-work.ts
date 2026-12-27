import { createHash } from "node:crypto";
import { lstat, realpath, unlink } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";

import { formatCalendarDate } from "../../calendar-date.js";
import type { ToolContext, ToolDefinition } from "../../contracts.js";
import { commitMemoryPathWithNewFiles, withWorkFileLock, WorkFileConflictError } from "../../git.js";
import { auditLogRequired } from "../../logger.js";
import { writeMemoryFileAtomically } from "../../memory/expert-setup.js";
import { correctJournalEntry, extendJournalEntry, PAGE_JOURNAL_ANCHOR, prependJournalEntry, preservesStartingSnapshots, readJournalPage, readPageJournal, repairReadableJournal, STARTING_SNAPSHOT_EDIT_MESSAGE, type JournalPageOptions } from "../../memory/page-journal.js";
import { resolveMemoryPath, toMemoryRelativePath } from "../../memory/paths.js";
import { readExistingFile, recordWorkFileChange, WorkFileHistoryError } from "../../memory/work-file-history.js";
import { activePageFile, activePageWorkFile, findActiveExpertPages, GOALS_FILE, GOALS_FILE_CONFLICT, isGoalsFile, LEGACY_GOALS_FILE, PAGE_WORK_FILES, refreshYourPages, resolveExpertGoals } from "../../memory/your-pages.js";
import { ToolExecutionFailure, toToolFailure } from "../../tool-error.js";

const maxSentenceLength = 500;
const sentence = z.string().trim().min(1).max(maxSentenceLength).regex(/^[^\r\n\x00-\x1f]+$/u);
const exactEdit = z.object({ find: z.string().min(1), replace: z.string() }).strict();
const maxAdditionalEdits = 10;
const firstPlanPayload = z.object({
  page_id: z.uuid(),
  goals_edits: z.array(exactEdit).max(maxAdditionalEdits).optional(),
  plan_edits: z.array(exactEdit).min(1).max(maxAdditionalEdits),
  starting_point: sentence,
  first_action: sentence,
}).strict();
const firstPlanInputMessages = {
  page_id: "page_id must be the active Expert page UUID.",
  goals_edits: `goals_edits must contain at most ${maxAdditionalEdits} edits, each with nonempty find text and a replace string.`,
  plan_edits: `plan_edits must contain 1–${maxAdditionalEdits} edits, each with nonempty find text and a replace string.`,
  starting_point: `starting_point must be a single line of 1–${maxSentenceLength} characters.`,
  first_action: `first_action must be a single line of 1–${maxSentenceLength} characters.`,
} satisfies Record<keyof z.infer<typeof firstPlanPayload>, string>;
const changePayload = z.object({
  ...exactEdit.shape,
  reviewed_lines: z.array(z.string().min(1).max(200_000)).max(50).optional(),
  additional_edits: z.array(exactEdit).max(maxAdditionalEdits).optional(),
  change: sentence,
  reason: sentence,
  journal_correction: z.object({ entry_contains: z.string().min(1), find: z.string().min(1), replace: z.string().min(1) }).strict().optional(),
}).strict();
const journalEntryBody = z.string().trim().min(1).max(200_000).regex(/^[^\x00-\x08\x0b\x0c\x0e-\x1f]*$/u);
const journalEntry = z.object({
  page_name: z.string().trim().min(1).max(120),
  entry: journalEntryBody,
  extend_entry_contains: z.string().trim().min(1).max(200_000).nullable().optional(),
  show_change_notice: z.boolean().optional(),
}).strict();
const maxRecentJournalEntries = 20;
const journalRead = z.object({
  path: z.string().min(1),
  recent_entries: z.number().int().min(1).max(maxRecentJournalEntries).optional(),
  entry_offset: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
  text_offset: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
}).strict();
const journalRepair = z.object({ path: z.string().min(1), pending_entry: journalEntryBody.optional() }).strict();
const profileFact = z.object({ fact: sentence }).strict();
const profilePath = "me/profile.md";

async function existingProfileFile(memoryRoot: string) {
  const target = path.join(await realpath(memoryRoot), profilePath);
  const details = await lstat(target);
  if (!details.isFile() || details.nlink !== 1 || await realpath(target) !== target) {
    throw new ToolExecutionFailure("invalid_input", "Your Profile is unavailable.");
  }
  return { target, details };
}

async function appendProfileFact(context: ToolContext, input: Record<string, unknown>) {
  const parsed = profileFact.safeParse(input);
  if (!parsed.success) throw new ToolExecutionFailure("invalid_input", "Provide one concise Profile fact on a single line.");
  const { memoryRoot, paaAuthContext, authService, correlationId } = context;
  const relative = profilePath;
  if (!paaAuthContext || !authService) {
    throw new ToolExecutionFailure("permission_denied", "Authorization for Your Profile is unavailable.", false);
  }
  const decision = await authService.authorize({
    actor: paaAuthContext.actor, resource: "memory_file", resource_id: relative, action: "write", correlation_id: correlationId,
  });
  auditLogRequired("memory.profile_authorization", {
    actor_id: paaAuthContext.actor.id, resource: "memory_file", resource_id: relative,
    action: "write", correlation_id: correlationId, allowed: decision.allowed,
  });
  if (!decision.allowed) throw new ToolExecutionFailure("permission_denied", "You don't have permission to write to Your Profile.", false);

  const file = resolveMemoryPath(memoryRoot, relative);
  return withWorkFileLock(memoryRoot, file, async () => {
    const { target, details } = await existingProfileFile(memoryRoot);
    const before = await readExistingFile(target);
    if (!before) throw new ToolExecutionFailure("not_found", "Your Profile is unavailable.");
    const text = before.toString("utf8");
    const line = `- ${parsed.data.fact}`;
    if (text.split(/\r?\n/u).some((entry) => entry.trim() === line)) {
      return { path: relative, status: "already_present" };
    }
    const newline = text.includes("\r\n") ? "\r\n" : "\n";
    const heading = /^## Additional facts\r?\n/mu.exec(text);
    const insertion = heading ? heading.index + heading[0].length : text.length;
    const added = heading ? `${newline}${line}${newline}` : `${newline}${newline}## Additional facts${newline}${newline}${line}${newline}`;
    const next = Buffer.from(text.slice(0, insertion) + added + text.slice(insertion));
    await writeMemoryFileAtomically(target, next, { mode: details.mode & 0o777 });
    await recordWorkFileChange(memoryRoot, target, before, next, "Add a fact to Your Profile", details);
    return { path: relative, status: "saved", fact: parsed.data.fact };
  });
}

function applyExactEdits(text: string, edits: z.infer<typeof exactEdit>[], document: string,
  allowUnchanged?: (find: string) => boolean) {
  const patches = edits.map(({ find, replace }, index) => {
    const start = text.indexOf(find);
    if (start === -1 || start !== text.lastIndexOf(find) || (find === replace && !allowUnchanged?.(find))) {
      throw new ToolExecutionFailure(
        "invalid_input",
        `Edit ${index + 1} to ${document} could not be applied. Each requested change must match exactly one passage and change its wording. Reread ${document} and revise that edit.`,
      );
    }
    return { start, end: start + find.length, replace };
  }).sort((first, second) => second.start - first.start);

  let next = text;
  let boundary = text.length;
  for (const { start, end, replace } of patches) {
    if (end > boundary) throw new ToolExecutionFailure("invalid_input", "The requested passages overlap. Provide disjoint edits.");
    next = next.slice(0, start) + replace + next.slice(end);
    boundary = start;
  }
  return next;
}

// The page templates keep dated history under a level-two Changelog heading.
// An edit confined to that section can intentionally correct a historical fact.
function pageChangelog(text: string) {
  const heading = /^##[ \t]+Changelog[ \t]*$/imu.exec(text);
  if (!heading) return;
  const start = heading.index + heading[0].length;
  const rest = text.slice(start);
  const next = /^#{1,2}[ \t]+/mu.exec(rest);
  const end = start + (next?.index ?? rest.length);
  return { start, end, body: text.slice(start, end) };
}

// A partial correction can leave a conflicting milestone. The same amount
// can also describe a separate commitment, so never replace it automatically.
function activeLines(text: string) {
  const log = pageChangelog(text);
  // Keep original line numbers for a retry, including sections after history.
  const active = log ? text.slice(0, log.start) + log.body.replace(/[^\n]/gu, "") + text.slice(log.end) : text;
  return active.split(/\r?\n/u);
}

const currencyAmount = /\p{Sc}\d+(?:[,.]\d+)*/gu;

function amountCounts(lines: string[]) {
  const counts = new Map<string, number>();
  for (const line of lines) {
    for (const [amount] of line.matchAll(currencyAmount)) {
      counts.set(amount, (counts.get(amount) ?? 0) + 1);
    }
  }
  return counts;
}

function checkRemainingAmounts(before: string, next: string, edits: z.infer<typeof exactEdit>[],
  reviewed: string[], alreadyRead: boolean, progress: ToolContext["pageSaveProgress"]) {
  const original = activeLines(before);
  const updated = activeLines(next);
  const counts = amountCounts(original);
  const after = amountCounts(updated);
  // New uses of an old amount can cancel out removed uses in the file total.
  // Compare amounts within each exact edit too, including equal-length swaps.
  const changed = new Set<string>();
  const touched = new Set<number>();
  for (const { find, replace } of edits) {
    const old = [...find.matchAll(currencyAmount)];
    if (!old.length) continue;
    const replacement: string[] = replace.match(currencyAmount) ?? [];
    const from = amountCounts([find]);
    const to = amountCounts([replace]);
    let line = before.slice(0, before.indexOf(find)).split("\n").length;
    let offset = 0;
    for (const [i, match] of old.entries()) {
      const amount = match[0];
      const replaced = old.length === replacement.length && amount !== replacement[i];
      if (!replaced && (to.get(amount) ?? 0) >= from.get(amount)!) continue;
      line += find.slice(offset, match.index).split("\n").length - 1;
      offset = match.index;
      if (!original[line - 1]?.includes(amount)) continue; // Historical entry.
      changed.add(amount);
      touched.add(line);
    }
  }
  const pending = new Set(progress?.amountLines);
  const unchanged = new Set(updated);
  const missed: string[] = [];
  const quotes: string[] = [];
  let section = 0;
  let sectionLine = 0;
  // An old projected balance may become the new starting balance. Flag
  // references on untouched lines, not the new uses in rewritten passages.
  for (const [index, line] of original.entries()) {
    if (/^##[ \t]+/u.test(line)) {
      section++;
      sectionLine = 0;
    } else if (line.trim()) {
      sectionLine++;
    }
    const outstanding = pending.has(index + 1);
    if (outstanding && touched.has(index + 1)) continue;
    if (!outstanding && !unchanged.has(line)) continue;
    if (reviewed.includes(line) && (!outstanding || touched.size)) continue;
    for (const [amount] of line.matchAll(currencyAmount)) {
      if (outstanding || changed.has(amount) || (after.get(amount) ?? 0) < counts.get(amount)!) {
        pending.add(index + 1);
        const location = section ? ` (section ${section}, nonblank line ${sectionLine})` : "";
        missed.push(`line ${index + 1}${location}`);
        if (alreadyRead && quotes.length < 5 && line.length <= 400) quotes.push(line);
        break;
      }
    }
  }
  if (missed.length) {
    if (progress && !progress.amountLines) {
      progress.amountLines = [...new Set([...touched, ...pending])].sort((a, b) => a - b);
    }
    // Tool failures are audited. Keep the amounts and owner text out of the error.
    throw new ToolExecutionFailure("invalid_input",
      `Nothing saved by this call. A changed currency amount remains on ${missed.slice(0, 10).join(", ")} of the original file. Count sections from the first ## heading. ` +
      "Find the missed reference in assumptions, unknowns, milestones, decisions or checkpoints. Include that line in additional_edits and retry all edits together. " +
      "Only for unrelated amounts that must stay, copy the entire unchanged line into reviewed_lines.",
      true, quotes.length ? { missed_lines: quotes } : undefined);
  }
}

const datedLine = /^[-*] \d{4}-\d{2}-\d{2}\b[^\r\n]*$/u;

function applyPageUpdate(text: string, edits: z.infer<typeof exactEdit>[], title: string) {
  const log = pageChangelog(text);
  const active = (find: string) => {
    const index = text.indexOf(find);
    return !log || index + find.length <= log.start || index >= log.end;
  };
  // A same-day stamp may already be current. Still validate its exact match
  // and disjointness, and require an actual change outside history.
  const changesWork = edits.some(({ find, replace }) => find !== replace && active(find));
  if (!log) return applyExactEdits(text, edits, title, changesWork ? active : undefined);
  if (!edits.some(({ find }) => {
    const index = text.indexOf(find);
    return index < log.start || index + find.length > log.end;
  })) return applyExactEdits(text, edits, title);

  // A model may target yesterday's or today's entry as the anchor for a new
  // line. Keep the original line verbatim, even when both dates are the same.
  const newline = log.body.startsWith("\r\n") ? "\r\n" : "\n";
  const lines = log.body.split(/\r?\n/u);
  const next = applyExactEdits(text, edits.map((edit) => {
    const { find, replace } = edit;
    if (find === replace || !datedLine.test(find) || !datedLine.test(replace) || !lines.includes(find)) return edit;
    return { find, replace: find + newline + replace };
  }), title, changesWork ? active : undefined);

  // Reject ambiguous destructive edits before either the file or Journal is written.
  const after = pageChangelog(next)?.body.split(/\r?\n/u) ?? [];
  let cursor = 0;
  for (const line of lines) {
    if (!datedLine.test(line)) continue;
    const index = after.indexOf(line, cursor);
    if (index < 0) {
      throw new ToolExecutionFailure("invalid_input",
        "Keep earlier Changelog entries intact when updating current work. Add a dated line or correct history separately.");
    }
    cursor = index + 1;
  }
  return next;
}

function isBlankPageWork(content: string): boolean {
  return /^(?:# Your (?:Goals|Plan))?\s*$/u.test(content) || /^\*\*Status:\*\* Not started\r?$/miu.test(content);
}

export function isPagePlanSave(
  toolName: string, input: Record<string, unknown>, memoryRoot: string, pageId: string, pending: boolean,
): boolean {
  if (toolName === "memory_save_first_plan") {
    return input.page_id === pageId || !firstPlanPayload.shape.page_id.safeParse(input.page_id).success;
  }
  if (toolName !== "memory_update_page_work") return false;

  const target = pageWorkPath(input, memoryRoot);
  if (target === `documents/${pageId}/plan.md` || target === `documents/${pageId}/goals.md`
    || target === `documents/${pageId}/spec.md`) return true;
  const targetPage = /^documents\/([^/]+)\/(?:goals|spec|plan)\.md$/u.exec(target ?? "")?.[1];
  return pending && !firstPlanPayload.shape.page_id.safeParse(targetPage).success;
}

export function pageWorkPath(input: Record<string, unknown>, memoryRoot: string): string | undefined {
  if (typeof input.path !== "string") return undefined;
  try {
    return toMemoryRelativePath(memoryRoot, resolveMemoryPath(memoryRoot, input.path));
  } catch {
    return undefined;
  }
}

export function pagePlanDraft(toolName: string, input: Record<string, unknown>): string | undefined {
  const edits = toolName === "memory_save_first_plan"
    ? (Array.isArray(input.plan_edits) ? input.plan_edits : [])
    : [input, ...(Array.isArray(input.additional_edits) ? input.additional_edits : [])];
  const text: string[] = [];
  for (const edit of edits.slice(0, maxAdditionalEdits + 1)) {
    if (!edit || typeof edit !== "object" || typeof edit.replace !== "string") continue;
    const replacement = edit.replace.trim();
    if (replacement && replacement !== edit.find) text.push(replacement);
  }
  return text.join("\n\n").slice(0, 16000) || undefined;
}

export async function readPagePlanRevision(memoryRoot: string, pageId: string): Promise<string> {
  return (await pageRevision(memoryRoot, pageId)).current;
}

async function pageRevision(memoryRoot: string, pageId: string, changes: Change[] = []) {
  const root = await realpath(memoryRoot);
  const folder = path.join(root, "documents", firstPlanPayload.shape.page_id.parse(pageId));
  const goals = await resolveExpertGoals(root, pageId);
  const goalsFiles = goals.status === "conflict" ? [LEGACY_GOALS_FILE, GOALS_FILE] : [goals.name];
  const names = [...goalsFiles, "plan.md", "journal.md"];
  const files = await Promise.all(names.map(async (name) => {
    const file = path.join(folder, name);
    const details = await lstat(file).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (!details) return null;
    if (!details.isFile() || details.nlink !== 1 || await realpath(file) !== file) {
      throw new ToolExecutionFailure("invalid_input", "A page file is unavailable for save recovery.", false);
    }
    const bytes = await readExistingFile(file);
    return bytes && createHash("sha256").update(bytes).digest("hex");
  }));
  function fingerprint(files: (string | null)[]) {
    // Keep pending recovery fingerprints valid for pages still using the legacy path.
    const revision = goalsFiles[0] === LEGACY_GOALS_FILE && goalsFiles.length === 1 ? files : { goalsFiles, files };
    return createHash("sha256").update(JSON.stringify(revision)).digest("hex");
  }

  const current = fingerprint(files);
  // Derive the next revision from the same snapshot. Never adopt an unrelated
  // change by re-reading the whole page after the write.
  for (const change of changes) {
    const index = names.findIndex((name) => path.join(folder, name) === change.file);
    const before = change.before && createHash("sha256").update(change.before).digest("hex");
    if (index === -1 || files[index] !== before) throw new WorkFileConflictError("The page files changed. Review Your Files before retrying.");
    files[index] = createHash("sha256").update(change.next).digest("hex");
  }
  return { current, next: changes.length ? fingerprint(files) : current };
}

async function checkPagePlanRevision(context: ToolContext, pageId: string, changes: Change[] = []) {
  if (!context.pagePlanRevision) return;
  const revision = await pageRevision(context.memoryRoot, pageId, changes);
  if (revision.current !== context.pagePlanRevision) {
    throw new ToolExecutionFailure("execution_failed", "The page files changed. Review Your Files before retrying.", false);
  }
  return revision.next;
}

async function saveFirstPlan(context: ToolContext, input: Record<string, unknown>) {
  const parsed = firstPlanPayload.safeParse(input);
  if (!parsed.success) {
    const invalidFields = new Set(parsed.error.issues.map(issue => issue.path.at(0)));
    const messages = Object.entries(firstPlanInputMessages)
      .filter(([field]) => invalidFields.has(field))
      .map(([, message]) => message);
    if (invalidFields.has(undefined)) messages.push("Use only the fields in the first-plan tool definition.");
    throw new ToolExecutionFailure("invalid_input", messages.join(" "));
  }
  const { page_id, goals_edits = [], plan_edits, starting_point, first_action } = parsed.data;
  const { memoryRoot, paaAuthContext, authService, correlationId } = context;
  const folder = `documents/${page_id}`;
  const planFile = resolveMemoryPath(memoryRoot, `${folder}/plan.md`);

  return withWorkFileLock(memoryRoot, planFile, async () => {
    if (!await activePageWorkFile(memoryRoot, planFile)) {
      throw new ToolExecutionFailure("invalid_input", "Choose an active Expert page for the first plan.");
    }
    const goalsFile = await resolveExpertGoals(memoryRoot, page_id);
    if (goalsFile.status !== "ready") {
      throw new ToolExecutionFailure("invalid_input", goalsFile.status === "conflict" ? GOALS_FILE_CONFLICT : "Your Goals is unavailable for this first plan.");
    }
    const paths = { goals: `${folder}/${goalsFile.name}`, plan: `${folder}/plan.md`, journal: `${folder}/journal.md` };
    if (!paaAuthContext || !authService) {
      throw new ToolExecutionFailure("permission_denied", "Authorization for this first plan is unavailable.", false);
    }
    const writes = goals_edits.length ? Object.values(paths) : [paths.plan, paths.journal];
    for (const relative of writes) {
      const decision = await authService.authorize({
        actor: paaAuthContext.actor, resource: "memory_file", resource_id: relative, action: "write", correlation_id: correlationId,
      });
      auditLogRequired("memory.first_plan_authorization", {
        actor_id: paaAuthContext.actor.id, resource: "memory_file", resource_id: relative, action: "write",
        correlation_id: correlationId, allowed: decision.allowed,
      });
      if (!decision.allowed) {
        throw new ToolExecutionFailure("permission_denied", "You don't have permission to save all the files for this first plan.", false);
      }
    }
    await checkPagePlanRevision(context, page_id);
    const root = await realpath(memoryRoot);
    const journalFile = path.join(root, paths.journal);
    const journal = await readPageJournal(journalFile);
    if (journal.status !== "ok") {
      throw new ToolExecutionFailure("invalid_input", "The Journal is missing or needs repair. No part of the first plan was saved.");
    }
    if (/^## \d{4}-\d{2}-\d{2} - Starting snapshot\r?$/mu.test(journal.content)) {
      return { status: "already_saved", paths, message: "A starting snapshot already exists. Read the saved files before confirming or making changes." };
    }

    async function pageDocument(relative: string) {
      const file = path.join(root, relative);
      const details = await lstat(file);
      if (!details.isFile() || details.nlink !== 1 || await realpath(file) !== file) {
        throw new ToolExecutionFailure("invalid_input", "A file for the first plan is unavailable.");
      }
      const before = await readExistingFile(file);
      if (!before) throw new ToolExecutionFailure("not_found", "A file for the first plan is unavailable.");
      return { file, relative, before };
    }
    const goals = await pageDocument(paths.goals);
    const plan = await pageDocument(paths.plan);
    if (!isBlankPageWork(plan.before.toString("utf8"))) {
      throw new ToolExecutionFailure("invalid_input", "This page already has a plan. Read the current files before proposing an update.");
    }
    const goalsContent = goals.before.toString("utf8");
    const nextGoals = goals_edits.length ? applyExactEdits(goalsContent, goals_edits, PAGE_WORK_FILES[GOALS_FILE]) : goalsContent;
    const nextPlan = applyExactEdits(plan.before.toString("utf8"), plan_edits, PAGE_WORK_FILES["plan.md"]);
    if (isBlankPageWork(nextGoals) || isBlankPageWork(nextPlan)) {
      throw new ToolExecutionFailure("invalid_input", "Finish the reviewed Goals and Plan and update their starter status before saving.");
    }
    const date = context.localDate ?? formatCalendarDate();
    const entry = `## ${date} - Starting snapshot\n\n- Entry: ${starting_point}\n- First action: ${first_action}\n`;
    const changes: Change[] = [
      ...(goals_edits.length ? [{ ...goals, next: Buffer.from(nextGoals) }] : []),
      { ...plan, next: Buffer.from(nextPlan) },
      { file: journalFile, relative: paths.journal, before: journal.bytes, next: Buffer.from(prependJournalEntry(journal.content, entry)) },
    ];
    await savePageChanges(memoryRoot, `Save the first plan and starting snapshot for ${folder}`, changes);
    await refreshYourPages(memoryRoot);
    return { status: "saved", paths, goals_changed: goals_edits.length > 0,
      snapshot_saved: true, starting_point, first_action };
  }, true);
}

// Only called for an unchanged revision written by this request. Preserve the
// earlier change and its reason, including when the second save follows a restart.
function combinePageUpdate(content: string, name: keyof typeof PAGE_WORK_FILES, change: string, reason: string) {
  const start = content.search(/^## \d{4}-\d{2}-\d{2}\b/mu);
  if (start < 0) return;
  const previous = /^## (\d{4}-\d{2}-\d{2}) - (Your Goals and Your Plan|Your Goals|Your Plan) updated(\r?\n)\r?\n- Context: ([^\r\n]+)\r?\n- Entry: ([^\r\n]+)\r?\n- Signals:((?:\r?\n  - Change: [^\r\n]+\r?\n    Reason: [^\r\n]+)+)/u.exec(content.slice(start));
  if (!previous) return;
  const [entry, date, title, newline, files, summary, signals] = previous;
  const goals = name === "plan.md" ? files.split(", ")[0] : name;
  const paired = title !== PAGE_WORK_FILES[name];
  // Single updates have no document label. Add it once when extending the entry.
  const labeled = signals.split(newline + "  - Change: ").length === 2
    ? signals.replace("  - Change: ", `  - Change: ${title} — `) : signals;
  const combined = [
    `## ${date} - ${paired ? "Your Goals and Your Plan" : title} updated`, "",
    `- Context: ${paired ? goals + ", plan.md" : files}`,
    `- Entry: ${summary}`,
    `- Signals:${labeled}`,
    `  - Change: ${PAGE_WORK_FILES[name]} — ${change}`, `    Reason: ${reason}`,
  ].join(newline);
  return content.slice(0, start) + combined + content.slice(start + entry.length);
}

export async function updatePageWork(context: ToolContext, file: string, input: Record<string, unknown>) {
  const { memoryRoot } = context;
  const { path: _filePath, ...fields } = input;
  const parsed = changePayload.safeParse(fields);
  const requestedName = path.basename(file);
  if (!parsed.success || (!isGoalsFile(requestedName) && requestedName !== "plan.md")) {
    throw new ToolExecutionFailure("invalid_input", "Choose Goals or Plan and include an exact edit, a change and a reason.");
  }
  const page = await activePageWorkFile(memoryRoot, file);
  if (!page) throw new ToolExecutionFailure("invalid_input", "Choose Goals or Plan on an active Expert page.");
  const { find, replace, change, reason, journal_correction, additional_edits = [] } = parsed.data;
  return withWorkFileLock(memoryRoot, file, async () => {
    let name: keyof typeof PAGE_WORK_FILES = "plan.md";
    if (isGoalsFile(requestedName)) {
      const goals = await resolveExpertGoals(memoryRoot, page.id);
      if (goals.status !== "ready") {
        throw new ToolExecutionFailure("invalid_input", goals.status === "conflict" ? GOALS_FILE_CONFLICT : "Your Goals is unavailable.");
      }
      name = goals.name;
    }
    const root = await realpath(memoryRoot);
    const relative = toMemoryRelativePath(memoryRoot, path.join(path.dirname(file), name));
    const target = path.join(root, relative);
    if (await realpath(target) !== target) throw new ToolExecutionFailure("invalid_input", "That page file is unavailable.");
    const details = await lstat(target);
    if (!details.isFile() || details.nlink !== 1) throw new ToolExecutionFailure("invalid_input", "That page file is unavailable.");
    const before = await readExistingFile(target);
    if (!before) throw new ToolExecutionFailure("not_found", "That page file is unavailable.");
    const title = PAGE_WORK_FILES[name];
    const original = before.toString("utf8");
    const edits = [{ find, replace }, ...additional_edits];
    const updated = applyPageUpdate(original, edits, title);
    // An exact, validated keep-as-is edit also quotes the reviewed line.
    // A fragment cannot exempt the rest of that line.
    const kept = edits.filter(edit => edit.find === edit.replace).map(edit => edit.find);
    const reviewed = [...(parsed.data.reviewed_lines ?? []), ...kept];
    const read = context.pageSaveProgress?.readFile;
    checkRemainingAmounts(original, updated, edits, reviewed, read?.path === relative && read.content === original, context.pageSaveProgress);
    const next = Buffer.from(updated);
    const journalFile = path.join(path.dirname(target), "journal.md");
    const journal = await readPageJournal(journalFile);
    if (journal.status === "unreadable" || journal.status === "needs_repair") {
      throw new ToolExecutionFailure("execution_failed", "The page journal needs repair before this change can be saved. Use memory_repair_page_journal.");
    }
    const currentJournal = "content" in journal ? journal.content : "";
    const journalStructure = /(?:^|\n)(?:## |<!-- New entries go directly below this line)/u;
    if (journal_correction && (journalStructure.test(journal_correction.find) || journalStructure.test(journal_correction.replace))) {
      throw new ToolExecutionFailure("invalid_input", "Keep the journal correction within the body of the original entry.");
    }
    const correction = journal_correction && correctJournalEntry(currentJournal,
      journal_correction.entry_contains, journal_correction.find, journal_correction.replace);
    if (journal_correction && correction === null) {
      throw new ToolExecutionFailure("invalid_input", "Goals, Plan and Journal stayed unchanged. Read the journal and retry with journal_correction: identify one dated entry with entry_contains and copy the exact wording to correct from that entry.");
    }
    const date = context.localDate ?? formatCalendarDate();
    const entry = `## ${date} - ${title} updated\n\n- Context: ${name}\n- Entry: ${reason}\n- Signals:\n  - Change: ${change}\n    Reason: ${reason}\n`;
    const correctExistingEntry = correction != null && preservesStartingSnapshots(currentJournal, correction);
    const progress = context.pageSaveProgress;
    const combined = !journal_correction && progress?.combineJournal
      ? combinePageUpdate(currentJournal, name, change, reason) : undefined;
    const journalNext = Buffer.from(correctExistingEntry ? correction : combined ?? prependJournalEntry(currentJournal, entry));
    const journalRelative = path.posix.join(path.posix.dirname(relative), "journal.md");
    await saveTrackedChanges(context, page.id, `Update ${relative} and record the change`, [
      { file: target, relative, before, next },
      { file: journalFile, relative: journalRelative, before: "bytes" in journal ? journal.bytes : null, next: journalNext },
    ]);
    if (progress) progress.wroteAutoEntry = !correctExistingEntry;
    await refreshYourPages(memoryRoot);
    return {
      path: relative, page_change: { page: page.name, document: title, change }, journal_path: journalRelative,
      journal_update: correctExistingEntry ? "corrected_entry" : "dated_change",
    };
  }, true);
}

function journalBody(entry: string) {
  return entry.replace(/\r\n?/gu, "\n").replace(/\n/gu, "\n  ");
}

function checkInEntry(date: string, body: string) {
  return `## ${date} - Check-in\n\n- Entry: ${body}\n`;
}

async function authorizeJournalWrite(context: ToolContext, relative: string) {
  const { paaAuthContext, authService, correlationId } = context;
  if (!paaAuthContext || !authService) {
    throw new ToolExecutionFailure("permission_denied", "Authorization for this Journal is unavailable.", false);
  }
  const decision = await authService.authorize({
    actor: paaAuthContext.actor, resource: "memory_file", resource_id: relative, action: "write", correlation_id: correlationId,
  });
  auditLogRequired("memory.journal_authorization", {
    actor_id: paaAuthContext.actor.id, resource: "memory_file", resource_id: relative,
    action: "write", correlation_id: correlationId, allowed: decision.allowed,
  });
  if (!decision.allowed) throw new ToolExecutionFailure("permission_denied", "You don't have permission to write to this Journal.", false);
}

export async function repairPageJournal(context: ToolContext, file: string, pendingEntry?: string) {
  const { memoryRoot } = context;
  if (path.basename(file) !== "journal.md" || !await activePageFile(memoryRoot, file)) {
    throw new ToolExecutionFailure("invalid_input", "Choose the journal of an active Expert page.");
  }
  return withWorkFileLock(memoryRoot, file, async () => {
    const root = await realpath(memoryRoot);
    const relative = toMemoryRelativePath(memoryRoot, file);
    if (pendingEntry) await authorizeJournalWrite(context, relative);
    const target = path.join(root, relative);
    if (await realpath(path.dirname(target)) !== path.dirname(target)) {
      throw new ToolExecutionFailure("invalid_input", "That journal location is unavailable.");
    }
    const journal = await readPageJournal(target);
    if (journal.status === "ok") return { path: relative, status: "ok" };
    const template = `# Your Journal\n\n${PAGE_JOURNAL_ANCHOR}\n`;
    if (journal.status === "unreadable") {
      const now = new Date();
      const date = context.localDate ?? formatCalendarDate(now);
      const content = pendingEntry ? prependJournalEntry(template, checkInEntry(date, journalBody(pendingEntry))) : template;
      // A retry with the same dated check-in addresses the same recovery file.
      const stamp = pendingEntry
        ? `${date}-${createHash("sha256").update(content).digest("hex").slice(0, 16)}`
        : now.toISOString().replace(/[:.]/gu, "-");
      const backup = target.replace(/\.md$/u, `-recovery-${stamp}.md`);
      const backupRelative = path.relative(root, backup).split(path.sep).join("/");
      const bytes = Buffer.from(content);
      const existing = pendingEntry ? await readPendingRecovery(context, backupRelative, backup, bytes) : false;
      if (!existing) {
        await savePageChanges(memoryRoot, `Create journal recovery file for ${relative}`, [
          { file: backup, relative: backupRelative, before: null, next: bytes },
        ]);
      }
      return { path: relative, status: "unreadable", recovery_path: backupRelative,
        ...(pendingEntry ? { pending_entry_saved: true } : {}),
        message: pendingEntry
          ? "The new entry is saved in the recovery file. The original journal is still in place."
          : "The original journal is still in place. A new recovery file is available. Skip the page summary until the original journal is repaired." };
    }
    const next = Buffer.from("content" in journal ? repairReadableJournal(journal.content) : template);
    await savePageChanges(memoryRoot, `Repair ${relative}`, [
      { file: target, relative, before: "bytes" in journal ? journal.bytes : null, next },
    ]);
    await refreshYourPages(memoryRoot);
    return { path: relative, status: "repaired", message: "Journal structure restored. Existing entry wording was kept." };
  }, true);
}

async function readPendingRecovery(context: ToolContext, relative: string, file: string, expected: Buffer) {
  await authorizeJournalWrite(context, relative);
  const recovery = await readPageJournal(file);
  if (recovery.status === "missing") return false;
  if (recovery.status === "ok" && recovery.bytes.equals(expected)) return true;
  throw new ToolExecutionFailure("invalid_input", "The recovery file already exists with different content. The original and the recovery file were left intact.");
}

async function appendPageJournal(context: ToolContext, input: Record<string, unknown>) {
  const parsed = journalEntry.safeParse(input);
  if (!parsed.success) throw new ToolExecutionFailure("invalid_input", "Provide the destination Expert page name and one Journal entry.");
  const { page_name, entry, extend_entry_contains, show_change_notice = true } = parsed.data;
  if (/^(?:#{1,6}[\t ]+\d{4}-\d{2}-\d{2}\b|-[\t ]+Entry:)/iu.test(entry)) {
    throw new ToolExecutionFailure("invalid_input", "Send only the new entry text or additional detail. BrainDrive supplies the dated heading and Entry label.");
  }
  const { memoryRoot } = context;
  const matches = await findActiveExpertPages(memoryRoot, page_name);
  if (matches.length !== 1) {
    throw new ToolExecutionFailure("invalid_input", "Choose one active Expert by its exact page name before saving the Journal entry.");
  }
  const page = matches[0]!;
  const relative = `documents/${page.id}/journal.md`;
  const journalFile = resolveMemoryPath(memoryRoot, relative);

  return withWorkFileLock(memoryRoot, journalFile, async () => {
    await authorizeJournalWrite(context, relative);

    const current = await activePageWorkFile(memoryRoot, journalFile);
    if (!current || current.expert_instance_id !== page.expert_instance_id || current.name !== page.name) {
      throw new ToolExecutionFailure("invalid_input", "The destination Expert changed. Choose the page again.");
    }
    const target = path.join(await realpath(memoryRoot), relative);
    const journal = await readPageJournal(target);
    if (journal.status !== "ok") {
      throw new ToolExecutionFailure("invalid_input", "The destination Journal is missing or needs repair. Open it before saving.");
    }
    const date = context.localDate ?? formatCalendarDate();
    const body = journalBody(entry);
    const next = extend_entry_contains
      ? extendJournalEntry(journal.content, extend_entry_contains, body)
      : prependJournalEntry(journal.content, checkInEntry(date, body));
    if (next === null) {
      throw new ToolExecutionFailure("invalid_input", "The exact quote must identify one Journal entry. Read the Journal and retry the extension or ask the owner to identify the entry.");
    }
    if (!preservesStartingSnapshots(journal.content, next)) {
      throw new ToolExecutionFailure("invalid_input", STARTING_SNAPSHOT_EDIT_MESSAGE);
    }
    if (next === journal.content) return { path: relative, status: "already_present" };
    const message = extend_entry_contains ? `Extend Journal entry in ${relative}` : `Add Journal entry to ${relative}`;
    await saveTrackedChanges(context, page.id, message, [
      { file: target, relative, before: journal.bytes, next: Buffer.from(next) },
    ]);
    await refreshYourPages(memoryRoot);
    if (!show_change_notice) return { path: relative, status: "saved" };
    return { path: relative, page_change: { page: current.name, document: PAGE_WORK_FILES["journal.md"], change: entry } };
  }, true);
}

type Change = { file: string; relative: string; before: Buffer | null; next: Buffer };

async function saveTrackedChanges(context: ToolContext, pageId: string, message: string, changes: Change[]) {
  const { memoryRoot, pageSaveProgress } = context;
  if (pageSaveProgress && pageSaveProgress.pageId !== pageId) {
    throw new ToolExecutionFailure("invalid_input", "Finish the pending save on its original page.", false);
  }
  const next = await checkPagePlanRevision(context, pageId, changes);
  await savePageChanges(memoryRoot, message, changes);
  if (pageSaveProgress) pageSaveProgress.committedRevision = next;
}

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

export async function readActivePageJournal(memoryRoot: string, file: string, options: JournalPageOptions = {}) {
  const relative = toMemoryRelativePath(memoryRoot, file);
  const journal = await readPageJournal(path.join(await realpath(memoryRoot), relative));
  if (journal.status === "ok" && "content" in journal) {
    return { path: file, ...readJournalPage(journal.content, options) };
  }
  return { path: relative, journal_status: journal.status,
    message: "This journal needs attention. Use memory_repair_page_journal before using it to summarize the page." };
}

function pageWorkToolFailure(error: unknown): ToolExecutionFailure {
  if (error instanceof WorkFileConflictError || error instanceof WorkFileHistoryError) {
    return new ToolExecutionFailure("execution_failed", error.message);
  }
  return toToolFailure(error);
}

export function pageWorkTools(): ToolDefinition[] {
  return [
    {
      name: "memory_save_first_plan",
      description: "After the owner confirms their first Expert plan, save Your Goals, Your Plan and one dated Your Journal starting snapshot together. Verify any derived amounts in the proposed edits before saving. Use the current page ID and exact edits from the files. Omit goals_edits only when reviewed Goals are already saved and need no changes. Confirm the snapshot only when the result says snapshot_saved.",
      requiresApproval: true,
      readOnly: false,
      inputSchema: {
        type: "object", additionalProperties: false,
        properties: {
          page_id: { type: "string", description: "The active Expert page UUID from the current project." },
          goals_edits: {
            type: "array", maxItems: maxAdditionalEdits,
            description: "Disjoint exact edits to Your Goals, including any starter status, date and changelog changes.",
            items: { type: "object", properties: { find: { type: "string" }, replace: { type: "string" } },
              required: ["find", "replace"], additionalProperties: false },
          },
          plan_edits: {
            type: "array", minItems: 1, maxItems: maxAdditionalEdits,
            description: "Disjoint exact edits to Your Plan, including any starter status, date and changelog changes. For timed actions with an owner-stated time limit, include a separate Available time line with the total, scope and exclusivity, alongside the action's duration.",
            items: { type: "object", properties: { find: { type: "string" }, replace: { type: "string" } },
              required: ["find", "replace"], additionalProperties: false },
          },
          starting_point: { type: "string", minLength: 1, maxLength: maxSentenceLength, description: "The owner's reviewed goal, baseline and key constraints on one line without line breaks." },
          first_action: { type: "string", minLength: 1, maxLength: maxSentenceLength, description: "The owner's first agreed action on one line without line breaks." },
        },
        required: ["page_id", "plan_edits", "starting_point", "first_action"],
      },
      execute: async (context, input) => {
        try {
          return await saveFirstPlan(context, input);
        } catch (error) {
          throw pageWorkToolFailure(error);
        }
      },
    },
    {
      name: "memory_read_profile",
      description: "Read Your Profile for relevant owner context before an interview or planning reply. This opens me/profile.md and takes no arguments.",
      requiresApproval: false,
      readOnly: true,
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      execute: async (context, input) => {
        if (Object.keys(input).length !== 0) {
          throw new ToolExecutionFailure("invalid_input", "Call memory_read_profile without arguments.");
        }
        const { target } = await existingProfileFile(context.memoryRoot);
        const content = await readExistingFile(target);
        if (!content) throw new ToolExecutionFailure("not_found", "Your Profile is unavailable.");
        return { path: profilePath, content: content.toString("utf8") };
      },
    },
    {
      name: "memory_append_profile_fact",
      description: "Save one new durable fact or preference the owner just stated that is useful across pages. Use in the same turn before giving the interview or planning reply. Read Your Profile to avoid duplicates or conflicts. This adds a line to Your Profile and preserves existing entries.",
      requiresApproval: true,
      readOnly: false,
      inputSchema: { type: "object", properties: {
        fact: { type: "string", maxLength: 500, description: "One grounded fact, on one line, in the owner's terms. Omit temporary, sensitive, inferred, or conflicting information." },
      }, required: ["fact"], additionalProperties: false },
      execute: async (context, input) => {
        try {
          return await appendProfileFact(context, input);
        } catch (error) {
          throw pageWorkToolFailure(error);
        }
      },
    },
    {
      name: "memory_append_page_journal",
      description: "Save a new Journal entry or extend an existing one on the exact Expert page. A follow-up detail about the same event belongs to the existing check-in. Pass an exact quote from that entry and only the new detail. Use null for extend_entry_contains only for a separate new entry. The result identifies the saved destination.",
      requiresApproval: true,
      readOnly: false,
      inputSchema: { type: "object", properties: {
        page_name: { type: "string", maxLength: 120, description: "Exact displayed destination page name." },
        entry: { type: "string", maxLength: 200_000, description: "Only the new body text or additional detail in the owner's words. BrainDrive adds the dated heading and Entry label." },
        extend_entry_contains: { type: ["string", "null"], minLength: 1, maxLength: 200_000, description: "For the same check-in, an exact quote unique to the existing entry. For a separate entry, including a correction to a starting snapshot, use null." },
        show_change_notice: { type: "boolean", description: "Choose whether to include a change card. Use false for a quiet write under the current skill, and true when the change should be shown. A quiet success returns the path and status." },
      }, required: ["page_name", "entry", "extend_entry_contains", "show_change_notice"], additionalProperties: false },
      execute: async (context, input) => {
        try {
          return await appendPageJournal(context, input);
        } catch (error) {
          throw pageWorkToolFailure(error);
        }
      },
    },
    {
      name: "memory_read_page_journal",
      description: "Read a bounded portion of an active Expert page's Journal. Start with the newest entries. If needed for this task, pass the returned next_page fields with the same path for more. Returns a repair status in place of malformed content.",
      requiresApproval: false,
      readOnly: true,
      inputSchema: {
        type: "object", additionalProperties: false,
        properties: {
          path: { type: "string" },
          recent_entries: {
            type: "integer", minimum: 1, maximum: maxRecentJournalEntries,
            description: "Number of entries to read per group. Defaults to the five newest entries on the first read.",
          },
          entry_offset: { type: "integer", minimum: 0, description: "Use the value returned in next_page." },
          text_offset: { type: "integer", minimum: 0, description: "Use the value returned in next_page to continue a large entry." },
        },
        required: ["path"],
      },
      execute: async (context, input) => {
        const parsed = journalRead.safeParse(input);
        if (!parsed.success) {
          throw new ToolExecutionFailure("invalid_input", `Provide a Journal path and optionally 1–${maxRecentJournalEntries} recent entries.`);
        }
        const file = resolveMemoryPath(context.memoryRoot, parsed.data.path);
        if (path.basename(file) !== "journal.md" || !await activePageFile(context.memoryRoot, file)) {
          throw new ToolExecutionFailure("invalid_input", "Choose the journal of an active Expert page.");
        }
        return readActivePageJournal(context.memoryRoot, file, parsed.data);
      },
    },
    {
      name: "memory_update_page_work",
      description: "Apply a targeted update to an Expert page's existing Goals or Plan. Read it first. For corrections check every occurrence of the old figures, including dates in assumptions and unknowns, stopping points in milestones, decisions and review triggers. Use unique exact passages from the current file. Saves all edits and the journal reason together and returns a BrainDrive change notice. Paired Goals and Plan updates in one request automatically share a dated entry.",
      requiresApproval: true,
      readOnly: false,
      inputSchema: {
        type: "object",
        properties: {
          path: { type: "string", description: "Exact Memory path returned for this page's Goals or Plan." },
          reviewed_lines: {
            type: "array", maxItems: 50, items: { type: "string", minLength: 1, maxLength: 200_000 },
            description: "Only for intentional exceptions after a partial amount warning. Quote each complete unchanged line that must keep its amount. Use additional_edits for stale references.",
          },
          find: { type: "string", description: "One exact passage from the current file." },
          replace: { type: "string" },
          additional_edits: {
            type: "array", maxItems: maxAdditionalEdits,
            description: "Disjoint edits to the same original file. Append dated Changelog entries. A dated line replacing another during a work update is added after it.",
            items: {
              type: "object", properties: { find: { type: "string" }, replace: { type: "string" } },
              required: ["find", "replace"], additionalProperties: false,
            },
          },
          change: { type: "string", description: "Concise specific change in the owner's terms.", maxLength: 500 },
          reason: { type: "string", description: "What the owner said that prompted this change.", maxLength: 500 },
          journal_correction: {
            type: "object", description: "For a correction to an existing check-in and its matching file, identify one dated entry and change all exact occurrences of the old fact in that entry. Keep this field when retrying a check-in correction. For a starting snapshot or a later decision, omit this field and record the correction or decision in change and reason so it appears in a new dated entry.",
            properties: {
              entry_contains: { type: "string", description: "Exact distinctive wording from the intended entry, such as its check-in name." },
              find: { type: "string", description: "Exact wording of the old fact inside the intended entry." },
              replace: { type: "string", description: "Corrected wording without any details the owner asked to omit." },
            },
            required: ["entry_contains", "find", "replace"], additionalProperties: false,
          },
        },
        required: ["path", "find", "replace", "change", "reason"],
        additionalProperties: false,
      },
      execute: async (context, input) => {
        try {
          return await updatePageWork(context, resolveMemoryPath(context.memoryRoot, String(input.path ?? "")), input);
        } catch (error) {
          throw pageWorkToolFailure(error);
        }
      },
    },
    {
      name: "memory_repair_page_journal",
      description: "Restore an Expert page Journal that needs attention. Preserves readable wording. If the original is unreadable, creates a recovery file and can save an authorized new check-in there as pending_entry. If the original is readable, repair it first and then save the check-in with the usual Journal tool.",
      requiresApproval: true,
      readOnly: false,
      inputSchema: { type: "object", properties: {
        path: { type: "string" },
        pending_entry: { type: "string", maxLength: 200_000, description: "An authorized new check-in to save only if the original is unreadable. Omit for advice and repairs without a new entry." },
      }, required: ["path"], additionalProperties: false },
      execute: async (context, input) => {
        try {
          const parsed = journalRepair.safeParse(input);
          if (!parsed.success) throw new ToolExecutionFailure("invalid_input", "Provide a Journal path and optionally one pending entry.");
          const { path: requested, pending_entry } = parsed.data;
          return await repairPageJournal(context, resolveMemoryPath(context.memoryRoot, requested), pending_entry);
        } catch (error) {
          throw pageWorkToolFailure(error);
        }
      },
    },
  ];
}
