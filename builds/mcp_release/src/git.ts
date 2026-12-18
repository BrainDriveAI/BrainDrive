import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { access, cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

type GitResult = {
  stdout: string;
  stderr: string;
};

export class WorkFileConflictError extends Error {}

function gitExecutable(): string {
  return process.env.BRAINDRIVE_GIT_EXECUTABLE || "git";
}

/** Cooperating Gateway and MCP writers use the same prepared ref transaction. */
export async function withWorkFileLock<T>(
  memoryRoot: string,
  file: string,
  action: (isWorkFile: boolean) => Promise<T>,
  includeGoals = false,
): Promise<T> {
  const [area, page, folder, nested] = path.relative(memoryRoot, file).replace(/\\/g, "/").toLowerCase().split("/");
  const goals = includeGoals && nested === undefined && (folder === "goals.md" || folder === "spec.md");
  const profile = area === "me" && page === "profile.md" && folder === undefined;
  if (!profile && (area !== "documents" || !page || (folder !== "added" && folder !== undefined && !goals))) {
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
    return await action(folder === "added" || goals);
  } finally {
    // Ending the session aborts the transaction and releases the lock without creating a ref.
    git.stdin.end();
    await finished;
  }
}

async function runGit(args: string[], cwd: string): Promise<GitResult> {
  const safeArgs = ["-c", `safe.directory=${cwd}`, ...args];
  return new Promise((resolve, reject) => {
    const child = spawn(gitExecutable(), safeArgs, {
      cwd,
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "PAA MCP",
        GIT_AUTHOR_EMAIL: "paa-mcp@local",
        GIT_COMMITTER_NAME: "PAA MCP",
        GIT_COMMITTER_EMAIL: "paa-mcp@local",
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
  await mkdir(memoryRoot, { recursive: true });

  const ownsGitDirectory = await hasOwnGitDirectory(memoryRoot);
  if (!ownsGitDirectory) {
    await runGit(["init"], memoryRoot);
  }

  const gitignorePath = path.join(memoryRoot, ".gitignore");
  await writeIfMissing(gitignorePath, "conversations/*.db-wal\nconversations/*.db-shm\nexports/*.tar.gz\n");

  const status = await runGit(["status", "--porcelain"], memoryRoot);
  // Do not turn later operation changes into another baseline commit. The
  // caller commits the write/edit/delete with its specific audit message.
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

export async function commitMemoryChange(memoryRoot: string, message: string): Promise<void> {
  const status = await runGit(["status", "--porcelain"], memoryRoot);
  if (status.stdout.trim().length === 0) {
    return;
  }

  await runGit(["add", "."], memoryRoot);
  await runGit(["commit", "-m", message], memoryRoot).catch(async (error: Error) => {
    if (!error.message.includes("nothing to commit")) {
      throw error;
    }
  });
}

export async function commitWorkFileChange(memoryRoot: string, relativePath: string, message: string, ...relatedPaths: string[]): Promise<void> {
  const scopes = [relativePath, ...relatedPaths].map((file) => `:(literal)${file}`);
  const untracked = await runGit(["ls-files", "--others", "--exclude-standard", "-z", "--", ...scopes], memoryRoot);
  const newPaths = untracked.stdout.split("\0").filter(Boolean).map((file) => `:(literal)${file}`);
  if (newPaths.length) await runGit(["add", "--intent-to-add", "--", ...newPaths], memoryRoot);
  try {
    const status = await Promise.all(scopes.map((scope) => runGit(["status", "--porcelain", "--", scope], memoryRoot)));
    const changed = scopes.filter((_, index) => status[index].stdout.trim());
    if (changed.length) await runGit(["commit", "-m", message, "--", ...changed], memoryRoot);
  } catch (error) {
    if (newPaths.length) await runGit(["reset", "--quiet", "--", ...newPaths], memoryRoot).catch(() => {});
    throw error;
  }
}

export async function memoryGitDirectory(memoryRoot: string): Promise<string> {
  return (await runGit(["rev-parse", "--absolute-git-dir"], memoryRoot)).stdout.replace(/\r?\n$/u, "");
}

export async function historyForPath(
  memoryRoot: string,
  targetPath: string
): Promise<Array<{ commit: string; message: string; timestamp: string }>> {
  const relativePath = path.relative(memoryRoot, targetPath);
  const result = await runGit(["log", "--format=%H%x1f%s%x1f%aI", "--", relativePath], memoryRoot);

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
  const snapshotParent = await mkdtemp(path.join(tmpdir(), "paa-memory-export-"));
  const snapshotRoot = path.join(snapshotParent, "snapshot");

  try {
    await cp(memoryRoot, snapshotRoot, { recursive: true, force: true });
    await mkdir(path.dirname(destinationPath), { recursive: true });
    await createTarArchive(snapshotRoot, destinationPath);
  } finally {
    await rm(snapshotParent, { recursive: true, force: true });
  }
}

async function createTarArchive(sourceRoot: string, destinationPath: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const child = spawn("tar", ["-czf", destinationPath, "."], { cwd: sourceRoot });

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

async function writeIfMissing(filePath: string, content: string): Promise<void> {
  try {
    await access(filePath);
  } catch {
    await writeFile(filePath, content, "utf8");
  }
}
