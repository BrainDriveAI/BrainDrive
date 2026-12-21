import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { cp, lstat, mkdir, readdir, readFile, realpath, stat, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";

import { historyForPath, readFileAtCommit, withWorkFileLock, WorkFileConflictError } from "../git.js";
import { expertDraftSaveSchema, writeMemoryFileAtomically, type ExpertDraftSave } from "../memory/expert-setup.js";
import { scaffoldProjectFiles } from "../memory/init.js";
import { resolveMemoryPath, toMemoryRelativePath } from "../memory/paths.js";
import { applyFileRestore, prepareFileRestore, type FileRestore } from "../memory/history.js";
import { deleteWorkPath, readExistingFile, recordWorkFileChange, WorkFileHistoryError } from "../memory/work-file-history.js";
import { isGoalsFile, PAGE_WORK_FILES, refreshYourPages, resolveExpertGoals } from "../memory/your-pages.js";
import {
  ROOT_AGENT_CANONICAL_ID,
  ROOT_AGENT_DISPLAY_NAME,
  ROOT_AGENT_ICON,
  ROOT_AGENT_LEGACY_IDS,
  ROOT_AGENT_TEMPLATE_ID,
  canonicalizeRootAgentProjectId,
  isRootAgentProjectId,
} from "../memory/root-agent.js";

export type ExpertDraftConversation = {
  id: string;
  countOwnerTurns: () => number;
};

export type GatewayProject = {
  id: string;
  name: string;
  icon: string;
  conversation_id: string | null;
  default_skill_ids: string[];
  expert_instance_id?: string | null;
  expert_draft_save?: ExpertDraftSave;
};

export class ExpertPageFileError extends Error {
  constructor(readonly statusCode: number, message: string, readonly code?: string) {
    super(message);
  }
}

export function projectFileRevision(content: string): string {
  return createHash("sha256").update(content).digest("hex");
}


export type GatewayProjectFile = {
  name: string;
  path: string;
  last_saved_at?: string;
};

type ProjectListEnvelope = {
  projects: GatewayProject[];
};

type ProjectFileListEnvelope = {
  files: GatewayProjectFile[];
};

const PROJECTS_MANIFEST_RELATIVE_PATH = "documents/projects.json";
const DEFAULT_PROJECT_ICON = "folder";
const PAGE_STEERING_FILE = /(^|\/)(?:AGENT(?:-user)?\.md|[^/]+-rules(?:-user)?\.md|run-[^/]+\.md)$/iu;
const ROOT_AGENT_PROJECT: GatewayProject = {
  id: ROOT_AGENT_CANONICAL_ID,
  name: ROOT_AGENT_DISPLAY_NAME,
  icon: ROOT_AGENT_ICON,
  conversation_id: null,
  default_skill_ids: [],
};

function isActivePage(page: GatewayProject): boolean {
  return page.id === ROOT_AGENT_CANONICAL_ID || page.expert_instance_id !== undefined;
}

export class ProtectedProjectError extends Error {
  readonly code = "project_protected";

  constructor(readonly projectId: string) {
    super(`Project is protected: ${projectId}`);
    this.name = "ProtectedProjectError";
  }
}

export class ProjectNameConflictError extends Error {
  readonly code = "project_name_conflict";

  constructor() {
    super("A page already uses that name. Choose a different name.");
  }
}

export class GatewayProjectService {
  private readonly rootDir: string;
  private readonly memoryRoot: string;
  private readonly documentsRoot: string;
  private readonly manifestPath: string;
  private readonly rememberConversationPage?: (conversationId: string, pageId: string) => void;
  private pendingChange: Promise<void> = Promise.resolve();

  constructor(memoryRoot: string, options: {
    rootDir?: string;
    rememberConversationPage?: (conversationId: string, pageId: string) => void;
  } = {}) {
    this.rootDir = path.resolve(options.rootDir ?? process.cwd());
    this.memoryRoot = path.resolve(memoryRoot);
    this.documentsRoot = resolveMemoryPath(this.memoryRoot, "documents");
    this.manifestPath = resolveMemoryPath(this.memoryRoot, PROJECTS_MANIFEST_RELATIVE_PATH);
    this.rememberConversationPage = options.rememberConversationPage;
  }

  async listProjects(): Promise<ProjectListEnvelope> {
    return { projects: (await this.readProjects()).filter(isActivePage) };
  }

  async createBlankExpertPage(reservedId: string = randomUUID()): Promise<GatewayProject> {
    return this.changeProjects(async () => {
      const projects = await this.readProjects();
      const reserved = projects.find((project) => project.id === reservedId);
      if (reserved) {
        if (reserved.expert_instance_id === undefined) {
          throw new Error("The reserved Expert page ID is already in use.");
        }
        return reserved;
      }
      const page: GatewayProject = {
        id: reservedId,
        name: "New page",
        icon: DEFAULT_PROJECT_ICON,
        conversation_id: null,
        default_skill_ids: [],
        expert_instance_id: null,
      };
      await this.writeProjects([...projects, page]);
      await refreshYourPages(this.memoryRoot);
      return page;
    });
  }

  async completeExpertPage(
    pageId: string, instanceId: string, reviewedName: string, draftConversation?: ExpertDraftConversation,
  ): Promise<GatewayProject> {
    return this.changeProjects(async () => {
      const projects = await this.readProjects();
      const index = projects.findIndex((project) => project.id === pageId);
      const page = projects[index];
      if (page?.expert_instance_id !== null) {
        throw new Error("Choose a blank page to install or create an Expert.");
      }
      if (projects.some((project) => isActivePage(project) && project.id !== pageId && project.name.toLowerCase() === reviewedName.toLowerCase())) {
        throw new Error("That page name is now in use. Review the Expert again.");
      }
      if (draftConversation && page.conversation_id !== draftConversation.id) {
        throw new ExpertPageFileError(409, "The draft conversation changed. Reopen the draft and try again.");
      }
      const draftSave = draftConversation && {
        conversation_id: draftConversation.id,
        owner_turns: draftConversation.countOwnerTurns(),
      };
      const completed = {
        ...page, name: reviewedName, expert_instance_id: instanceId,
        ...(draftSave ? { expert_draft_save: draftSave } : {}),
      };
      projects[index] = completed;
      await this.writeProjects(projects);
      await refreshYourPages(this.memoryRoot);
      return completed;
    });
  }

  async renameProject(projectId: string, name: string): Promise<void> {
    return this.changeProjects(async () => {
      if (isRootAgentProjectId(projectId)) {
        throw new ProtectedProjectError(projectId);
      }

      const projectName = name.trim();
      if (projectName.length === 0) {
        throw new Error("Project name is required");
      }

      const projects = await this.readProjects();
      const index = projects.findIndex((project) => project.id === projectId && isActivePage(project));
      if (index === -1) {
        throw new Error("Project not found");
      }
      if (projects[index]?.name === projectName) return;
      const normalizedName = projectName.toLowerCase();
      if (projects.some((project) =>
        project.id !== projectId && isActivePage(project) && project.name.toLowerCase() === normalizedName
      )) {
        throw new ProjectNameConflictError();
      }

      projects[index] = {
        ...projects[index],
        name: projectName,
      };
      await this.writeProjects(projects);
      await refreshYourPages(this.memoryRoot);
    });
  }

  async deleteProject(projectId: string): Promise<boolean> {
    return this.changeProjects(async () => {
      if (isRootAgentProjectId(projectId)) {
        throw new ProtectedProjectError(projectId);
      }

      const projects = await this.readProjects();
      const index = projects.findIndex((project) => project.id === projectId && isActivePage(project));
      if (index === -1) {
        return false;
      }

      this.rememberCurrentConversation(projects, projects[index]!);
      const nextProjects = projects.filter((project) => project.id !== projectId);
      await this.writeProjects(nextProjects);
      await refreshYourPages(this.memoryRoot);
      return true;
    });
  }

  async listProjectFiles(projectId: string): Promise<ProjectFileListEnvelope | null> {
    await this.pendingChange;
    const effectiveProjectId = canonicalizeRootAgentProjectId(projectId);
    const project = await this.getProject(effectiveProjectId);
    if (!project) {
      return null;
    }

    const root = this.projectRootPath(effectiveProjectId);
    if (!existsSync(root)) {
      return { files: [] };
    }

    const files = await this.listProjectFilesRecursive(effectiveProjectId, root, Boolean(project.expert_instance_id));

    return { files };
  }

  async readProjectFile(projectId: string, requestedPath: string): Promise<string | null> {
    await this.pendingChange;
    const effectiveProjectId = canonicalizeRootAgentProjectId(projectId);
    const project = await this.getProject(effectiveProjectId);
    if (!project) {
      return null;
    }

    const resolvedPath = this.resolveProjectScopedPath(projectId, requestedPath);
    if (!resolvedPath) {
      throw new Error("Invalid path");
    }

    const file = project.expert_instance_id ? await this.resolvePageGoalsAlias(project.id, resolvedPath) : resolvedPath;
    return readFile(file, "utf8");
  }

  async writeProjectFile(projectId: string, requestedPath: string, content: string, expectedRevision?: string): Promise<boolean> {
    return this.changeProjects(async () => {
      const effectiveProjectId = canonicalizeRootAgentProjectId(projectId);
      const project = await this.getProject(effectiveProjectId);
      if (!project) {
        return false;
      }

      const resolvedPath = this.resolveProjectScopedPath(projectId, requestedPath);
      if (!resolvedPath) {
        throw new Error("Invalid path");
      }

      return this.changeWorkFile(resolvedPath, async () => {
        const file = project.expert_instance_id ? await this.resolvePageGoalsAlias(project.id, resolvedPath) : resolvedPath;
        const current = await readExistingFile(file);
        if (expectedRevision !== undefined && (!current || expectedRevision !== projectFileRevision(current.toString("utf8")))) {
          throw new ExpertPageFileError(409, "The saved file changed while you were editing.", "file_conflict");
        }
        const next = Buffer.from(content, "utf8");
        const previousStat = current ? await stat(file) : undefined;
        await writeMemoryFileAtomically(file, next, {
          exclusive: current === null, mode: previousStat && (previousStat.mode & 0o777),
        });
        const relativePath = toMemoryRelativePath(this.memoryRoot, file);
        await recordWorkFileChange(this.memoryRoot, file, current, next, `Update ${relativePath} via UI`, previousStat);
        if (project.expert_instance_id && Object.hasOwn(PAGE_WORK_FILES, path.relative(this.projectRootPath(project.id), file))) {
          await refreshYourPages(this.memoryRoot);
        }
        return true;
      }, Boolean(project.expert_instance_id));
    });
  }

  private async resolvePageGoalsAlias(projectId: string, file: string) {
    if (!isGoalsFile(path.relative(this.projectRootPath(projectId), file))) return file;
    const goals = await resolveExpertGoals(this.memoryRoot, projectId);
    if (goals.status === "unavailable") throw new ExpertPageFileError(400, "Your Goals is unavailable.");
    // Explicit file operations let the owner inspect either file when there is a conflict.
    return goals.status === "conflict" ? file : path.join(path.dirname(file), goals.name);
  }

  async createExpertWorkFile(projectId: string, name: string, content: string): Promise<void> {
    if (!/^[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)*\.md$/u.test(name) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])\.md$/iu.test(name)) {
      throw new ExpertPageFileError(400, "Choose a different file name.");
    }
    await this.changeProjects(async () => {
      const root = await this.expertPageRoot(projectId);
      const directory = path.join(root, "added");
      await mkdir(directory, { recursive: true });
      if (await realpath(directory) !== directory) {
        throw new ExpertPageFileError(400, "Your work points outside the page.");
      }
      const file = path.join(directory, name);
      const logicalFile = path.join(this.memoryRoot, path.relative(await realpath(this.memoryRoot), file));
      return this.changeWorkFile(logicalFile, async () => {
        try {
          await writeMemoryFileAtomically(file, content, { exclusive: true });
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "EEXIST") {
            throw new ExpertPageFileError(409, "A file with this name already exists. Choose another name.");
          }
          throw error;
        }
        await recordWorkFileChange(this.memoryRoot, logicalFile, null, Buffer.from(content, "utf8"), `Add page file ${name}`);
      });
    });
  }

  async deleteExpertWorkFile(projectId: string, requestedPath: string, expectedRevision: string): Promise<void> {
    await this.changeProjects(async () => {
      const file = await this.expertPageFile(projectId, requestedPath, true);
      const logicalFile = path.join(this.memoryRoot, path.relative(await realpath(this.memoryRoot), file));
      return this.changeWorkFile(logicalFile, async () => {
        const current = await readExistingFile(logicalFile);
        if (!current || projectFileRevision(current.toString("utf8")) !== expectedRevision) {
          throw new ExpertPageFileError(409, "This file changed. Review the latest version before deleting it.", "file_conflict");
        }
        await deleteWorkPath(this.memoryRoot, logicalFile);
      });
    });
  }

  private async changeWorkFile<T>(file: string, action: () => Promise<T>, includeCore = false): Promise<T> {
    try {
      return await withWorkFileLock(this.memoryRoot, file, action, includeCore);
    } catch (error) {
      if (error instanceof WorkFileConflictError) throw new ExpertPageFileError(409, error.message);
      if (error instanceof WorkFileHistoryError) throw new ExpertPageFileError(503, error.message);
      throw error;
    }
  }

  async expertPageFileHistory(projectId: string, requestedPath: string, version?: string) {
    await this.pendingChange;
    const file = await this.expertPageFile(projectId, requestedPath, false, true);
    const physicalRoot = await realpath(this.memoryRoot);
    const logicalFile = path.join(this.memoryRoot, path.relative(physicalRoot, file));
    const history = await historyForPath(this.memoryRoot, logicalFile);
    if (version) {
      const entry = history.find(({ commit }) => commit === version);
      const content = entry ? await readFileAtCommit(this.memoryRoot, logicalFile, entry.commit).catch(() => null) : null;
      if (content === null) throw new ExpertPageFileError(404, "This saved version is unavailable.");
      return { content };
    }
    const latest = history[0];
    const current = await readFile(file, "utf8");
    const latestSaved = latest ? await readFileAtCommit(this.memoryRoot, logicalFile, latest.commit).catch(() => null) : null;
    return { versions: history.slice(latestSaved === current ? 1 : 0).map(({ commit, timestamp }) => ({ commit, date: timestamp })) };
  }

  async prepareExpertFileRestore(projectId: string | undefined, requestedPath: string, version: string): Promise<FileRestore> {
    await this.pendingChange;
    const physicalFile = await this.expertRestoreFile(projectId, requestedPath);
    const physicalRoot = await realpath(this.memoryRoot);
    return prepareFileRestore(physicalRoot, physicalFile, version);
  }

  async restoreExpertFile(projectId: string | undefined, restore: FileRestore): Promise<void> {
    await this.changeProjects(async () => {
      const file = await this.expertRestoreFile(projectId, restore.path);
      const physicalRoot = await realpath(this.memoryRoot);
      const logicalFile = path.join(this.memoryRoot, path.relative(physicalRoot, file));
      await this.changeWorkFile(logicalFile, () => applyFileRestore(physicalRoot, file, restore), true);
      if (Object.hasOwn(PAGE_WORK_FILES, path.basename(file))) await refreshYourPages(this.memoryRoot);
    });
  }

  private async expertRestoreFile(projectId: string | undefined, requestedPath: string): Promise<string> {
    const relative = path.isAbsolute(requestedPath)
      ? toMemoryRelativePath(this.memoryRoot, resolveMemoryPath(this.memoryRoot, requestedPath))
      : requestedPath;
    const canonical = toMemoryRelativePath(this.memoryRoot, resolveMemoryPath(this.memoryRoot, relative));
    const owningPage = /^documents\/([^/]+)\/.+/u.exec(canonical)?.[1];
    if (projectId !== undefined) {
      if (owningPage !== projectId || PAGE_STEERING_FILE.test(canonical)) {
        throw new ExpertPageFileError(400, "Choose a work file on this Expert page. Use Your Agent for protected files.");
      }
      return this.expertPageFile(projectId, canonical, false, true);
    }

    // Your Agent can restore owner files even when their former page is absent
    // or the package is too damaged to load. Runtime and account state have separate controls.
    const packageFile = /^plugins\/[a-f0-9-]{36}\/package\/.+/u.test(canonical);
    const ownerFile = /^(?:AGENT(?:-user)?\.md|safety-rules\.md|me\/profile\.md|starter\/[^/]+\.md)$/u.test(canonical);
    const safeRelativePath = canonical.split("/").every((part) => ![
      ".git", ".svn", ".hg",
    ].includes(part.toLowerCase()));
    if (!safeRelativePath || !(owningPage || packageFile || ownerFile)) {
      throw new ExpertPageFileError(400, "Choose an owner file with Memory history.");
    }
    const file = resolveMemoryPath(await realpath(this.memoryRoot), canonical);
    if (await realpath(path.dirname(file)) !== path.dirname(file)) {
      throw new ExpertPageFileError(400, "The file points outside its expected location.");
    }
    const info = await lstat(file).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (info && (!info.isFile() || info.nlink !== 1 || await realpath(file) !== file)) {
      throw new ExpertPageFileError(400, "The file is not a supported Memory file.");
    }
    return file;
  }

  private async expertPageRoot(projectId: string): Promise<string> {
    if (!(await this.getProject(projectId))?.expert_instance_id) {
      throw new ExpertPageFileError(404, "This Expert page does not exist.");
    }
    const root = path.join(await realpath(this.memoryRoot), "documents", projectId);
    if (await realpath(root) !== root) throw new ExpertPageFileError(400, "The page points outside its expected location.");
    return root;
  }

  private async expertPageFile(projectId: string, requestedPath: string, workOnly = false, goalsAlias = false): Promise<string> {
    const root = await this.expertPageRoot(projectId);
    const candidate = this.resolveProjectScopedPath(projectId, requestedPath);
    if (!candidate) throw new ExpertPageFileError(400, "This file is outside the page.");
    const relative = path.relative(this.projectRootPath(projectId), candidate).split(path.sep).join("/");
    if (workOnly && (/^(?:goals|spec|plan|journal)\.md$/iu.test(relative) || PAGE_STEERING_FILE.test(relative))) {
      throw new ExpertPageFileError(400, "This page file is protected.");
    }
    const target = goalsAlias ? await this.resolvePageGoalsAlias(projectId, candidate) : candidate;
    const file = path.join(root, path.relative(this.projectRootPath(projectId), target));
    const info = await lstat(file).catch(() => null);
    if (!info?.isFile() || info.nlink !== 1 || await realpath(file) !== file) {
      throw new ExpertPageFileError(404, "This page file is unavailable.");
    }
    return file;
  }

  async attachConversation(projectId: string, conversationId: string): Promise<void> {
    return this.changeProjects(async () => {
      const effectiveProjectId = canonicalizeRootAgentProjectId(projectId);
      const projects = await this.readProjects();
      const index = projects.findIndex((project) => project.id === effectiveProjectId && isActivePage(project));
      if (index === -1) {
        return;
      }

      const currentPage = projects[index]!;
      if (currentPage.conversation_id === conversationId) return;
      this.rememberCurrentConversation(projects, currentPage);
      projects[index] = {
        ...projects[index],
        conversation_id: conversationId,
      };
      await this.writeProjects(projects);
    });
  }

  async detachConversation(projectId: string): Promise<boolean> {
    return this.changeProjects(async () => {
      const effectiveProjectId = canonicalizeRootAgentProjectId(projectId);
      const projects = await this.readProjects();
      const index = projects.findIndex((project) => project.id === effectiveProjectId && isActivePage(project));
      if (index === -1) {
        return false;
      }

      this.rememberCurrentConversation(projects, projects[index]!);
      projects[index] = {
        ...projects[index],
        conversation_id: null,
      };
      await this.writeProjects(projects);
      return true;
    });
  }

  private rememberCurrentConversation(projects: GatewayProject[], page: GatewayProject): void {
    const conversationId = page.conversation_id;
    if (conversationId && !projects.some((other) =>
      isActivePage(other) && other.id !== page.id && other.conversation_id === conversationId)) {
      this.rememberConversationPage?.(conversationId, page.id);
    }
  }

  async getProjectSkills(projectId: string): Promise<string[] | null> {
    const project = await this.getProject(canonicalizeRootAgentProjectId(projectId));
    if (!project) {
      return null;
    }
    return [...project.default_skill_ids];
  }

  async setProjectSkills(projectId: string, skillIds: string[]): Promise<boolean> {
    return this.changeProjects(async () => {
      const effectiveProjectId = canonicalizeRootAgentProjectId(projectId);
      const projects = await this.readProjects();
      const index = projects.findIndex((project) => project.id === effectiveProjectId && isActivePage(project));
      if (index === -1) {
        return false;
      }

      projects[index] = {
        ...projects[index],
        default_skill_ids: dedupeStrings(skillIds),
      };
      await this.writeProjects(projects);
      return true;
    });
  }

  async getProject(projectId: string): Promise<GatewayProject | null> {
    const effectiveProjectId = canonicalizeRootAgentProjectId(projectId);
    const projects = await this.readProjects();
    return projects.find((project) => project.id === effectiveProjectId && isActivePage(project)) ?? null;
  }

  private projectRootPath(projectId: string): string {
    return resolveMemoryPath(this.memoryRoot, `documents/${canonicalizeRootAgentProjectId(projectId)}`);
  }

  private resolveProjectScopedPath(projectId: string, requestedPath: string): string | null {
    const trimmed = requestedPath.trim();
    if (trimmed.length === 0) {
      return null;
    }

    const normalized = trimmed.replace(/\\/g, "/");
    const effectiveProjectId = canonicalizeRootAgentProjectId(projectId);
    const acceptedProjectIds = isRootAgentProjectId(projectId)
      ? [ROOT_AGENT_CANONICAL_ID, ...ROOT_AGENT_LEGACY_IDS]
      : [projectId];
    let relativePath: string | null = null;
    for (const acceptedProjectId of acceptedProjectIds) {
      if (normalized.startsWith(`documents/${acceptedProjectId}/`)) {
        relativePath = `documents/${effectiveProjectId}/${normalized.slice(`documents/${acceptedProjectId}/`.length)}`;
        break;
      }
      if (normalized.startsWith(`${acceptedProjectId}/`)) {
        relativePath = `documents/${effectiveProjectId}/${normalized.slice(`${acceptedProjectId}/`.length)}`;
        break;
      }
    }
    if (relativePath === null) {
      return null;
    }

    const absolutePath = resolveMemoryPath(this.memoryRoot, relativePath);
    const absoluteProjectRoot = this.projectRootPath(effectiveProjectId);

    if (
      absolutePath === absoluteProjectRoot ||
      !absolutePath.startsWith(`${absoluteProjectRoot}${path.sep}`)
    ) {
      return null;
    }

    return absolutePath;
  }

  private async readProjects(): Promise<GatewayProject[]> {
    await this.ensureManifest();
    const raw = await readFile(this.manifestPath, "utf8");

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return [];
    }

    if (!Array.isArray(parsed)) {
      return [];
    }

    const projects = parsed
      .map(parseProjectRecord)
      .filter((project): project is GatewayProject => project !== null);
    return this.ensureRootAgentProject(projects);
  }

  private changeProjects<T>(operation: () => Promise<T>): Promise<T> {
    const change = this.pendingChange.then(operation);
    this.pendingChange = change.then(() => undefined, () => undefined);
    return change;
  }

  private async writeProjects(projects: GatewayProject[]): Promise<void> {
    await this.ensureManifest();
    await writeMemoryFileAtomically(this.manifestPath, JSON.stringify(projects, null, 2) + "\n");
  }

  private async ensureRootAgentProject(projects: GatewayProject[]): Promise<GatewayProject[]> {
    const rootAgentEntries = projects.filter((project) => isRootAgentProjectId(project.id));
    if (rootAgentEntries.length > 0) {
      const nextProjects = normalizeRootAgentProjects(projects);
      if (JSON.stringify(nextProjects) !== JSON.stringify(projects)) {
        await this.writeProjects(nextProjects);
      }
      await this.ensureRootAgentFolderCompatibility();
      await this.ensureRootAgentScaffold();
      return nextProjects;
    }

    const nextProjects = [
      ROOT_AGENT_PROJECT,
      ...projects,
    ];
    await this.writeProjects(nextProjects);
    await this.ensureRootAgentScaffold();
    return nextProjects;
  }

  private async ensureRootAgentScaffold(): Promise<void> {
    await scaffoldProjectFiles(this.rootDir, this.memoryRoot, ROOT_AGENT_PROJECT.id, ROOT_AGENT_PROJECT.name, {
      templateId: ROOT_AGENT_TEMPLATE_ID,
      force: false,
      dryRun: false,
    });
  }

  private async ensureRootAgentFolderCompatibility(): Promise<void> {
    const canonicalPath = this.projectRootPath(ROOT_AGENT_CANONICAL_ID);
    for (const legacyId of ROOT_AGENT_LEGACY_IDS) {
      const legacyPath = resolveMemoryPath(this.memoryRoot, `documents/${legacyId}`);
      if (!existsSync(legacyPath) || existsSync(canonicalPath)) {
        continue;
      }
      await cp(legacyPath, canonicalPath, { recursive: true, force: false, errorOnExist: false });
    }
  }

  private async ensureManifest(): Promise<void> {
    await mkdir(this.documentsRoot, { recursive: true });
    if (!existsSync(this.manifestPath)) {
      await writeFile(this.manifestPath, "[]\n", "utf8");
    }
  }

  private async listProjectFilesRecursive(projectId: string, root: string, includeSavedTime: boolean): Promise<GatewayProjectFile[]> {
    const files: GatewayProjectFile[] = [];
    const visit = async (directory: string, relativeDirectory = ""): Promise<void> => {
      const entries = await readdir(directory, { withFileTypes: true });
      for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
        if (entry.name.startsWith(".")) {
          continue;
        }
        const relativePath = relativeDirectory ? `${relativeDirectory}/${entry.name}` : entry.name;
        const absolutePath = path.join(directory, entry.name);
        if (entry.isDirectory()) {
          await visit(absolutePath, relativePath);
          continue;
        }
        if (entry.isFile()) {
          files.push({
            name: relativePath,
            path: `documents/${projectId}/${relativePath}`,
            ...(includeSavedTime ? { last_saved_at: (await stat(absolutePath)).mtime.toISOString() } : {}),
          });
        }
      }
    };
    await visit(root);
    return files.sort((left, right) => left.name.localeCompare(right.name));
  }
}

function normalizeRootAgentProjects(projects: GatewayProject[]): GatewayProject[] {
  const rootEntries = projects.filter((project) => isRootAgentProjectId(project.id));
  if (rootEntries.length === 0) {
    return projects;
  }

  const nonRootEntries = projects.filter((project) => !isRootAgentProjectId(project.id));
  const canonicalEntry = rootEntries.find((project) => project.id === ROOT_AGENT_CANONICAL_ID);
  const primaryEntry = canonicalEntry ?? rootEntries[0]!;
  const conversationIds = dedupeStrings(
    rootEntries
      .map((project) => project.conversation_id)
      .filter((conversationId): conversationId is string => typeof conversationId === "string" && conversationId.trim().length > 0)
  );
  const rootAgent: GatewayProject = {
    id: ROOT_AGENT_CANONICAL_ID,
    name: ROOT_AGENT_DISPLAY_NAME,
    icon: ROOT_AGENT_ICON,
    conversation_id: primaryEntry.conversation_id ?? (conversationIds.length === 1 ? conversationIds[0]! : null),
    default_skill_ids: dedupeStrings(rootEntries.flatMap((project) => project.default_skill_ids)),
  };

  if (conversationIds.length <= 1) {
    return [rootAgent, ...nonRootEntries];
  }

  return [
    rootAgent,
    ...rootEntries
      .filter((project) => project.id !== ROOT_AGENT_CANONICAL_ID)
      .map((project) => ({
        ...project,
        name: ROOT_AGENT_DISPLAY_NAME,
        icon: ROOT_AGENT_ICON,
      })),
    ...nonRootEntries,
  ];
}

function parseProjectRecord(value: unknown): GatewayProject | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }

  const record = value as Record<string, unknown>;
  const id = record.id;
  const name = record.name;
  const icon = record.icon;
  const conversationId = record.conversation_id;
  const defaultSkillIds = record.default_skill_ids;
  const draftSave = expertDraftSaveSchema.safeParse(record.expert_draft_save);

  if (typeof id !== "string" || id.trim().length === 0) {
    return null;
  }

  if (typeof name !== "string" || name.trim().length === 0) {
    return null;
  }

  if (typeof icon !== "string" || icon.trim().length === 0) {
    return null;
  }

  if (conversationId !== null && conversationId !== undefined && typeof conversationId !== "string") {
    return null;
  }

  if (defaultSkillIds !== undefined && !Array.isArray(defaultSkillIds)) {
    return null;
  }

  return {
    id: id.trim(),
    name: name.trim(),
    icon: icon.trim(),
    conversation_id: typeof conversationId === "string" ? conversationId : null,
    ...(record.expert_instance_id === null || (typeof record.expert_instance_id === "string" &&
      /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/u.test(record.expert_instance_id))
      ? { expert_instance_id: record.expert_instance_id }
      : {}),
    ...(draftSave.success ? { expert_draft_save: draftSave.data } : {}),
    default_skill_ids: Array.isArray(defaultSkillIds)
      ? dedupeStrings(defaultSkillIds.filter((entry): entry is string => typeof entry === "string"))
      : [],
  };
}

function dedupeStrings(values: string[]): string[] {
  const seen = new Set<string>();
  const deduped: string[] = [];
  for (const value of values) {
    const normalized = value.trim();
    if (!normalized || seen.has(normalized)) {
      continue;
    }
    seen.add(normalized);
    deduped.push(normalized);
  }
  return deduped;
}

export function isProjectMetadata(value: Record<string, unknown> | undefined): value is Record<string, unknown> & { project: string } {
  return typeof value?.project === "string" && value.project.trim().length > 0;
}

export function projectScopedRelativePath(memoryRoot: string, absolutePath: string): string {
  return toMemoryRelativePath(path.resolve(memoryRoot), path.resolve(absolutePath));
}
