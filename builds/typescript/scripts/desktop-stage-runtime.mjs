import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { access, chmod, cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { availableParallelism, tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import path from "node:path";
import process from "node:process";

const execFileAsync = promisify(execFile);
const scriptRoot = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(scriptRoot, "..");
const mcpRoot = path.resolve(projectRoot, "..", "mcp_release");
const outputRoot = path.join(projectRoot, "src-tauri", "desktop-runtime");
const isWindows = process.platform === "win32";
const npmExecutable = process.platform === "win32" ? "npm.cmd" : "npm";
const macGitVersion = "2.56.1";
const macGitSourceSha256 = "f0b0bf89264b9bd2e1c640363e7529643989da76281600473c50745cd34a607f";

async function assertPathExists(targetPath, label) {
  try {
    await access(targetPath, constants.F_OK);
  } catch {
    throw new Error(`${label} was not found at ${targetPath}`);
  }
}

async function copyDirectory(source, destination) {
  await assertPathExists(source, "Required runtime directory");
  await mkdir(path.dirname(destination), { recursive: true });
  await cp(source, destination, { recursive: true, force: true });
}

async function copyFile(source, destination) {
  await assertPathExists(source, "Required runtime file");
  await mkdir(path.dirname(destination), { recursive: true });
  await cp(source, destination, { force: true });
}

async function pruneDevDependencies(runtimeRoot) {
  await execFileAsync(npmExecutable, ["prune", "--omit=dev"], {
    cwd: runtimeRoot,
    shell: isWindows,
    env: {
      ...process.env,
      NODE_ENV: "production",
    },
  });
}

async function stageMacGit() {
  const scratch = await mkdtemp(path.join(tmpdir(), "braindrive-desktop-git-"));
  const archiveName = `git-${macGitVersion}.tar.xz`;
  const archive = path.join(scratch, archiveName);
  const source = path.join(scratch, `git-${macGitVersion}`);
  const destination = path.join(outputRoot, "git");
  const executables = ["git", "git-remote-http", "git-remote-https"];

  try {
    await execFileAsync("/usr/bin/curl", [
      "--fail", "--location", "--silent", "--show-error", "--retry", "2", "--proto", "=https",
      "--output", archive, `https://www.kernel.org/pub/software/scm/git/${archiveName}`,
    ]);
    const digest = createHash("sha256").update(await readFile(archive)).digest("hex");
    if (digest !== macGitSourceSha256) {
      throw new Error(`Bundled Git source checksum mismatch for ${archiveName}`);
    }
    await execFileAsync("/usr/bin/tar", ["-xf", archive, "-C", scratch]);

    const { stdout: sdk } = await execFileAsync("/usr/bin/xcrun", ["--sdk", "macosx", "--show-sdk-path"]);
    const env = {
      PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
      SDKROOT: sdk.trim(),
      MACOSX_DEPLOYMENT_TARGET: process.env.MACOSX_DEPLOYMENT_TARGET || "11.0",
      // The bundled Git commands use the C implementation and build without Cargo.
      NO_RUST: "YesPlease",
    };
    await execFileAsync("/usr/bin/make", [
      "-j", String(Math.min(availableParallelism(), 8)), "CC=/usr/bin/clang", "prefix=/usr/local",
      "NO_HOMEBREW=YesPlease", "NO_DARWIN_PORTS=YesPlease", "NO_FINK=YesPlease",
      "NO_GETTEXT=YesPlease", "NO_EXPAT=YesPlease", "NO_OPENSSL=YesPlease",
      "CURL_CFLAGS=-D_DARWIN_C_SOURCE", "CURL_LDFLAGS=-lcurl", ...executables,
    ], { cwd: source, env, maxBuffer: 4 * 1024 * 1024 });
    await execFileAsync("/usr/bin/make", ["-C", "templates", "all"], { cwd: source, env });

    for (const name of executables) {
      const executable = path.join(destination, name);
      await copyFile(path.join(source, name), executable);
      await chmod(executable, 0o755);
      const { stdout: libraries } = await execFileAsync("/usr/bin/otool", ["-L", executable]);
      for (const line of libraries.trimEnd().split("\n").slice(1)) {
        if (!/^\s*(?:\/usr\/lib\/|\/System\/Library\/)/.test(line)) {
          throw new Error(`Bundled ${name} depends on a library outside macOS: ${line.trim()}`);
        }
      }
    }
    await copyDirectory(path.join(source, "templates", "blt"), path.join(destination, "templates"));
    await copyFile(path.join(source, "COPYING"), path.join(destination, "COPYING"));
    await copyFile(archive, path.join(destination, archiveName));

    const git = path.join(destination, "git");
    const repository = path.join(scratch, "verify-git");
    await mkdir(repository);
    const gitOptions = {
      cwd: repository,
      env: {
        PATH: destination,
        GIT_EXEC_PATH: destination,
        GIT_TEMPLATE_DIR: path.join(destination, "templates"),
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: "/dev/null",
      },
    };
    const { stdout: version } = await execFileAsync(git, ["--version"], gitOptions);
    if (version.trim() !== `git version ${macGitVersion}`) {
      throw new Error(`Unexpected bundled Git version: ${version.trim()}`);
    }

    const contents = "BrainDrive bundled Git check\n";
    await execFileAsync(git, ["init", "--quiet"], gitOptions);
    await writeFile(path.join(repository, "verification.txt"), contents);
    await execFileAsync(git, ["add", "--", "verification.txt"], gitOptions);
    await execFileAsync(git, [
      "-c", "user.name=BrainDrive build", "-c", "user.email=build@example.invalid",
      "commit", "--quiet", "-m", "Verify bundled Git",
    ], gitOptions);
    const { stdout } = await execFileAsync(git, ["show", "HEAD:verification.txt"], gitOptions);
    if (stdout !== contents) {
      throw new Error("Bundled Git could not read back the verification commit");
    }
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

async function main() {
  const nodePath = process.env.BRAINDRIVE_DESKTOP_NODE_SOURCE || process.execPath;
  const nodeExeName = process.platform === "win32" ? "node.exe" : "node";

  await assertPathExists(
    path.join(projectRoot, "dist", "gateway", "server.js"),
    "BrainDrive gateway build",
  );
  await assertPathExists(
    path.join(projectRoot, "adapters", "openai-compatible.json"),
    "BrainDrive adapter configuration",
  );
  await assertPathExists(
    path.join(projectRoot, "memory", "starter-pack"),
    "BrainDrive starter memory",
  );
  await assertPathExists(
    path.join(projectRoot, "node_modules"),
    "BrainDrive gateway dependencies",
  );
  await assertPathExists(
    path.join(mcpRoot, "dist", "src", "index.js"),
    "BrainDrive MCP build",
  );
  await assertPathExists(
    path.join(mcpRoot, "node_modules"),
    "BrainDrive MCP dependencies",
  );
  await assertPathExists(
    path.join(projectRoot, "client_web", "dist"),
    "BrainDrive desktop web build",
  );

  await rm(outputRoot, { recursive: true, force: true });
  await mkdir(outputRoot, { recursive: true });

  await copyFile(nodePath, path.join(outputRoot, "node", nodeExeName));
  if (process.platform === "darwin") {
    await stageMacGit();
  }

  await copyDirectory(path.join(projectRoot, "dist"), path.join(outputRoot, "typescript", "dist"));
  await copyDirectory(path.join(projectRoot, "client_web", "dist"), path.join(outputRoot, "web"));
  await copyDirectory(path.join(projectRoot, "adapters"), path.join(outputRoot, "typescript", "adapters"));
  await copyDirectory(
    path.join(projectRoot, "memory", "starter-pack"),
    path.join(outputRoot, "typescript", "memory", "starter-pack"),
  );
  await copyDirectory(
    path.join(projectRoot, "node_modules"),
    path.join(outputRoot, "typescript", "node_modules"),
  );
  await copyFile(path.join(projectRoot, "package.json"), path.join(outputRoot, "typescript", "package.json"));
  await copyFile(
    path.join(projectRoot, "package-lock.json"),
    path.join(outputRoot, "typescript", "package-lock.json"),
  );
  await copyFile(path.join(projectRoot, "config.json"), path.join(outputRoot, "typescript", "config.json"));

  await copyDirectory(path.join(mcpRoot, "dist"), path.join(outputRoot, "mcp_release", "dist"));
  await copyDirectory(
    path.join(mcpRoot, "node_modules"),
    path.join(outputRoot, "mcp_release", "node_modules"),
  );
  await copyFile(path.join(mcpRoot, "package.json"), path.join(outputRoot, "mcp_release", "package.json"));
  await copyFile(path.join(mcpRoot, "package-lock.json"), path.join(outputRoot, "mcp_release", "package-lock.json"));

  await pruneDevDependencies(path.join(outputRoot, "typescript"));
  await pruneDevDependencies(path.join(outputRoot, "mcp_release"));

  console.log(`Staged BrainDrive desktop runtime at ${outputRoot}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
