import path from "node:path";
import { lstat, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, stat, unlink, utimes, writeFile } from "node:fs/promises";

import { commitMemoryChange, commitWorkFileChange, ensureGitReady, exportMemoryArchive, historyForPath, memoryGitDirectory,
  readFileAtCommit, withWorkFileLock, WorkFileConflictError } from "./git.js";
import { ownerPermissions, type PermissionSet } from "./request-context.js";

const reservedMemoryRoots = new Set([".git"]);
const expectedProjectFiles = ["AGENT.md", "index.md", "spec.md", "plan.md"];
const projectsManifestRelativePath = "documents/projects.json";
const rootAgentCanonicalId = "your-agent";
const rootAgentLegacyIds = new Set(["braindrive-plus-one"]);

export type ToolFailureCode =
  | "not_found"
  | "path_invalid"
  | "reserved_path"
  | "invalid_input"
  | "permission_denied"
  | "execution_failed";

export class ToolFailure extends Error {
  constructor(
    public readonly code: ToolFailureCode,
    message: string,
    public readonly recoverable = true
  ) {
    super(message);
    this.name = "ToolFailure";
  }
}

export type AuthState = {
  actor_id: string;
  actor_type: "owner";
  permissions: PermissionSet;
  mode: "local-owner";
  created_at: string;
  updated_at: string;
};

export type HistoryEntry = {
  commit: string;
  message: string;
  timestamp: string;
  path: string;
  previous_state?: string;
};

export type ProjectStatus = "complete" | "partial" | "empty";

export type ProjectEntry = {
  name: string;
  path: string;
  status: ProjectStatus;
  files_present: string[];
};

type ManifestProjectEntry = {
  id: string;
  name: string;
  expertInstanceId?: string;
};

export async function ensureMemoryLayout(memoryRoot: string): Promise<void> {
  await mkdir(memoryRoot, { recursive: true });
  await mkdir(path.join(memoryRoot, "conversations"), { recursive: true });
  await mkdir(path.join(memoryRoot, "documents"), { recursive: true });
  await mkdir(path.join(memoryRoot, "preferences"), { recursive: true });
  await mkdir(path.join(memoryRoot, "exports"), { recursive: true });
}

export async function ensureAuthState(memoryRoot: string): Promise<AuthState> {
  await ensureMemoryLayout(memoryRoot);
  const authPath = path.join(memoryRoot, "preferences", "auth-state.json");

  try {
    const raw = await readFile(authPath, "utf8");
    return JSON.parse(raw) as AuthState;
  } catch {
    const now = new Date().toISOString();
    const state: AuthState = {
      actor_id: "owner",
      actor_type: "owner",
      mode: "local-owner",
      permissions: { ...ownerPermissions },
      created_at: now,
      updated_at: now,
    };

    await writeFile(authPath, `${JSON.stringify(state, null, 2)}\n`, "utf8");
    return state;
  }
}

export async function readAuthState(memoryRoot: string): Promise<AuthState> {
  const authPath = path.join(memoryRoot, "preferences", "auth-state.json");
  const raw = await readFile(authPath, "utf8");
  return JSON.parse(raw) as AuthState;
}

export function resolveMemoryPath(memoryRoot: string, requestedPath: string): string {
  const root = path.resolve(memoryRoot);
  const trimmedPath = requestedPath.trim();
  const resolved = path.isAbsolute(trimmedPath)
    ? path.resolve(trimmedPath)
    : path.resolve(root, trimmedPath.length > 0 ? trimmedPath : ".");
  const relative = path.relative(root, resolved);

  if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new ToolFailure("path_invalid", "Path escapes memory root");
  }

  const normalizedRelative = relative.replace(/\\/g, "/");
  const firstSegment = normalizedRelative.split("/")[0] ?? "";
  if (reservedMemoryRoots.has(firstSegment)) {
    throw new ToolFailure("reserved_path", "Path targets reserved memory internals");
  }

  return resolved;
}

export function toMemoryRelativePath(memoryRoot: string, absolutePath: string): string {
  return path.relative(memoryRoot, absolutePath).replace(/\\/g, "/");
}

export function isReservedMemoryPath(memoryRoot: string, absolutePath: string): boolean {
  const relativePath = toMemoryRelativePath(path.resolve(memoryRoot), path.resolve(absolutePath));
  const normalizedRelative = relativePath.replace(/\\/g, "/");
  const firstSegment = normalizedRelative.split("/")[0] ?? "";
  return reservedMemoryRoots.has(firstSegment);
}

async function isExpertGoalsPath(memoryRoot: string, file: string): Promise<boolean> {
  const match = /^documents\/([^/]+)\/(?:goals|spec)\.md$/u.exec(toMemoryRelativePath(memoryRoot, file));
  if (!match) return false;
  return Boolean((await readProjectsManifest(memoryRoot))?.some((page) => page.id === match[1] && page.expertInstanceId));
}

async function resolveExpertGoalsTarget(memoryRoot: string, file: string, mode: "read" | "write" | "delete"): Promise<string> {
  const physicalRoot = await realpath(memoryRoot);
  const folder = path.dirname(file);
  async function exists(name: string) {
    const candidate = path.join(folder, name);
    const info = await lstat(candidate).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (info && (!info.isFile() || info.nlink !== 1 || await realpath(candidate) !== path.join(physicalRoot, path.relative(memoryRoot, candidate)))) {
      throw new ToolFailure("invalid_input", "Your Goals is unavailable.");
    }
    return info !== null;
  }
  const [canonical, legacy] = await Promise.all([exists("goals.md"), exists("spec.md")]);
  if (canonical && legacy) {
    if (mode !== "read") {
      throw new ToolFailure("invalid_input", "Both goals.md and spec.md exist on this Expert page. Review both files in Your Files before updating Your Goals.");
    }
    return file;
  }
  if (mode === "delete" || (mode === "read" && !canonical && !legacy)) return file;
  return path.join(folder, legacy ? "spec.md" : "goals.md");
}

export async function readMemoryFile(memoryRoot: string, requestedPath: string): Promise<{ path: string; content: string }> {
  try {
    const requested = resolveMemoryPath(memoryRoot, requestedPath);
    const absolutePath = await isExpertGoalsPath(memoryRoot, requested)
      ? await resolveExpertGoalsTarget(memoryRoot, requested, "read") : requested;
    const details = await stat(absolutePath);
    if (details.isDirectory()) {
      throw new ToolFailure(
        "invalid_input",
        "Requested path is a directory; use memory_list to inspect it",
      );
    }
    const content = await readFile(absolutePath, "utf8");
    return { path: absolutePath, content };
  } catch (error) {
    const failure = toToolFailure(error);
    if (failure.code === "not_found") {
      throw new ToolFailure(
        failure.code,
        "The requested file could not be found. This read did not change any files.",
        failure.recoverable,
      );
    }
    throw failure;
  }
}

export async function writeMemoryFile(
  memoryRoot: string,
  requestedPath: string,
  content: string
): Promise<{ path: string; bytes_written: number }> {
  try {
    let absolutePath = resolveMemoryPath(memoryRoot, requestedPath);
    const goals = await isExpertGoalsPath(memoryRoot, absolutePath);
    await ensureGitReady(memoryRoot);
    await withWorkFileLock(memoryRoot, absolutePath, async (isWorkFile) => {
      if (goals) absolutePath = await resolveExpertGoalsTarget(memoryRoot, absolutePath, "write");
      if (isWorkFile || toMemoryRelativePath(memoryRoot, absolutePath) === "me/profile.md") {
        await saveWorkFile(memoryRoot, absolutePath, await readExistingFile(absolutePath), content, "Write");
      } else {
        await mkdir(path.dirname(absolutePath), { recursive: true });
        await writeFile(absolutePath, content, "utf8");
        await commitMemoryChange(memoryRoot, `Write ${toMemoryRelativePath(memoryRoot, absolutePath)}`);
      }
    }, goals);
    return { path: absolutePath, bytes_written: Buffer.byteLength(content) };
  } catch (error) {
    throw toToolFailure(error);
  }
}

export async function editMemoryFile(
  memoryRoot: string,
  requestedPath: string,
  find: string,
  replace: string
): Promise<{ path: string; updated: boolean }> {
  if (find.length === 0) {
    throw new ToolFailure("invalid_input", "Edit target must not be empty");
  }

  try {
    let absolutePath = resolveMemoryPath(memoryRoot, requestedPath);
    const goals = await isExpertGoalsPath(memoryRoot, absolutePath);
    await ensureGitReady(memoryRoot);
    await withWorkFileLock(memoryRoot, absolutePath, async (isWorkFile) => {
      if (goals) absolutePath = await resolveExpertGoalsTarget(memoryRoot, absolutePath, "write");
      const previous = await readFile(absolutePath);
      const original = previous.toString("utf8");
      const first = original.indexOf(find);
      if (first === -1) throw new ToolFailure("invalid_input", "Edit target not found");
      let matchCount = 1;
      for (let match = original.indexOf(find, first + 1); match !== -1; match = original.indexOf(find, match + 1)) {
        matchCount += 1;
      }
      if (matchCount > 1) {
        throw new ToolFailure("invalid_input", `Edit target appears ${matchCount} times; add surrounding context`);
      }
      const updated = original.slice(0, first) + replace + original.slice(first + find.length);
      if (isWorkFile || toMemoryRelativePath(memoryRoot, absolutePath) === "me/profile.md") {
        await saveWorkFile(memoryRoot, absolutePath, previous, updated, "Edit");
      } else {
        await writeFile(absolutePath, updated, "utf8");
        await commitMemoryChange(memoryRoot, `Edit ${toMemoryRelativePath(memoryRoot, absolutePath)}`);
      }
    }, goals);
    return { path: absolutePath, updated: true };
  } catch (error) {
    throw toToolFailure(error);
  }
}

export async function deleteMemoryPath(memoryRoot: string, requestedPath: string): Promise<{ path: string; deleted: true }> {
  try {
    const absolutePath = resolveMemoryPath(memoryRoot, requestedPath);
    const goals = await isExpertGoalsPath(memoryRoot, absolutePath);
    await ensureGitReady(memoryRoot);
    await withWorkFileLock(memoryRoot, absolutePath, async (isWorkFile) => {
      if (goals) await resolveExpertGoalsTarget(memoryRoot, absolutePath, "delete");
      if (isWorkFile) return deleteWorkPath(memoryRoot, absolutePath);
      const details = await stat(absolutePath).catch(() => null);
      const indexTarget = details ? projectIndexTargetForDeletedPath(memoryRoot, absolutePath, details.isFile()) : null;
      await rm(absolutePath, { recursive: true, force: true });
      if (indexTarget) {
        await removeProjectIndexEntry(memoryRoot, indexTarget.projectId, indexTarget.fileName);
      }
      await commitMemoryChange(memoryRoot, `Delete ${toMemoryRelativePath(memoryRoot, absolutePath)}`);
    }, goals);
    return { path: absolutePath, deleted: true };
  } catch (error) {
    throw toToolFailure(error);
  }
}

async function deleteWorkPath(memoryRoot: string, target: string): Promise<void> {
  const relative = toMemoryRelativePath(memoryRoot, target);
  const [area, page, ...name] = relative.split("/");
  const details = await lstat(target);
  const indexPath = path.join(memoryRoot, area, page, "index.md");
  const before = await readExistingFile(indexPath);
  const indexText = before?.toString("utf8") ?? "";
  const next = removeProjectIndexEntryContent(indexText, name.join("/"), details.isDirectory());
  const changedIndex = before && next !== indexText;
  const indexStat = changedIndex ? await lstat(indexPath) : undefined;
  if (indexStat && !indexStat.isFile()) {
    throw new ToolFailure("execution_failed", "The Work file index could not be updated.");
  }
  const staging = await mkdtemp(path.join(await memoryGitDirectory(memoryRoot), "work-file-delete-"));
  const saved = path.join(staging, "deleted");
  try {
    await rename(target, saved);
  } catch (error) {
    await rm(staging, { recursive: true, force: true });
    throw error;
  }

  try {
    if (indexStat) await writeWorkFileAtomically(indexPath, Buffer.from(next), indexStat.mode & 0o777);
    const indexScope = indexStat ? [toMemoryRelativePath(memoryRoot, indexPath)] : [];
    await commitWorkFileChange(memoryRoot, relative, `Delete ${relative}`, ...indexScope);
  } catch {
    await rename(saved, target);
    if (indexStat && before && (await readExistingFile(indexPath))?.equals(Buffer.from(next))) {
      await writeWorkFileAtomically(indexPath, before, indexStat.mode & 0o777);
      await utimes(indexPath, indexStat.atime, indexStat.mtime);
    }
    await rm(staging, { recursive: true, force: true });
    throw new ToolFailure("execution_failed", "File history could not be saved. Try again.");
  }
  await rm(staging, { recursive: true, force: true });
}

async function readExistingFile(file: string): Promise<Buffer | null> {
  try {
    return await readFile(file);
  } catch (error) {
    if (getErrnoCode(error) === "ENOENT") return null;
    throw error;
  }
}

async function writeWorkFileAtomically(file: string, content: Buffer, mode: number) {
  const directory = path.dirname(file);
  await mkdir(directory, { recursive: true });
  const staging = await mkdtemp(path.join(directory, ".work-file-"));
  try {
    const temporary = path.join(staging, "content");
    await writeFile(temporary, content, { mode });
    await rename(temporary, file);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

async function saveWorkFile(memoryRoot: string, file: string, before: Buffer | null, content: string, action: string) {
  const details = before ? await stat(file) : undefined;
  const mode = details ? details.mode & 0o777 : 0o600;
  const next = Buffer.from(content);
  await writeWorkFileAtomically(file, next, mode);
  const relative = toMemoryRelativePath(memoryRoot, file);
  try {
    await commitWorkFileChange(memoryRoot, relative, `${action} ${relative}`);
  } catch {
    if ((await readExistingFile(file))?.equals(next)) {
      if (before && details) {
        await writeWorkFileAtomically(file, before, mode);
        await utimes(file, details.atime, details.mtime);
      } else {
        await unlink(file);
      }
    }
    throw new ToolFailure("execution_failed", "File history could not be saved. Try again.");
  }
}

async function removeProjectIndexEntry(memoryRoot: string, projectId: string, fileName: string): Promise<void> {
  const indexPath = resolveMemoryPath(memoryRoot, `documents/${projectId}/index.md`);
  let current: string;
  try {
    current = await readFile(indexPath, "utf8");
  } catch {
    return;
  }

  const next = removeProjectIndexEntryContent(current, fileName);
  if (next !== current) {
    await writeFile(indexPath, next, "utf8");
  }
}

function removeProjectIndexEntryContent(content: string, fileName: string, includeDescendants = false): string {
  const normalizedFileName = normalizeIndexFilePath(fileName);
  if (!normalizedFileName) {
    return content;
  }

  const lines = content.split(/\r?\n/);
  const nextLines = lines.filter((line) => !indexRowReferencesFile(line, normalizedFileName, includeDescendants));
  if (nextLines.length === lines.length) {
    return content;
  }

  const supportingHeadingIndex = nextLines.findIndex((line) => line.trim() === "## Supporting Documents");
  if (supportingHeadingIndex !== -1) {
    const nextHeadingIndex = nextLines.findIndex((line, index) => index > supportingHeadingIndex && /^##\s+/.test(line));
    const sectionEnd = nextHeadingIndex === -1 ? nextLines.length : nextHeadingIndex;
    const hasDocumentRow = nextLines
      .slice(supportingHeadingIndex, sectionEnd)
      .some((line) => /^\|\s*`[^`]+`/.test(line.trim()));
    if (!hasDocumentRow) {
      const separatorIndex = nextLines.findIndex((line, index) =>
        index > supportingHeadingIndex && line.trim() === "|---|---|---|---|---|"
      );
      if (separatorIndex !== -1) {
        nextLines.splice(separatorIndex + 1, 0, "| _No supporting documents yet._ | | | | |");
      }
    }
  }

  return `${nextLines.join("\n").replace(/\n*$/, "")}\n`;
}

function indexRowReferencesFile(line: string, fileName: string, includeDescendants: boolean): boolean {
  const trimmed = line.trim();
  if (!trimmed.startsWith("|")) {
    return false;
  }
  const match = /^\|\s*`([^`]+)`/.exec(trimmed);
  const entry = match ? normalizeIndexFilePath(match[1]) : "";
  return entry === fileName || (includeDescendants && entry.startsWith(`${fileName}/`));
}

function normalizeIndexFilePath(fileName: string): string {
  const normalized = fileName.trim().replace(/\\/g, "/").replace(/^\/+/, "");
  if (!normalized) {
    return "";
  }
  const parts = normalized.split("/");
  if (parts.some((part) => !part || part === "." || part === "..")) {
    return "";
  }
  return parts.join("/");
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
  if (!projectId || ["AGENT.md", "index.md", "spec.md", "plan.md"].includes(fileName)) {
    return null;
  }

  return { projectId, fileName };
}

export async function listMemoryPath(memoryRoot: string, requestedPath = "."): Promise<{ path: string; entries: string[] }> {
  try {
    const absolutePath = resolveMemoryPath(memoryRoot, requestedPath);
    const entries = await readdir(absolutePath, { withFileTypes: true });
    return {
      path: absolutePath,
      entries: entries
        .filter((entry) => !isReservedMemoryPath(memoryRoot, path.join(absolutePath, entry.name)))
        .map((entry) => `${entry.name}${entry.isDirectory() ? "/" : ""}`),
    };
  } catch (error) {
    throw toToolFailure(error);
  }
}

export async function searchMemory(
  memoryRoot: string,
  query: string,
  requestedPath = ".",
  includeConversations = false
): Promise<{ query: string; include_conversations: boolean; matches: Array<{ path: string; line: number; content: string }> }> {
  if (query.trim().length === 0) {
    throw new ToolFailure("invalid_input", "Search query must not be empty");
  }

  try {
    const absolutePath = resolveMemoryPath(memoryRoot, requestedPath);
    const matches: Array<{ path: string; line: number; content: string }> = [];

    await visitFiles(
      memoryRoot,
      absolutePath,
      async (filePath) => {
        const content = await readFile(filePath, "utf8").catch(() => null);
        if (content === null) {
          return;
        }

        const lines = content.split(/\r?\n/);
        lines.forEach((line, index) => {
          if (line.includes(query)) {
            matches.push({
              path: filePath,
              line: index + 1,
              content: redactSensitiveContent(line),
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
    };
  } catch (error) {
    throw toToolFailure(error);
  }
}

export async function getMemoryHistory(memoryRoot: string, requestedPath: string, commit?: string): Promise<HistoryEntry[]> {
  try {
    await ensureGitReady(memoryRoot);
    const requested = resolveMemoryPath(memoryRoot, requestedPath);
    const absolutePath = await isExpertGoalsPath(memoryRoot, requested)
      ? await resolveExpertGoalsTarget(memoryRoot, requested, "read") : requested;
    const history = await historyForPath(memoryRoot, absolutePath);

    const results: HistoryEntry[] = [];
    for (const entry of history) {
      const includePreviousState = commit === undefined || commit === entry.commit;
      results.push({
        commit: entry.commit,
        message: entry.message,
        timestamp: entry.timestamp,
        path: absolutePath === requested ? requestedPath : toMemoryRelativePath(memoryRoot, absolutePath),
        previous_state: includePreviousState
          ? await readFileAtCommit(memoryRoot, absolutePath, entry.commit).catch(() => undefined)
          : undefined,
      });
    }

    return commit ? results.filter((entry) => entry.commit === commit) : results;
  } catch (error) {
    throw toToolFailure(error);
  }
}

export async function exportMemory(memoryRoot: string): Promise<{ archive_path: string }> {
  await ensureMemoryLayout(memoryRoot);
  const fileName = `memory-export-${Date.now()}.tar.gz`;
  const destination = path.join(memoryRoot, "exports", fileName);
  await exportMemoryArchive(memoryRoot, destination);
  return { archive_path: destination };
}

export async function listProjects(memoryRoot: string): Promise<{ root: string; projects: ProjectEntry[] }> {
  await ensureMemoryLayout(memoryRoot);
  const documentsRoot = resolveMemoryPath(memoryRoot, "documents");
  const manifestProjects = await readProjectsManifest(memoryRoot);
  if (manifestProjects !== null) {
    const projects = await Promise.all(
      manifestProjects.map((project) => projectEntryForId(documentsRoot, project.id))
    );
    return {
      root: documentsRoot,
      projects,
    };
  }

  const entries = await readdir(documentsRoot, { withFileTypes: true }).catch(() => []);
  const projects: ProjectEntry[] = [];

  for (const entry of entries) {
    if (!entry.isDirectory()) {
      continue;
    }

    projects.push(await projectEntryForId(documentsRoot, entry.name));
  }

  projects.sort((left, right) => left.name.localeCompare(right.name));
  return {
    root: documentsRoot,
    projects,
  };
}

async function readProjectsManifest(memoryRoot: string): Promise<ManifestProjectEntry[] | null> {
  const manifestPath = resolveMemoryPath(memoryRoot, projectsManifestRelativePath);
  try {
    const raw = await readFile(manifestPath, "utf8");
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) {
      return null;
    }

    const byId = new Map<string, ManifestProjectEntry>();
    for (const project of parsed) {
      const entry = parseManifestProject(project);
      if (!entry || byId.has(entry.id)) {
        continue;
      }
      byId.set(entry.id, entry);
    }
    return [...byId.values()];
  } catch {
    return null;
  }
}

function parseManifestProject(value: unknown): ManifestProjectEntry | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }

  const record = value as Record<string, unknown>;
  const rawId = typeof record.id === "string" ? record.id.trim().toLowerCase() : "";
  const rawName = typeof record.name === "string" ? record.name.trim() : "";
  if (!rawId) {
    return null;
  }

  const id = canonicalProjectId(rawId);
  return {
    id,
    name: rawName || id,
    ...(typeof record.expert_instance_id === "string" ? { expertInstanceId: record.expert_instance_id } : {}),
  };
}

function canonicalProjectId(projectId: string): string {
  return rootAgentLegacyIds.has(projectId) || projectId === rootAgentCanonicalId
    ? rootAgentCanonicalId
    : projectId;
}

async function projectEntryForId(documentsRoot: string, projectId: string): Promise<ProjectEntry> {
  const projectPath = path.join(documentsRoot, projectId);
  const files = await readdir(projectPath, { withFileTypes: true }).catch(() => []);
  const filesPresent = files
    .filter((file) => file.isFile() && expectedProjectFiles.includes(file.name))
    .map((file) => file.name)
    .sort();

  return {
    name: projectId,
    path: projectPath,
    status: computeProjectStatus(filesPresent.length),
    files_present: filesPresent,
  };
}

export function toToolFailure(error: unknown): ToolFailure {
  if (error instanceof ToolFailure) {
    return error;
  }

  if (error instanceof WorkFileConflictError) {
    return new ToolFailure("execution_failed", error.message);
  }

  const systemCode = getErrnoCode(error);
  if (systemCode === "ENOENT") {
    return new ToolFailure("not_found", "Requested path not found");
  }

  if (systemCode === "EACCES" || systemCode === "EPERM") {
    return new ToolFailure("permission_denied", "Permission denied for requested path", false);
  }

  const message = error instanceof Error ? error.message : "Tool execution failed";
  return new ToolFailure("execution_failed", message, false);
}

function getErrnoCode(error: unknown): string | undefined {
  if (!error || typeof error !== "object") {
    return undefined;
  }

  const candidate = error as { code?: unknown };
  return typeof candidate.code === "string" ? candidate.code : undefined;
}

function redactSensitiveContent(content: string): string {
  return content.replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, "sk-***redacted***");
}

function isConversationsPath(memoryRoot: string, absolutePath: string): boolean {
  const relativePath = toMemoryRelativePath(memoryRoot, absolutePath);
  const normalizedRelative = relativePath.replace(/\\/g, "/");
  const firstSegment = normalizedRelative.split("/")[0] ?? "";
  return firstSegment === "conversations";
}

async function visitFiles(
  memoryRoot: string,
  currentPath: string,
  visitor: (filePath: string) => Promise<void>,
  options: {
    includeConversations: boolean;
  }
): Promise<void> {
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
    if (isReservedMemoryPath(memoryRoot, absoluteEntry)) {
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

function computeProjectStatus(fileCount: number): ProjectStatus {
  if (fileCount >= expectedProjectFiles.length) {
    return "complete";
  }

  if (fileCount > 0) {
    return "partial";
  }

  return "empty";
}
