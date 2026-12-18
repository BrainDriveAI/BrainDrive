import path from "node:path";
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { describe, expect, it, vi } from "vitest";

import { ensureGitReady, exportMemoryArchive } from "../git.js";
import { exportMemoryDownload } from "./export.js";
import { exportMigrationArchive, findMigrationRecovery, importMigrationArchive } from "./migration.js";

const execFileAsync = promisify(execFile);

async function writeFixtureMemory(memoryRoot: string, marker: string): Promise<void> {
  await mkdir(path.join(memoryRoot, "conversations"), { recursive: true });
  await mkdir(path.join(memoryRoot, "documents"), { recursive: true });
  await mkdir(path.join(memoryRoot, "preferences"), { recursive: true });
  await writeFile(path.join(memoryRoot, "AGENT.md"), `# ${marker}\n`, "utf8");
  await writeFile(path.join(memoryRoot, "preferences", "default.json"), `{"default_model":"${marker}"}\n`, "utf8");
  await writeFile(path.join(memoryRoot, "documents", "projects.json"), "[]\n", "utf8");
}

describe("memory migration archive", () => {
  it("cleans up browser downloads after successful reads and abandoned streams", async () => {
    const tempRoot = await mkdtemp(path.join(os.tmpdir(), "paa-download-test-"));
    const memoryRoot = path.join(tempRoot, "memory");
    const staging = path.join(tempRoot, "staging");
    try {
      await writeFixtureMemory(memoryRoot, "download");
      await mkdir(staging);
      vi.stubEnv("TMPDIR", staging);
      vi.stubEnv("TEMP", staging);
      vi.stubEnv("TMP", staging);
      vi.stubEnv("PAA_SECRETS_HOME", path.join(tempRoot, "secrets"));

      const [completed, abandoned] = await Promise.all([
        exportMemoryDownload(memoryRoot),
        exportMemoryDownload(memoryRoot),
      ]);
      const chunks: Buffer[] = [];
      for await (const chunk of completed.stream) chunks.push(Buffer.from(chunk));
      expect(Buffer.concat(chunks).subarray(0, 2)).toEqual(Buffer.from([0x1f, 0x8b]));
      expect(await readdir(staging)).toHaveLength(1);

      abandoned.stream.destroy();
      await vi.waitFor(async () => expect(await readdir(staging)).toEqual([]));
      expect(await readdir(memoryRoot)).not.toContain("exports");
    } finally {
      vi.unstubAllEnvs();
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("exports and imports memory plus secrets", async () => {
    const tempRoot = await mkdtemp(path.join(os.tmpdir(), "paa-migration-test-"));
    const sourceMemory = path.join(tempRoot, "source-memory");
    const targetMemory = path.join(tempRoot, "target-memory");
    const sourceSecrets = path.join(tempRoot, "source-secrets");
    const targetSecrets = path.join(tempRoot, "target-secrets");
    const sourceSecretsPaths = {
      homeDir: sourceSecrets,
      vaultPath: path.join(sourceSecrets, "vault.json"),
      keyPath: path.join(sourceSecrets, "master-key.json"),
    };
    const targetSecretsPaths = {
      homeDir: targetSecrets,
      vaultPath: path.join(targetSecrets, "vault.json"),
      keyPath: path.join(targetSecrets, "master-key.json"),
    };

    try {
      await writeFixtureMemory(sourceMemory, "source-model");
      await writeFixtureMemory(targetMemory, "target-model");
      await mkdir(sourceSecrets, { recursive: true });
      await mkdir(targetSecrets, { recursive: true });
      await writeFile(sourceSecretsPaths.vaultPath, '{"entries":{"provider/openrouter/api_key":"encrypted"}}\n', "utf8");
      await writeFile(sourceSecretsPaths.keyPath, '{"key_id":"k1","key_b64":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="}\n', "utf8");
      await writeFile(targetSecretsPaths.vaultPath, '{"entries":{}}\n', "utf8");
      await writeFile(targetSecretsPaths.keyPath, '{"key_id":"old","key_b64":"BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB="}\n', "utf8");
      await ensureGitReady(targetMemory);
      const git = async (...args: string[]) => (await execFileAsync("git", ["-C", targetMemory, ...args])).stdout.trim();
      const previous = await git("rev-parse", "HEAD");

      const exported = await exportMigrationArchive(sourceMemory, {
        secretsPaths: sourceSecretsPaths,
      });

      await writeFile(path.join(targetMemory, "documents", "old-file.md"), "stale\n", "utf8");
      const blockedRecoveryDirectory = path.join(targetSecrets, "migration-recovery");
      await writeFile(blockedRecoveryDirectory, "synthetic unavailable recovery location");
      await expect(importMigrationArchive(exported.archive_path, {
        memoryRoot: targetMemory,
        secretsPaths: targetSecretsPaths,
        preserveRecovery: true,
      })).rejects.toThrow();
      expect(await readFile(path.join(targetMemory, "documents", "old-file.md"), "utf8")).toBe("stale\n");
      expect(await git("rev-parse", "HEAD")).toBe(previous);
      await rm(blockedRecoveryDirectory);

      const indexLock = path.join(targetMemory, ".git", "index.lock");
      await writeFile(indexLock, "");
      await expect(importMigrationArchive(exported.archive_path, {
        memoryRoot: targetMemory,
        secretsPaths: targetSecretsPaths,
        preserveRecovery: true,
      })).rejects.toThrow(/index\.lock/u);
      expect(await readFile(path.join(targetMemory, "documents", "old-file.md"), "utf8")).toBe("stale\n");
      expect(await readFile(targetSecretsPaths.vaultPath, "utf8")).toBe('{"entries":{}}\n');
      expect(await findMigrationRecovery(targetMemory, targetSecretsPaths)).toBeNull();
      expect(await git("rev-parse", "HEAD")).toBe(previous);
      await rm(indexLock);

      const imported = await importMigrationArchive(exported.archive_path, {
        memoryRoot: targetMemory,
        secretsPaths: targetSecretsPaths,
        preserveRecovery: true,
      });

      expect(imported.source_format).toBe("migration-v1");
      expect(imported.restored.memory).toBe(true);
      expect(imported.restored.secrets).toBe(true);

      const importedPreferences = await readFile(path.join(targetMemory, "preferences", "default.json"), "utf8");
      expect(importedPreferences).toContain("source-model");
      await expect(readFile(path.join(targetMemory, "documents", "old-file.md"), "utf8")).rejects.toMatchObject({
        code: "ENOENT",
      });

      const importedVault = await readFile(targetSecretsPaths.vaultPath, "utf8");
      expect(importedVault).toContain("provider/openrouter/api_key");
      expect(await git("rev-parse", "HEAD^")).toBe(previous);
      expect(await git("log", "-1", "--format=%s")).toBe("Import Memory download");
      expect(await git("show", "HEAD:AGENT.md")).toBe("# source-model");
      const recovery = await findMigrationRecovery(targetMemory, targetSecretsPaths);
      expect(recovery).not.toBeNull();
      const { stdout } = await execFileAsync("tar", ["-tzf", recovery!.archivePath]);
      expect(stdout).toContain("./memory/documents/old-file.md");
      expect(stdout).not.toMatch(/(?:^|\/)secrets\/|(?:vault|master-key)\.json|\/\.git\//mu);
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("imports legacy memory-only archives without touching secrets", async () => {
    const tempRoot = await mkdtemp(path.join(os.tmpdir(), "paa-migration-legacy-test-"));
    const sourceMemory = path.join(tempRoot, "legacy-memory-source");
    const targetMemory = path.join(tempRoot, "legacy-memory-target");
    const archivePath = path.join(tempRoot, "legacy-export.tar.gz");
    const targetSecrets = path.join(tempRoot, "target-secrets");
    const targetSecretsPaths = {
      homeDir: targetSecrets,
      vaultPath: path.join(targetSecrets, "vault.json"),
      keyPath: path.join(targetSecrets, "master-key.json"),
    };

    try {
      await writeFixtureMemory(sourceMemory, "legacy-source-model");
      await writeFixtureMemory(targetMemory, "legacy-target-model");
      await mkdir(targetSecrets, { recursive: true });
      await writeFile(targetSecretsPaths.vaultPath, '{"entries":{"existing":"secret"}}\n', "utf8");

      await exportMemoryArchive(sourceMemory, archivePath);
      const imported = await importMigrationArchive(archivePath, {
        memoryRoot: targetMemory,
        secretsPaths: targetSecretsPaths,
      });

      expect(imported.source_format).toBe("legacy-memory-export");
      expect(imported.restored.memory).toBe(true);
      expect(imported.restored.secrets).toBe(false);
      expect(imported.warnings.some((warning) => warning.includes("legacy"))).toBe(true);

      const importedPreferences = await readFile(path.join(targetMemory, "preferences", "default.json"), "utf8");
      expect(importedPreferences).toContain("legacy-source-model");
      const existingVault = await readFile(targetSecretsPaths.vaultPath, "utf8");
      expect(existingVault).toContain("existing");
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("preserves the target git repository during import", async () => {
    const tempRoot = await mkdtemp(path.join(os.tmpdir(), "paa-migration-git-preserve-test-"));
    const sourceMemory = path.join(tempRoot, "source-memory");
    const targetMemory = path.join(tempRoot, "target-memory");
    const targetSecrets = path.join(tempRoot, "target-secrets");
    const targetSecretsPaths = {
      homeDir: targetSecrets,
      vaultPath: path.join(targetSecrets, "vault.json"),
      keyPath: path.join(targetSecrets, "master-key.json"),
    };
    const protectedObjectDir = path.join(targetMemory, ".git", "objects", "1f");

    try {
      await writeFixtureMemory(sourceMemory, "source-model");
      await writeFixtureMemory(targetMemory, "target-model");
      await ensureGitReady(targetMemory);
      await mkdir(protectedObjectDir, { recursive: true });
      await writeFile(path.join(protectedObjectDir, "539fb90d1ed07a267a221557d2e0f9e60a5bc7"), "git object\n", "utf8");
      await chmod(protectedObjectDir, 0o555);

      const exported = await exportMigrationArchive(sourceMemory);
      const imported = await importMigrationArchive(exported.archive_path, {
        memoryRoot: targetMemory,
        secretsPaths: targetSecretsPaths,
      });

      expect(imported.source_format).toBe("migration-v1");
      expect(imported.restored.memory).toBe(true);
      await expect(
        readFile(path.join(protectedObjectDir, "539fb90d1ed07a267a221557d2e0f9e60a5bc7"), "utf8")
      ).resolves.toContain("git object");

      const importedPreferences = await readFile(path.join(targetMemory, "preferences", "default.json"), "utf8");
      expect(importedPreferences).toContain("source-model");
    } finally {
      await chmod(protectedObjectDir, 0o755).catch(() => {});
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("excludes generated archives and git internals from memory archives", async () => {
    const tempRoot = await mkdtemp(path.join(os.tmpdir(), "paa-migration-exclude-test-"));
    const sourceMemory = path.join(tempRoot, "source-memory");
    const archivePath = path.join(sourceMemory, "system", "updates", "backups", "starter-pack-test.tar.gz");

    try {
      await writeFixtureMemory(sourceMemory, "source-model");
      await mkdir(path.join(sourceMemory, ".git", "objects"), { recursive: true });
      await mkdir(path.join(sourceMemory, "exports"), { recursive: true });
      await mkdir(path.join(sourceMemory, "system", "updates", "backups"), { recursive: true });
      await writeFile(path.join(sourceMemory, ".git", "objects", "large-pack"), "git internals\n", "utf8");
      await writeFile(path.join(sourceMemory, "exports", "old-export.tar.gz"), "old export\n", "utf8");
      await writeFile(path.join(sourceMemory, "system", "updates", "backups", "old-backup.tar.gz"), "old backup\n", "utf8");

      await exportMemoryArchive(sourceMemory, archivePath);

      const { stdout } = await execFileAsync("tar", ["-tzf", archivePath]);
      const entries = stdout
        .split("\n")
        .map((entry) => entry.replace(/\r$/, ""))
        .filter(Boolean);

      expect(entries).toContain("./documents/projects.json");
      expect(entries.some((entry) => entry.startsWith("./.git"))).toBe(false);
      expect(entries.some((entry) => entry.startsWith("./exports/") && entry.endsWith(".tar.gz"))).toBe(false);
      expect(entries.some((entry) => entry.startsWith("./system/updates/backups/") && entry.endsWith(".tar.gz"))).toBe(false);
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("excludes generated archives and git internals from migration archives", async () => {
    const tempRoot = await mkdtemp(path.join(os.tmpdir(), "paa-migration-archive-exclude-test-"));
    const sourceMemory = path.join(tempRoot, "source-memory");

    try {
      await writeFixtureMemory(sourceMemory, "source-model");
      await mkdir(path.join(sourceMemory, ".git", "objects"), { recursive: true });
      await mkdir(path.join(sourceMemory, "exports"), { recursive: true });
      await mkdir(path.join(sourceMemory, "system", "updates", "backups"), { recursive: true });
      await writeFile(path.join(sourceMemory, ".git", "objects", "large-pack"), "git internals\n", "utf8");
      await writeFile(path.join(sourceMemory, "exports", "old-export.tar.gz"), "old export\n", "utf8");
      await writeFile(path.join(sourceMemory, "system", "updates", "backups", "old-backup.tar.gz"), "old backup\n", "utf8");

      const exported = await exportMigrationArchive(sourceMemory);

      const { stdout } = await execFileAsync("tar", ["-tzf", exported.archive_path]);
      const entries = stdout
        .split("\n")
        .map((entry) => entry.replace(/\r$/, ""))
        .filter(Boolean);

      expect(entries).toContain("./memory/documents/projects.json");
      expect(entries.some((entry) => entry.startsWith("./memory/.git"))).toBe(false);
      expect(entries.some((entry) => entry.startsWith("./memory/exports/") && entry.endsWith(".tar.gz"))).toBe(false);
      expect(
        entries.some((entry) => entry.startsWith("./memory/system/updates/backups/") && entry.endsWith(".tar.gz"))
      ).toBe(false);
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
  });
});
