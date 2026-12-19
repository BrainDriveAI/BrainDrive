import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

type GitResult = {
  stdout: string;
  stderr: string;
};

export class WorkFileConflictError extends Error {}

export function gitExecutable(): string {
  return process.env.BRAINDRIVE_GIT_EXECUTABLE || "git";
}

/** Cooperating Gateway and MCP writers use the same prepared ref transaction. */
export async function withWorkFileLock<T>(
  memoryRoot: string,
  file: string,
  action: (isWorkFile: boolean) => Promise<T>,
  includeCore = false,
): Promise<T> {
  const [area, page, folder, nested] = path.relative(memoryRoot, file).replace(/\\/g, "/").toLowerCase().split("/");
  const core = includeCore && nested === undefined && (folder === "goals.md" || folder === "spec.md" || folder === "plan.md" || folder === "journal.md");
  const profile = area === "me" && page === "profile.md" && folder === undefined;
  if (!profile && (area !== "documents" || !page || (folder !== "added" && folder !== undefined && !core))) {
    return action(false);
  }

  const key = createHash("sha256").update((profile ? "me/profile.md" : page).normalize("NFC")).digest("hex");
  const ref = `refs/braindrive/work-files/${key}`;
  const git = spawn(gitExecutable(), ["-c", `safe.directory=${memoryRoot}`, "update-ref", "--stdin"], {
    cwd: memoryRoot,
    env: { ...process.env, LC_ALL: "C" },
    stdio: ["pipe", "pipe", "pipe"],
  });
  git.stdin.on("error", () => {});
  let stderr = "";
  git.stderr.on("data", (chunk) => { stderr += String(chunk); });
  const finished = new Promise<void>((resolve) => {
    git.once("close", () => resolve());
  });
  const locked = new Promise<boolean>((resolve) => {
    let stdout = "";
    git.stdout.on("data", (chunk) => {
      stdout += String(chunk);
      if (stdout.includes("prepare: ok")) resolve(true);
    });
    git.once("error", () => resolve(false));
    void finished.then(() => resolve(false));
  });
  git.stdin.write(`start\nverify ${ref}\nprepare\n`);

  try {
    if (!await locked) {
      if (stderr.includes("cannot lock ref") && stderr.includes("File exists")) {
        throw new WorkFileConflictError(profile ? "The profile is being saved. Try again." : "Work files on this page are being saved. Try again.");
      }
      throw new Error("The Work file lock could not be opened.");
    }
    return await action(folder === "added" || core);
  } finally {
    // Ending the session aborts the transaction and releases the lock without creating a ref.
    git.stdin.end();
    await finished;
  }
}

const MEMORY_GITIGNORE_ENTRIES = [
  "conversations/*.db-wal",
  "conversations/*.db-shm",
  "exports/*.tar.gz",
  "system/updates/backups/*.tar.gz",
];

const MEMORY_ARCHIVE_EXCLUDES = [
  "./.git",
  "./.git/*",
  "./exports/*.tar.gz",
  "./system/updates/backups/*.tar.gz",
];

async function runGit(args: string[], cwd: string): Promise<GitResult> {
  const safeArgs = ["-c", `safe.directory=${cwd}`, ...args];
  return new Promise((resolve, reject) => {
    const child = spawn(gitExecutable(), safeArgs, {
      cwd,
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "PAA MVP",
        GIT_AUTHOR_EMAIL: "paa-mvp@local",
        GIT_COMMITTER_NAME: "PAA MVP",
        GIT_COMMITTER_EMAIL: "paa-mvp@local",
      },
    });

    let stdout = "";
    let stderr = "";

    child.stdout.on("data", (chunk) => {
      stdout += String(chunk);
    });

    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });

    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) {
        resolve({ stdout, stderr });
        return;
      }

      reject(new Error(stderr || stdout || `git ${safeArgs.join(" ")} failed with ${code}`));
    });
  });
}

export async function ensureGitReady(memoryRoot: string): Promise<void> {
  const ownsGitDirectory = await hasOwnGitDirectory(memoryRoot);
  if (!ownsGitDirectory) {
    await runGit(["init"], memoryRoot);
  }

  const gitignorePath = path.join(memoryRoot, ".gitignore");
  await ensureGitIgnoreEntries(gitignorePath, MEMORY_GITIGNORE_ENTRIES);

  const status = await runGit(["status", "--porcelain"], memoryRoot);
  // Only the first call is responsible for creating the baseline commit. Once
  // the repository has a HEAD, pending changes belong to the operation that
  // created them and must be committed by commitMemoryChange with its
  // operation-specific message. Otherwise a history read or tool call can
  // swallow a Write/Edit/Delete change under "Initialize memory root".
  const hasHead = ownsGitDirectory && await hasGitHead(memoryRoot);
  if (status.stdout.trim().length > 0 && !hasHead) {
    await runGit(["add", "."], memoryRoot);
    await runGit(["commit", "-m", "Initialize memory root"], memoryRoot).catch(async (error: Error) => {
      if (!error.message.includes("nothing to commit")) {
        throw error;
      }
    });
  }
}

async function hasGitHead(memoryRoot: string): Promise<boolean> {
  try {
    await runGit(["rev-parse", "--verify", "HEAD"], memoryRoot);
    return true;
  } catch {
    return false;
  }
}

async function hasOwnGitDirectory(memoryRoot: string): Promise<boolean> {
  try {
    await access(path.join(memoryRoot, ".git"));
    return true;
  } catch {
    return false;
  }
}

export async function commitMemoryChange(memoryRoot: string, message: string, ...filePaths: string[]): Promise<void> {
  if (filePaths.length === 0) {
    const status = await runGit(["status", "--porcelain"], memoryRoot);
    if (!status.stdout.trim()) return;
    await runGit(["add", "."], memoryRoot);
    await runGit(["commit", "-m", message], memoryRoot);
    return;
  }

  const scopes = filePaths.map((file) => `:(literal)${file}`);
  const status = await Promise.all(scopes.map((scope) => runGit(["status", "--porcelain", "--", scope], memoryRoot)));
  const changed = scopes.filter((_, index) => status[index].stdout.trim());
  if (changed.length) await runGit(["commit", "-m", message, "--", ...changed], memoryRoot);
}

export async function commitMemoryPathWithNewFiles(memoryRoot: string, message: string, filePath: string, ...relatedPaths: string[]): Promise<void> {
  const paths = [filePath, ...relatedPaths];
  await withNewMemoryPaths(memoryRoot, paths, () => commitMemoryChange(memoryRoot, message, ...paths));
}

export async function commitMemorySnapshot(memoryRoot: string, message: string): Promise<void> {
  await withNewMemoryPaths(memoryRoot, ["."], async () => {
    await runGit(["commit", "--allow-empty", "-m", message, "--", "."], memoryRoot);
  });
}

async function withNewMemoryPaths(memoryRoot: string, paths: string[], commit: () => Promise<void>): Promise<void> {
  const scopes = paths.map((file) => `:(literal)${file}`);
  const untracked = await runGit(["ls-files", "--others", "--exclude-standard", "-z", "--", ...scopes], memoryRoot);
  const newPaths = untracked.stdout.split("\0").filter(Boolean).map((entry) => `:(literal)${entry}`);
  if (newPaths.length) await runGit(["add", "--intent-to-add", "--", ...newPaths], memoryRoot);
  try {
    await commit();
  } catch (error) {
    if (newPaths.length) await runGit(["reset", "--quiet", "--", ...newPaths], memoryRoot).catch(() => {});
    throw error;
  }
}

export async function memoryGitDirectory(memoryRoot: string): Promise<string> {
  return (await runGit(["rev-parse", "--absolute-git-dir"], memoryRoot)).stdout.replace(/\r?\n$/u, "");
}

export async function historyForPath(memoryRoot: string, targetPath: string): Promise<Array<{ commit: string; message: string; timestamp: string }>> {
  const relativePath = path.relative(memoryRoot, targetPath);
  const result = await runGit([
    "log",
    "--format=%H%x1f%s%x1f%aI",
    "--",
    relativePath,
  ], memoryRoot);

  return result.stdout
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [commit, message, timestamp] = line.split("\u001f");
      return { commit, message, timestamp };
    });
}

export async function readFileAtCommit(memoryRoot: string, targetPath: string, commit: string): Promise<string> {
  const relativePath = path.relative(memoryRoot, targetPath).replace(/\\/g, "/");
  const result = await runGit(["show", `${commit}:${relativePath}`], memoryRoot);
  return result.stdout;
}

export async function exportMemoryArchive(memoryRoot: string, destinationPath: string): Promise<void> {
  await mkdir(path.dirname(destinationPath), { recursive: true });
  await createTarArchive(memoryRoot, destinationPath, buildMemoryArchiveExcludes(memoryRoot, destinationPath));
}

function buildMemoryArchiveExcludes(memoryRoot: string, destinationPath: string): string[] {
  const excludes = [...MEMORY_ARCHIVE_EXCLUDES];
  const relativeDestination = path.relative(memoryRoot, destinationPath);
  if (relativeDestination && !relativeDestination.startsWith("..") && !path.isAbsolute(relativeDestination)) {
    excludes.push(`./${relativeDestination.split(path.sep).join("/")}`);
  }
  return excludes;
}

async function createTarArchive(sourceRoot: string, destinationPath: string, excludePatterns: string[] = []): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const child = spawn(
      "tar",
      [...excludePatterns.map((pattern) => `--exclude=${pattern}`), "-czf", destinationPath, "."],
      { cwd: sourceRoot }
    );

    let stderr = "";
    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });

    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) {
        resolve();
        return;
      }

      reject(new Error(stderr || `tar failed with ${code}`));
    });
  });
}

async function ensureGitIgnoreEntries(filePath: string, entries: string[]): Promise<void> {
  let existing = "";
  try {
    existing = await readFile(filePath, "utf8");
  } catch {
    // Create the file below.
  }

  const existingEntries = new Set(
    existing
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
  );
  const missingEntries = entries.filter((entry) => !existingEntries.has(entry));
  if (missingEntries.length === 0) {
    return;
  }

  const prefix = existing.length > 0 && !existing.endsWith("\n") ? "\n" : "";
  await writeFile(filePath, `${existing}${prefix}${missingEntries.join("\n")}\n`, "utf8");
}
