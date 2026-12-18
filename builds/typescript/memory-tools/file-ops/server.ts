import path from "node:path";
import { access, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";

import type { ToolContext, ToolDefinition } from "../../contracts.js";
import { commitMemoryChange, withWorkFileLock, WorkFileConflictError } from "../../git.js";
import { auditLog } from "../../logger.js";
import { removeProjectIndexEntry } from "../../memory/folder-index.js";
import { writeMemoryFileAtomically } from "../../memory/expert-setup.js";
import { preservesStartingSnapshots, STARTING_SNAPSHOT_EDIT_MESSAGE } from "../../memory/page-journal.js";
import { deleteWorkPath, readExistingFile, recordWorkFileChange, WorkFileHistoryError } from "../../memory/work-file-history.js";
import { isReservedMemoryPath, resolveMemoryPath, toMemoryRelativePath } from "../../memory/paths.js";
import { activePageFile, activePageWorkFile, GOALS_FILE_CONFLICT, isGoalsFile, refreshYourPages, resolveExpertGoals } from "../../memory/your-pages.js";
import { ToolExecutionFailure, toToolFailure } from "../../tool-error.js";
import { pageWorkTools, readActivePageJournal } from "./page-work.js";

const SEARCH_EXCLUDED_ROOTS = new Set(["diagnostics"]);
const MAX_SEARCH_MATCHES = 50;
const MAX_SEARCH_MATCH_CONTENT_CHARS = 500;
const MAX_SEARCH_TOTAL_CONTENT_CHARS = 20_000;

export async function expertGoalsTarget(memoryRoot: string, file: string, mode: "read" | "write" | "delete") {
  if (!isGoalsFile(path.basename(file))) return file;
  const page = await activePageWorkFile(memoryRoot, file);
  if (!page) return file;
  const goals = await resolveExpertGoals(memoryRoot, page.id);
  if (goals.status === "unavailable") throw new ToolExecutionFailure("invalid_input", "Your Goals is unavailable.");
  if (goals.status === "conflict" && mode !== "read") throw new ToolExecutionFailure("invalid_input", GOALS_FILE_CONFLICT);
  if (mode === "delete" || goals.status === "conflict" || (mode === "read" && goals.status === "missing")) return file;
  return path.join(path.dirname(file), goals.name);
}

async function readTool(context: ToolContext, input: Record<string, unknown>): Promise<unknown> {
  const targetPath = String(input.path ?? "");
  try {
    const absolutePath = await expertGoalsTarget(context.memoryRoot, resolveToolPath(context, targetPath), "read");
    if (path.basename(absolutePath) === "journal.md" && await activePageFile(context.memoryRoot, absolutePath)) {
      return await readActivePageJournal(context.memoryRoot, absolutePath);
    }
    const details = await stat(absolutePath);
    if (details.isDirectory()) {
      throw new ToolExecutionFailure(
        "invalid_input",
        "Requested path is a directory; use memory_list to inspect it",
      );
    }
    const content = await readFile(absolutePath, "utf8");
    return { path: absolutePath, content };
  } catch (error) {
    const failure = toToolFailure(error);
    if (failure.code === "not_found") {
      throw new ToolExecutionFailure(
        failure.code,
        "The requested file could not be found. This read did not change any files.",
        failure.recoverable,
      );
    }
    throw failure;
  }
}

async function writeTool(context: ToolContext, input: Record<string, unknown>): Promise<unknown> {
  const targetPath = String(input.path ?? "");
  const content = String(input.content ?? "");

  try {
    let absolutePath = resolveToolPath(context, targetPath);
    const isPageFile = await activePageFile(context.memoryRoot, absolutePath);
    await withWorkFileLock(context.memoryRoot, absolutePath, async (isWorkFile) => {
      absolutePath = await expertGoalsTarget(context.memoryRoot, absolutePath, "write");
      if (isWorkFile) {
        await saveWorkFile(context, absolutePath, await readExistingFile(absolutePath), content, "Write");
      } else {
        await mkdir(path.dirname(absolutePath), { recursive: true });
        await writeFile(absolutePath, content, "utf8");
        await commitMemoryChange(context.memoryRoot, `Write ${toMemoryRelativePath(context.memoryRoot, absolutePath)}`);
      }
    }, isPageFile);
    if (isPageFile) await refreshYourPages(context.memoryRoot);
    auditLog("memory.write", {
      action: "file.write",
      path: absolutePath,
      correlation_id: context.correlationId,
    });
    return { path: absolutePath, bytes_written: Buffer.byteLength(content) };
  } catch (error) {
    throw workFileToolFailure(error);
  }
}

async function editTool(context: ToolContext, input: Record<string, unknown>): Promise<unknown> {
  const targetPath = String(input.path ?? "");
  const find = String(input.find ?? "");
  const replace = String(input.replace ?? "");

  try {
    let absolutePath = resolveToolPath(context, targetPath);
    const isPageFile = await activePageFile(context.memoryRoot, absolutePath);
    await withWorkFileLock(context.memoryRoot, absolutePath, async (isWorkFile) => {
      absolutePath = await expertGoalsTarget(context.memoryRoot, absolutePath, "write");
      const previous = await readFile(absolutePath);
      const original = previous.toString("utf8");
      if (find.length === 0) throw new ToolExecutionFailure("invalid_input", "Edit target must not be empty");
      const matchCount = countOccurrences(original, find);
      if (matchCount === 0) throw new ToolExecutionFailure("invalid_input", "Edit target not found");
      if (matchCount > 1) {
        throw new ToolExecutionFailure("invalid_input", `Edit target appears ${matchCount} times; add surrounding context`);
      }

      const updated = original.replace(find, () => replace);
      if (isWorkFile) {
        await saveWorkFile(context, absolutePath, previous, updated, "Edit");
      } else {
        await writeFile(absolutePath, updated, "utf8");
        await commitMemoryChange(context.memoryRoot, `Edit ${toMemoryRelativePath(context.memoryRoot, absolutePath)}`);
      }
    }, isPageFile);
    if (isPageFile) await refreshYourPages(context.memoryRoot);
    auditLog("memory.write", {
      action: "file.edit",
      path: absolutePath,
      correlation_id: context.correlationId,
    });
    return { path: absolutePath, updated: true };
  } catch (error) {
    throw workFileToolFailure(error);
  }
}

async function saveWorkFile(context: ToolContext, file: string, before: Buffer | null, content: string, action: string) {
  if (before && path.basename(file) === "journal.md" && !preservesStartingSnapshots(before.toString("utf8"), content)) {
    throw new ToolExecutionFailure("invalid_input", STARTING_SNAPSHOT_EDIT_MESSAGE);
  }
  const details = before ? await stat(file) : undefined;
  const next = Buffer.from(content);
  await writeMemoryFileAtomically(file, next, { exclusive: before === null, mode: details && (details.mode & 0o777) });
  await recordWorkFileChange(context.memoryRoot, file, before, next,
    `${action} ${toMemoryRelativePath(context.memoryRoot, file)}`, details);
}

function workFileToolFailure(error: unknown): ToolExecutionFailure {
  if (error instanceof WorkFileConflictError || error instanceof WorkFileHistoryError) {
    return new ToolExecutionFailure("execution_failed", error.message);
  }
  return toToolFailure(error);
}

function countOccurrences(value: string, search: string): number {
  let count = 0;
  let index = 0;

  while (true) {
    const found = value.indexOf(search, index);
    if (found === -1) {
      return count;
    }
    count += 1;
    index = found + 1;
  }
}

async function deleteTool(context: ToolContext, input: Record<string, unknown>): Promise<unknown> {
  const targetPath = String(input.path ?? "");

  try {
    const absolutePath = resolveToolPath(context, targetPath);
    const isPageFile = await activePageFile(context.memoryRoot, absolutePath);
    await withWorkFileLock(context.memoryRoot, absolutePath, async (isWorkFile) => {
      await expertGoalsTarget(context.memoryRoot, absolutePath, "delete");
      if (isWorkFile) return deleteWorkPath(context.memoryRoot, absolutePath);
      await access(absolutePath);
      const details = await stat(absolutePath);
      const indexTarget = projectIndexTargetForDeletedPath(context.memoryRoot, absolutePath, details.isFile());
      await rm(absolutePath, { recursive: true });
      if (indexTarget) {
        await removeProjectIndexEntry(context.memoryRoot, indexTarget.projectId, indexTarget.fileName);
      }
      await commitMemoryChange(context.memoryRoot, `Delete ${toMemoryRelativePath(context.memoryRoot, absolutePath)}`);
    }, isPageFile);
    if (isPageFile) await refreshYourPages(context.memoryRoot);
    auditLog("memory.write", {
      action: "file.delete",
      path: absolutePath,
      correlation_id: context.correlationId,
    });
    return { path: absolutePath, deleted: true };
  } catch (error) {
    throw workFileToolFailure(error);
  }
}

function projectIndexTargetForDeletedPath(
  memoryRoot: string,
  absolutePath: string,
  isFile: boolean
): { projectId: string; fileName: string } | null {
  if (!isFile) {
    return null;
  }

  const relativePath = toMemoryRelativePath(memoryRoot, absolutePath).replace(/\\/g, "/");
  const parts = relativePath.split("/");
  if (parts.length < 3 || parts[0] !== "documents") {
    return null;
  }

  const projectId = parts[1] ?? "";
  const fileName = parts.slice(2).join("/");
  if (!projectId || isCoreProjectFile(fileName)) {
    return null;
  }

  return { projectId, fileName };
}

function isCoreProjectFile(fileName: string): boolean {
  return ["AGENT.md", "index.md", "spec.md", "plan.md"].includes(fileName);
}

async function listTool(context: ToolContext, input: Record<string, unknown>): Promise<unknown> {
  const targetPath = String(input.path ?? ".");
  try {
    const absolutePath = resolveToolPath(context, targetPath);
    const entries = await readdir(absolutePath, { withFileTypes: true });
    return {
      path: absolutePath,
      entries: entries
        .filter((entry) => !isHiddenFromModelBrowsing(context.memoryRoot, path.join(absolutePath, entry.name)))
        .map((entry) => `${entry.name}${entry.isDirectory() ? "/" : ""}`),
    };
  } catch (error) {
    throw toToolFailure(error);
  }
}

async function searchTool(context: ToolContext, input: Record<string, unknown>): Promise<unknown> {
  const query = String(input.query ?? "");
  const targetPath = String(input.path ?? ".");
  const includeConversations = input.include_conversations === true;

  if (query.length === 0) {
    throw new ToolExecutionFailure("invalid_input", "Search query must not be empty");
  }

  try {
    const absolutePath = resolveToolPath(context, targetPath);
    const matches: Array<{ path: string; line: number; content: string }> = [];
    let omittedMatches = 0;
    let totalContentChars = 0;

    await visitFiles(
      context.memoryRoot,
      absolutePath,
      async (filePath) => {
        const content = await readFile(filePath, "utf8").catch(() => null);
        if (content === null) {
          return;
        }

        const lines = content.split(/\r?\n/);
        lines.forEach((line, index) => {
          if (line.includes(query)) {
            if (matches.length >= MAX_SEARCH_MATCHES || totalContentChars >= MAX_SEARCH_TOTAL_CONTENT_CHARS) {
              omittedMatches += 1;
              return;
            }

            const remainingChars = MAX_SEARCH_TOTAL_CONTENT_CHARS - totalContentChars;
            const renderedContent = renderSearchMatchContent(line, query, Math.min(MAX_SEARCH_MATCH_CONTENT_CHARS, remainingChars));
            totalContentChars += renderedContent.length;
            matches.push({
              path: filePath,
              line: index + 1,
              content: renderedContent,
            });
          }
        });
      },
      { includeConversations }
    );

    return {
      query,
      include_conversations: includeConversations,
      matches,
      omitted_matches: omittedMatches,
      limits: {
        max_matches: MAX_SEARCH_MATCHES,
        max_match_content_chars: MAX_SEARCH_MATCH_CONTENT_CHARS,
        max_total_content_chars: MAX_SEARCH_TOTAL_CONTENT_CHARS,
      },
    };
  } catch (error) {
    throw toToolFailure(error);
  }
}

function resolveToolPath(context: ToolContext, requestedPath: string): string {
  try {
    return resolveMemoryPath(context.memoryRoot, requestedPath);
  } catch (error) {
    throw mapPathResolutionFailure(error);
  }
}

function mapPathResolutionFailure(error: unknown): ToolExecutionFailure {
  const message = error instanceof Error ? error.message : "";

  if (message.includes("Path escapes memory root")) {
    return new ToolExecutionFailure("path_invalid", "Path escapes memory root");
  }

  if (message.includes("Path targets reserved memory internals")) {
    return new ToolExecutionFailure("reserved_path", "Path targets reserved memory internals");
  }

  return toToolFailure(error);
}

function redactSensitiveContent(content: string): string {
  return content.replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, "sk-***redacted***");
}

function renderSearchMatchContent(content: string, query: string, maxChars: number): string {
  const redacted = redactSensitiveContent(content);
  if (redacted.length <= maxChars) {
    return redacted;
  }

  const queryIndex = redacted.indexOf(query);
  const markerOverhead = " [...]".length + "[...] ".length;
  const excerptLength = Math.max(query.length, maxChars - markerOverhead);
  const start = queryIndex >= 0
    ? Math.max(0, queryIndex - Math.floor((excerptLength - query.length) / 2))
    : 0;
  const end = Math.min(redacted.length, start + excerptLength);
  const adjustedStart = Math.max(0, end - excerptLength);
  const prefix = adjustedStart > 0 ? "[...] " : "";
  const suffix = end < redacted.length ? " [...]" : "";

  return `${prefix}${redacted.slice(adjustedStart, end)}${suffix}`;
}

function isConversationsPath(memoryRoot: string, absolutePath: string): boolean {
  const relativePath = toMemoryRelativePath(memoryRoot, absolutePath);
  const normalizedRelative = relativePath.replace(/\\/g, "/");
  const firstSegment = normalizedRelative.split("/")[0] ?? "";
  return firstSegment === "conversations";
}

function isHiddenFromModelBrowsing(memoryRoot: string, absolutePath: string): boolean {
  if (isReservedMemoryPath(memoryRoot, absolutePath)) {
    return true;
  }

  const relativePath = toMemoryRelativePath(memoryRoot, absolutePath);
  const normalizedRelative = relativePath.replace(/\\/g, "/");
  const firstSegment = normalizedRelative.split("/")[0] ?? "";
  return SEARCH_EXCLUDED_ROOTS.has(firstSegment);
}

async function visitFiles(
  memoryRoot: string,
  currentPath: string,
  visitor: (filePath: string) => Promise<void>,
  options: {
    includeConversations: boolean;
  }
): Promise<void> {
  if (isHiddenFromModelBrowsing(memoryRoot, currentPath)) {
    return;
  }

  if (!options.includeConversations && isConversationsPath(memoryRoot, currentPath)) {
    return;
  }

  const details = await stat(currentPath);
  if (details.isFile()) {
    await visitor(currentPath);
    return;
  }

  const entries = await readdir(currentPath, { withFileTypes: true });
  for (const entry of entries) {
    const absoluteEntry = path.join(currentPath, entry.name);
    if (isHiddenFromModelBrowsing(memoryRoot, absoluteEntry)) {
      continue;
    }
    if (!options.includeConversations && isConversationsPath(memoryRoot, absoluteEntry)) {
      continue;
    }
    if (entry.isDirectory()) {
      await visitFiles(memoryRoot, absoluteEntry, visitor, options);
    } else {
      await visitor(absoluteEntry);
    }
  }
}

export function fileOpsTools(): ToolDefinition[] {
  return [
    {
      name: "memory_read",
      description: "Read a file inside memory root",
      requiresApproval: false,
      readOnly: true,
      inputSchema: {
        type: "object",
        properties: {
          path: { type: "string" }
        },
        required: ["path"]
      },
      execute: readTool,
    },
    {
      name: "memory_write",
      description: "Write a file inside memory root",
      requiresApproval: true,
      readOnly: false,
      inputSchema: {
        type: "object",
        properties: {
          path: { type: "string" },
          content: { type: "string" }
        },
        required: ["path", "content"]
      },
      execute: writeTool,
    },
    {
      name: "memory_edit",
      description: "Edit a file inside memory root",
      requiresApproval: true,
      readOnly: false,
      inputSchema: {
        type: "object",
        properties: {
          path: { type: "string" },
          find: { type: "string" },
          replace: { type: "string" }
        },
        required: ["path", "find", "replace"]
      },
      execute: editTool,
    },
    ...pageWorkTools(),
    {
      name: "memory_delete",
      description: "Delete a file or folder inside memory root",
      requiresApproval: true,
      readOnly: false,
      inputSchema: {
        type: "object",
        properties: {
          path: { type: "string" }
        },
        required: ["path"]
      },
      execute: deleteTool,
    },
    {
      name: "memory_list",
      description: "List files inside memory root",
      requiresApproval: false,
      readOnly: true,
      inputSchema: {
        type: "object",
        properties: {
          path: { type: "string" }
        }
      },
      execute: listTool,
    },
    {
      name: "memory_search",
      description: "Search file contents inside memory root",
      requiresApproval: false,
      readOnly: true,
      inputSchema: {
        type: "object",
        properties: {
          path: { type: "string" },
          query: { type: "string" },
          include_conversations: { type: "boolean" }
        },
        required: ["query"]
      },
      execute: searchTool,
    },
  ];
}
