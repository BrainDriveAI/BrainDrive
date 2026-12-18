import path from "node:path";
import { request as httpRequest } from "node:http";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";

import type { AdapterConfig, Preferences, RuntimeConfig } from "../contracts.js";
import type { MemoryBackupRunResult } from "../memory/backup.js";
import { afterEach, describe, expect, it, vi } from "vitest";

let mockRuntimeConfig: RuntimeConfig;
let mockPreferences: Preferences;
let mockSavePreferencesError: Error | null = null;
let mockSavePreferencesErrorWhen: ((nextPreferences: Preferences) => boolean) | null = null;
const { runMemoryBackupMock, restoreMemoryBackupMock, createMemoryBackupSchedulerMock, commitMemoryChangeMock } = vi.hoisted(() => ({
  runMemoryBackupMock: vi.fn<
    (
      memoryRoot: string,
      preferences: Preferences,
      options?: { onRemoteConflict?: "fail" | "replace_remote" }
    ) => Promise<MemoryBackupRunResult>
  >(
    async (_memoryRoot: string, _preferences: Preferences) => ({
      attempted_at: "2026-04-07T12:00:00.000Z",
      saved_at: "2026-04-07T12:00:01.000Z",
      result: "success" as const,
    })
  ),
  restoreMemoryBackupMock: vi.fn(
    async (
      _memoryRoot: string,
      _preferences: Preferences,
      _options?: { targetCommit?: string }
    ) => ({
      attempted_at: "2026-04-07T12:10:00.000Z",
      restored_at: "2026-04-07T12:10:03.000Z",
      commit: "abc123def456",
      source_branch: "braindrive-memory-backup",
      warnings: [] as string[],
    })
  ),
  createMemoryBackupSchedulerMock: vi.fn((options: { memoryRoot: string }) => ({
    initialize: vi.fn(async () => {}),
    reconfigure: vi.fn(async () => {}),
    close: vi.fn(() => {}),
    triggerManualBackup: vi.fn(async (runOptions: { onRemoteConflict?: "fail" | "replace_remote" } = {}) => {
      const result = await runMemoryBackupMock(options.memoryRoot, mockPreferences, {
        onRemoteConflict: runOptions.onRemoteConflict,
      });
      const failureMessage =
        "message" in result && typeof result.message === "string" ? result.message : undefined;
      const existingBackup = mockPreferences.memory_backup;
      if (existingBackup) {
        mockPreferences = {
          ...mockPreferences,
          memory_backup: {
            ...existingBackup,
            last_attempt_at: result.attempted_at,
            ...(result.saved_at ? { last_save_at: result.saved_at } : {}),
            last_result: result.result === "success" || result.result === "noop" ? "success" : "failed",
            last_error: result.result === "success" || result.result === "noop" ? null : failureMessage ?? "Backup failed",
          },
        };
      }

      return {
        result,
        preferences: mockPreferences,
      };
    }),
  })),
  commitMemoryChangeMock: vi.fn(async () => {}),
}));

let mockAdapterConfig: AdapterConfig = {
  base_url: "https://openrouter.ai/api/v1",
  model: "openai/gpt-4o-mini",
  api_key_env: "OPENROUTER_API_KEY",
  provider_id: "openrouter",
};

vi.mock("../config.js", () => ({
  loadRuntimeConfig: vi.fn(async () => mockRuntimeConfig),
  loadAdapterConfig: vi.fn(async () => mockAdapterConfig),
  loadPreferences: vi.fn(async () => mockPreferences),
  readPreferencesSnapshot: vi.fn(async () => ({ raw: JSON.stringify(mockPreferences), preferences: mockPreferences })),
  ensureMemoryLayout: vi.fn(async () => {}),
  ensureSystemAppConfig: vi.fn(async () => ({
    path: "/tmp/app-config.json",
    backupPath: "/tmp/app-config.bak.json",
    installMode: "local",
    installLocation: "local",
    updated: false,
  })),
  buildBootstrapPrompt: vi.fn(() => "You are a test bootstrap prompt."),
  savePreferences: vi.fn(async (_memoryRoot: string, nextPreferences: Preferences) => {
    if (
      mockSavePreferencesError &&
      (!mockSavePreferencesErrorWhen || mockSavePreferencesErrorWhen(nextPreferences))
    ) {
      throw mockSavePreferencesError;
    }
    mockPreferences = nextPreferences;
  }),
}));

vi.mock("../tools.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../tools.js")>(),
  discoverTools: vi.fn(async () => []),
}));

vi.mock("../git.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../git.js")>(),
  ensureGitReady: vi.fn(async () => {}),
  commitMemoryChange: commitMemoryChangeMock,
  commitMemorySnapshot: vi.fn(async () => {}),
  exportMemoryArchive: vi.fn(async (_memoryRoot: string, destinationPath: string) => {
    await mkdir(path.dirname(destinationPath), { recursive: true });
    await writeFile(destinationPath, "backup", "utf8");
  }),
}));

vi.mock("../secrets/resolver.js", () => ({
  resolveProviderCredentialForStartup: vi.fn(async () => null),
}));

vi.mock("../memory/backup.js", () => ({
  runMemoryBackup: runMemoryBackupMock,
}));

vi.mock("../memory/backup-restore.js", () => ({
  restoreMemoryBackup: restoreMemoryBackupMock,
}));

vi.mock("./memory-backup-scheduler.js", () => ({
  createMemoryBackupScheduler: createMemoryBackupSchedulerMock,
}));

import { buildServer } from "./server.js";
import { discoverTools } from "../tools.js";
import {
  loadPreferences as loadPreferencesConfigMock,
  buildBootstrapPrompt as buildBootstrapPromptConfigMock,
} from "../config.js";
import { resolveProviderCredentialForStartup } from "../secrets/resolver.js";
import { initializeMasterKey, loadMasterKey } from "../secrets/key-provider.js";
import { resolveSecretsPaths } from "../secrets/paths.js";
import { getVaultSecret, upsertVaultSecret } from "../secrets/vault.js";

type TestServerContext = {
  app: Awaited<ReturnType<typeof buildServer>>["app"];
  tempRoot: string;
  restoreEnv: () => void;
};

async function createTestServer(
  options: {
    bootstrapToken?: string;
    allowFirstSignupAnyIp?: boolean;
    authMode?: RuntimeConfig["auth_mode"];
    deploymentMode?: "managed" | "local";
    managedApiBase?: string;
    allowManagedPublicAccountProxyRoutes?: boolean;
    memoryAutoUpdateEnabled?: string;
    seedLegacyMemoryUpdateState?: boolean;
    desktopApiToken?: string;
    internalTransportToken?: string;
    adapterConfig?: AdapterConfig;
  } = {}
): Promise<TestServerContext> {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), "paa-auth-int-"));
  const memoryRoot = path.join(tempRoot, "memory");
  const preferencesRoot = path.join(memoryRoot, "preferences");
  const secretsRoot = path.join(tempRoot, "secrets");

  await mkdir(preferencesRoot, { recursive: true });
  await mkdir(secretsRoot, { recursive: true });
  if (options.seedLegacyMemoryUpdateState) {
    await mkdir(path.join(memoryRoot, "system", "updates"), { recursive: true });
    await writeFile(path.join(memoryRoot, "AGENT.md"), "# Custom Agent\n\nKeep this.\n", "utf8");
    await writeFile(
      path.join(memoryRoot, "system", "updates", "memory-state.json"),
      JSON.stringify(
        {
          schema_version: 1,
          memory_pack_version: "unknown",
          last_checked_app_version: "26.4.19",
          last_completed_migration_id: null,
          pending_migration_id: "starter-pack-26.4.20",
          last_reported_at: null,
          updated_at: "2026-04-19T00:00:00.000Z",
        },
        null,
        2
      ),
      "utf8"
    );
  }

  mockRuntimeConfig = {
    memory_root: memoryRoot,
    provider_adapter: "openai-compatible",
    conversation_store: "markdown",
    auth_mode: options.authMode ?? "local",
    install_mode: "local",
    tool_sources: [],
    bind_address: "127.0.0.1",
    port: 8787,
  };

  mockPreferences = {
    default_model: "openai/gpt-4o-mini",
    approval_mode: "ask-on-write",
    secret_resolution: {
      on_missing: "fail_closed",
    },
  };
  mockSavePreferencesError = null;
  mockSavePreferencesErrorWhen = null;
  mockAdapterConfig = options.adapterConfig ?? {
    base_url: "https://openrouter.ai/api/v1",
    model: "openai/gpt-4o-mini",
    api_key_env: "OPENROUTER_API_KEY",
    provider_id: "openrouter",
  };

  const previousSecretsHome = process.env.PAA_SECRETS_HOME;
  const previousBootstrapToken = process.env.PAA_AUTH_BOOTSTRAP_TOKEN;
  const previousAllowFirstSignupAnyIp = process.env.PAA_AUTH_ALLOW_FIRST_SIGNUP_ANY_IP;
  const previousDeploymentMode = process.env.BD_DEPLOYMENT_MODE;
  const previousManagedApiBase = process.env.BD_MANAGED_API_BASE;
  const previousManagedPublicAccountProxyRoutes = process.env.PAA_MANAGED_PUBLIC_ACCOUNT_PROXY_ROUTES;
  const previousMemoryAutoUpdateEnabled = process.env.PAA_MEMORY_AUTO_UPDATE_ENABLED;
  const previousAppVersion = process.env.BRAINDRIVE_APP_VERSION;
  const previousDesktopApiToken = process.env.BRAINDRIVE_DESKTOP_API_TOKEN;
  const previousInternalTransportToken = process.env.BRAINDRIVE_INTERNAL_TRANSPORT_TOKEN;

  process.env.PAA_SECRETS_HOME = secretsRoot;
  if (typeof options.memoryAutoUpdateEnabled === "string") {
    process.env.PAA_MEMORY_AUTO_UPDATE_ENABLED = options.memoryAutoUpdateEnabled;
  } else {
    delete process.env.PAA_MEMORY_AUTO_UPDATE_ENABLED;
  }
  process.env.BRAINDRIVE_APP_VERSION = "26.4.20";
  if (typeof options.bootstrapToken === "string") {
    process.env.PAA_AUTH_BOOTSTRAP_TOKEN = options.bootstrapToken;
  } else {
    delete process.env.PAA_AUTH_BOOTSTRAP_TOKEN;
  }
  if (typeof options.allowFirstSignupAnyIp === "boolean") {
    process.env.PAA_AUTH_ALLOW_FIRST_SIGNUP_ANY_IP = options.allowFirstSignupAnyIp ? "true" : "false";
  } else {
    delete process.env.PAA_AUTH_ALLOW_FIRST_SIGNUP_ANY_IP;
  }
  if (options.deploymentMode) {
    process.env.BD_DEPLOYMENT_MODE = options.deploymentMode;
  } else {
    delete process.env.BD_DEPLOYMENT_MODE;
  }
  if (typeof options.managedApiBase === "string") {
    process.env.BD_MANAGED_API_BASE = options.managedApiBase;
  } else {
    delete process.env.BD_MANAGED_API_BASE;
  }
  if (typeof options.allowManagedPublicAccountProxyRoutes === "boolean") {
    process.env.PAA_MANAGED_PUBLIC_ACCOUNT_PROXY_ROUTES = options.allowManagedPublicAccountProxyRoutes
      ? "true"
      : "false";
  } else {
    delete process.env.PAA_MANAGED_PUBLIC_ACCOUNT_PROXY_ROUTES;
  }
  if (typeof options.desktopApiToken === "string") {
    process.env.BRAINDRIVE_DESKTOP_API_TOKEN = options.desktopApiToken;
  } else {
    delete process.env.BRAINDRIVE_DESKTOP_API_TOKEN;
  }
  if (typeof options.internalTransportToken === "string") {
    process.env.BRAINDRIVE_INTERNAL_TRANSPORT_TOKEN = options.internalTransportToken;
  } else {
    delete process.env.BRAINDRIVE_INTERNAL_TRANSPORT_TOKEN;
  }

  const { app } = await buildServer(tempRoot);

  return {
    app,
    tempRoot,
    restoreEnv: () => {
      if (typeof previousSecretsHome === "string") {
        process.env.PAA_SECRETS_HOME = previousSecretsHome;
      } else {
        delete process.env.PAA_SECRETS_HOME;
      }

      if (typeof previousBootstrapToken === "string") {
        process.env.PAA_AUTH_BOOTSTRAP_TOKEN = previousBootstrapToken;
      } else {
        delete process.env.PAA_AUTH_BOOTSTRAP_TOKEN;
      }
      if (typeof previousAllowFirstSignupAnyIp === "string") {
        process.env.PAA_AUTH_ALLOW_FIRST_SIGNUP_ANY_IP = previousAllowFirstSignupAnyIp;
      } else {
        delete process.env.PAA_AUTH_ALLOW_FIRST_SIGNUP_ANY_IP;
      }
      if (typeof previousDeploymentMode === "string") {
        process.env.BD_DEPLOYMENT_MODE = previousDeploymentMode;
      } else {
        delete process.env.BD_DEPLOYMENT_MODE;
      }
      if (typeof previousManagedApiBase === "string") {
        process.env.BD_MANAGED_API_BASE = previousManagedApiBase;
      } else {
        delete process.env.BD_MANAGED_API_BASE;
      }
      if (typeof previousManagedPublicAccountProxyRoutes === "string") {
        process.env.PAA_MANAGED_PUBLIC_ACCOUNT_PROXY_ROUTES = previousManagedPublicAccountProxyRoutes;
      } else {
        delete process.env.PAA_MANAGED_PUBLIC_ACCOUNT_PROXY_ROUTES;
      }
      if (typeof previousMemoryAutoUpdateEnabled === "string") {
        process.env.PAA_MEMORY_AUTO_UPDATE_ENABLED = previousMemoryAutoUpdateEnabled;
      } else {
        delete process.env.PAA_MEMORY_AUTO_UPDATE_ENABLED;
      }
      if (typeof previousAppVersion === "string") {
        process.env.BRAINDRIVE_APP_VERSION = previousAppVersion;
      } else {
        delete process.env.BRAINDRIVE_APP_VERSION;
      }
      if (typeof previousDesktopApiToken === "string") {
        process.env.BRAINDRIVE_DESKTOP_API_TOKEN = previousDesktopApiToken;
      } else {
        delete process.env.BRAINDRIVE_DESKTOP_API_TOKEN;
      }
      if (typeof previousInternalTransportToken === "string") {
        process.env.BRAINDRIVE_INTERNAL_TRANSPORT_TOKEN = previousInternalTransportToken;
      } else {
        delete process.env.BRAINDRIVE_INTERNAL_TRANSPORT_TOKEN;
      }
    },
  };
}

async function destroyTestServer(context: TestServerContext | null): Promise<void> {
  if (!context) {
    return;
  }

  await context.app.close();
  context.restoreEnv();
  await rm(context.tempRoot, { recursive: true, force: true });
}

function parseJson<T>(value: string): T {
  return JSON.parse(value) as T;
}

async function restartTestServer(context: TestServerContext): Promise<void> {
  await context.app.close();
  context.app = (await buildServer(context.tempRoot)).app;
}

function localOwnerAdminHeaders(): Record<string, string> {
  return {
    "x-actor-id": "owner",
    "x-actor-type": "owner",
    "x-auth-mode": "local-owner",
    "x-actor-permissions": JSON.stringify({
      memory_access: true,
      tool_access: true,
      system_actions: true,
      delegation: true,
      approval_authority: true,
      administration: true,
    }),
  };
}

function brainDriveModelsAdapterConfig(): AdapterConfig {
  return {
    base_url: "https://my.braindrive.ai/credits/v1",
    model: "braindrive-models-default",
    api_key_env: "AI_GATEWAY_API_KEY",
    provider_id: "braindrive-models",
    default_provider_profile: "braindrive-models",
    provider_profiles: {
      "braindrive-models": {
        base_url: "https://my.braindrive.ai/credits/v1",
        model: "braindrive-models-default",
        api_key_env: "AI_GATEWAY_API_KEY",
        provider_id: "braindrive-models",
      },
      openrouter: {
        base_url: "https://openrouter.ai/api/v1",
        model: "z-ai/glm-5.2",
        api_key_env: "OPENROUTER_API_KEY",
        provider_id: "openrouter",
      },
      ollama: {
        base_url: "http://host.docker.internal:11434/v1",
        model: "",
        api_key_env: "OLLAMA_API_KEY",
        provider_id: "ollama",
      },
    },
  };
}

function providerActivationAdapterConfig(): AdapterConfig {
  const config = brainDriveModelsAdapterConfig();
  return {
    ...config,
    provider_profiles: {
      ...config.provider_profiles,
      openrouter: {
        ...config.provider_profiles!.openrouter!,
        api_key_env: "OPENROUTER_ACTIVATION_TEST_KEY",
      },
    },
  };
}

function createDeferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
} {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

async function readAuditEvents(
  context: TestServerContext,
  eventName: string
): Promise<Array<{ event: string; details: Record<string, unknown> }>> {
  const auditDir = path.join(context.tempRoot, "memory", "diagnostics", "audit");
  const fileNames = await readdir(auditDir);
  const events: Array<{ event: string; details: Record<string, unknown> }> = [];
  for (const fileName of fileNames.sort()) {
    const contents = await readFile(path.join(auditDir, fileName), "utf8");
    for (const line of contents.split("\n")) {
      if (!line.trim()) {
        continue;
      }
      const event = parseJson<{ event: string; details: Record<string, unknown> }>(line);
      if (event.event === eventName) {
        events.push(event);
      }
    }
  }
  return events;
}

function streamingProviderResponse(content = "Done."): Response {
  return new Response(
    new ReadableStream({
      start(controller) {
        const encoder = new TextEncoder();
        controller.enqueue(
          encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`)
        );
        controller.enqueue(encoder.encode('data: {"choices":[{"finish_reason":"stop","delta":{}}]}\n\n'));
        controller.enqueue(encoder.encode("data: [DONE]\n\n"));
        controller.close();
      },
    }),
    { status: 200, headers: { "content-type": "text/event-stream" } }
  );
}

async function readVaultSecret(secretRef: string): Promise<string | undefined> {
  const paths = resolveSecretsPaths();
  const masterKey = await loadMasterKey(paths);
  return getVaultSecret(secretRef, masterKey, paths);
}

async function writeVaultSecret(secretRef: string, value: string): Promise<void> {
  const paths = resolveSecretsPaths();
  await initializeMasterKey({ paths });
  const masterKey = await loadMasterKey(paths);
  await upsertVaultSecret(secretRef, value, masterKey, paths);
}

describe("gateway auth route integration", { concurrent: false }, () => {
  let context: TestServerContext | null = null;

  afterEach(async () => {
    await destroyTestServer(context);
    context = null;
    runMemoryBackupMock.mockClear();
    restoreMemoryBackupMock.mockClear();
    createMemoryBackupSchedulerMock.mockClear();
    commitMemoryChangeMock.mockClear();
    mockSavePreferencesError = null;
    mockSavePreferencesErrorWhen = null;
    vi.mocked(resolveProviderCredentialForStartup).mockReset();
    vi.mocked(resolveProviderCredentialForStartup).mockResolvedValue(undefined);
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("rejects unauthenticated logout requests", async () => {
    context = await createTestServer();

    const response = await context.app.inject({
      method: "POST",
      url: "/auth/logout",
      payload: {},
    });

    expect(response.statusCode).toBe(401);
    expect(parseJson<{ error: string }>(response.body).error).toBe("Unauthorized");
  });

  it("allows authenticated logout after successful signup", async () => {
    context = await createTestServer();

    const signupResponse = await context.app.inject({
      method: "POST",
      url: "/auth/signup",
      payload: {
        identifier: "owner",
        password: "password123",
      },
    });
    expect(signupResponse.statusCode).toBe(201);

    const tokenPayload = parseJson<{ access_token: string }>(signupResponse.body);
    expect(tokenPayload.access_token.length).toBeGreaterThan(0);

    const logoutResponse = await context.app.inject({
      method: "POST",
      url: "/auth/logout",
      headers: {
        authorization: `Bearer ${tokenPayload.access_token}`,
      },
      payload: {},
    });

    expect(logoutResponse.statusCode).toBe(200);
    expect(parseJson<{ ok: boolean }>(logoutResponse.body)).toEqual({ ok: true });

    const setCookieHeader = logoutResponse.headers["set-cookie"];
    expect(typeof setCookieHeader === "string" ? setCookieHeader : "").toContain("Max-Age=0");
  });

  it("resets only the local password, preserves memory, and invalidates prior sessions", async () => {
    context = await createTestServer();

    const signupResponse = await context.app.inject({
      method: "POST",
      url: "/auth/signup",
      payload: {
        identifier: "owner",
        password: "password123",
      },
    });
    expect(signupResponse.statusCode).toBe(201);
    const oldAccessToken = parseJson<{ access_token: string }>(signupResponse.body).access_token;

    const memoryMarker = path.join(context.tempRoot, "memory", "owner-memory-marker.txt");
    await writeFile(memoryMarker, "must survive local recovery\n", "utf8");

    const resetResponse = await context.app.inject({
      method: "POST",
      url: "/auth/recover",
      payload: { password: "new-password123" },
    });
    expect(resetResponse.statusCode).toBe(200);
    expect(parseJson<{ ok: boolean }>(resetResponse.body)).toEqual({ ok: true });
    expect(String(resetResponse.headers["set-cookie"] ?? "")).toContain("Max-Age=0");
    await expect(readFile(memoryMarker, "utf8")).resolves.toBe("must survive local recovery\n");

    const oldSessionResponse = await context.app.inject({
      method: "GET",
      url: "/settings",
      headers: { authorization: `Bearer ${oldAccessToken}` },
    });
    expect(oldSessionResponse.statusCode).toBe(401);

    const newLoginResponse = await context.app.inject({
      method: "POST",
      url: "/auth/login",
      payload: { identifier: "owner", password: "new-password123" },
    });
    expect(newLoginResponse.statusCode).toBe(200);

    const oldPasswordResponse = await context.app.inject({
      method: "POST",
      url: "/auth/login",
      payload: { identifier: "owner", password: "password123" },
    });
    expect(oldPasswordResponse.statusCode).toBe(401);
  });

  it("rejects password recovery from a non-loopback device", async () => {
    context = await createTestServer();

    const signupResponse = await context.app.inject({
      method: "POST",
      url: "/auth/signup",
      payload: {
        identifier: "owner",
        password: "password123",
      },
    });
    expect(signupResponse.statusCode).toBe(201);

    const response = await context.app.inject({
      method: "POST",
      url: "/auth/recover",
      remoteAddress: "10.0.0.5",
      payload: { password: "new-password123" },
    });

    expect(response.statusCode).toBe(403);
    expect(parseJson<{ error: string }>(response.body).error).toBe("recovery_local_only");
  });

  it("rejects retired project document uploads without memory writes", async () => {
    context = await createTestServer();

    const signupResponse = await context.app.inject({
      method: "POST",
      url: "/auth/signup",
      payload: {
        identifier: "owner",
        password: "password123",
      },
    });
    expect(signupResponse.statusCode).toBe(201);
    const tokenPayload = parseJson<{ access_token: string }>(signupResponse.body);
    const memoryRoot = path.join(context.tempRoot, "memory");
    await mkdir(path.join(memoryRoot, "documents", "finance"), { recursive: true });
    await writeFile(
      path.join(memoryRoot, "documents", "projects.json"),
      JSON.stringify([{ id: "finance", name: "Finance", icon: "dollar-sign" }]),
      "utf8"
    );

    commitMemoryChangeMock.mockClear();
    const response = await context.app.inject({
      method: "POST",
      url: "/projects/finance/uploads",
      headers: {
        authorization: `Bearer ${tokenPayload.access_token}`,
      },
      payload: {
        file_name: "statement.csv",
        mime_type: "text/csv",
        content_base64: Buffer.from("Date,Amount\n2026-05-01,-12.34\n", "utf8").toString("base64"),
        size: 30,
      },
    });

    expect(response.statusCode).toBe(410);
    expect(parseJson<{ code: string; error: string }>(response.body)).toEqual({
      code: "document_processing_retired",
      error: "Document processing has been retired in this build while BrainDrive redesigns file handling. No file was saved or processed.",
    });
    await expect(readFile(path.join(memoryRoot, "documents", "finance", "statement.md"), "utf8"))
      .rejects.toMatchObject({ code: "ENOENT" });
    await expect(readFile(path.join(memoryRoot, "documents", "finance", "index.md"), "utf8"))
      .rejects.toMatchObject({ code: "ENOENT" });
    await expect(readFile(path.join(memoryRoot, "documents", "finance", "budget", "statements", "README.md"), "utf8"))
      .rejects.toMatchObject({ code: "ENOENT" });
    expect(commitMemoryChangeMock).not.toHaveBeenCalled();
  });

  it("allows desktop-token requests in local mode after account initialization", async () => {
    context = await createTestServer({ desktopApiToken: "desktop-test-token" });

    const signupResponse = await context.app.inject({
      method: "POST",
      url: "/auth/signup",
      headers: {
        "x-braindrive-desktop-token": "desktop-test-token",
      },
      payload: {
        identifier: "owner",
        password: "password123",
      },
    });
    expect(signupResponse.statusCode).toBe(201);

    const response = await context.app.inject({
      method: "GET",
      url: "/settings",
      headers: {
        "x-braindrive-desktop-token": "desktop-test-token",
      },
    });

    expect(response.statusCode).toBe(200);
  });

  it("reopens a standalone Expert work file on its original page after gateway restart", async () => {
    const headers = { "x-braindrive-desktop-token": "desktop-test-token" };
    context = await createTestServer({ desktopApiToken: headers["x-braindrive-desktop-token"] });
    const { ensureGitReady } = await vi.importActual<typeof import("../git.js")>("../git.js");
    await ensureGitReady(path.join(context.tempRoot, "memory"));
    const signup = await context.app.inject({
      method: "POST", url: "/auth/signup", headers, payload: { identifier: "owner", password: "password123" },
    });
    expect(signup.statusCode).toBe(201);
    const blank = await context.app.inject({ method: "POST", url: "/experts/pages", headers });
    expect(blank.statusCode).toBe(201);
    const pageId = blank.json().id as string;
    const base = `/experts/pages/${pageId}`;
    const draft = {
      name: "Balcony", description: "Care for herbs", instructions: "Create simple care checklists.",
      work: { goal: "Keep both pots healthy.", first_step: "Measure direct light.", journal: "Started with two herbs." },
    };
    const review = await context.app.inject({ method: "POST", url: `${base}/create-review`, headers, payload: draft });
    expect(review.statusCode).toBe(200);
    const expert = await context.app.inject({
      method: "POST", url: `${base}/create`, headers,
      payload: { ...draft, review_token: review.json().review_token },
    });
    expect(expert.statusCode).toBe(201);
    const filePath = `documents/${pageId}/added/week-one.md`;
    const content = "# Week One\n\n- Check both pots.\n";
    const readPageFile = (name: string) =>
      `/projects/${pageId}/file-content?path=${encodeURIComponent(`documents/${pageId}/${name}`)}`;
    const coreFiles = ["goals.md", "plan.md", "journal.md"];
    const before = await Promise.all(coreFiles.map((name) => context!.app.inject({
      method: "GET", url: readPageFile(name), headers,
    })));
    expect(before.map((response) => response.statusCode)).toEqual([200, 200, 200]);
    const saved = await context.app.inject({
      method: "POST", url: `${base}/work-file`, headers, payload: { name: "week-one.md", content },
    });
    expect(saved.statusCode).toBe(201);
    expect(saved.json()).toEqual({ ok: true, file: { path: filePath, name: "added/week-one.md" } });

    await restartTestServer(context);
    const listed = await context.app.inject({ method: "GET", url: `/projects/${pageId}/files`, headers });
    expect(listed.statusCode).toBe(200);
    expect(listed.json().files).toEqual(expect.arrayContaining([expect.objectContaining({ path: filePath, name: "added/week-one.md" })]));
    const opened = await context.app.inject({
      method: "GET", url: readPageFile("added/week-one.md"), headers,
    });
    expect(opened.statusCode).toBe(200);
    expect(opened.json()).toMatchObject({ content });
    const conflict = await context.app.inject({
      method: "POST", url: `${base}/work-file`, headers, payload: { name: "week-one.md", content: "Do not replace the original" },
    });
    expect(conflict.statusCode).toBe(409);
    const reopened = await context.app.inject({
      method: "GET", url: readPageFile("added/week-one.md"), headers,
    });
    expect(reopened.json()).toMatchObject({ content });
    const after = await Promise.all(coreFiles.map((name) => context!.app.inject({
      method: "GET", url: readPageFile(name), headers,
    })));
    expect(after.map((response) => response.json())).toEqual(before.map((response) => response.json()));
  });

  it("reports the launcher version ahead of an older applied release in Memory", async () => {
    context = await createTestServer({ desktopApiToken: "desktop-test-token" });
    const updateRoot = path.join(context.tempRoot, "memory", "system", "updates");
    await mkdir(updateRoot, { recursive: true });
    await writeFile(path.join(updateRoot, "state.json"), JSON.stringify({ last_applied_version: "26.4.19" }));

    await restartTestServer(context);
    const desktop = await context.app.inject({ method: "GET", url: "/config" });
    expect(desktop.statusCode).toBe(200);
    expect(desktop.json()).toMatchObject({ app_version: "26.4.20" });

    delete process.env.BRAINDRIVE_APP_VERSION;
    await restartTestServer(context);
    const withoutLauncherVersion = await context.app.inject({ method: "GET", url: "/config" });
    expect(withoutLauncherVersion.statusCode).toBe(200);
    expect(withoutLauncherVersion.json()).toMatchObject({ app_version: "26.4.19" });
  });

  it("does not treat internal transport token as local owner auth", async () => {
    context = await createTestServer({ internalTransportToken: "bridge-transport-token" });

    const signupResponse = await context.app.inject({
      method: "POST",
      url: "/auth/signup",
      headers: {
        "x-braindrive-internal-transport-token": "bridge-transport-token",
      },
      payload: {
        identifier: "owner",
        password: "password123",
      },
    });
    expect(signupResponse.statusCode).toBe(201);

    const response = await context.app.inject({
      method: "GET",
      url: "/settings",
      headers: {
        "x-braindrive-internal-transport-token": "bridge-transport-token",
      },
    });

    expect(response.statusCode).toBe(401);
  });

  it("keeps tailnet identity transport-only and issues secure refresh cookies for trusted HTTPS", async () => {
    context = await createTestServer({ internalTransportToken: "bridge-transport-token" });
    const transportHeaders = {
      "x-braindrive-internal-transport-token": "bridge-transport-token",
    };
    const tailnetHeaders = {
      ...transportHeaders,
      "x-braindrive-browser-access": "1",
      "x-braindrive-browser-client-id": `tailnet:${"a".repeat(64)}`,
      "x-forwarded-proto": "https",
    };

    const signupResponse = await context.app.inject({
      method: "POST",
      url: "/auth/signup",
      headers: transportHeaders,
      payload: {
        identifier: "owner",
        password: "password123",
      },
    });
    expect(signupResponse.statusCode).toBe(201);

    const protectedResponse = await context.app.inject({
      method: "GET",
      url: "/settings",
      headers: tailnetHeaders,
    });
    expect(protectedResponse.statusCode).toBe(401);

    const loginResponse = await context.app.inject({
      method: "POST",
      url: "/auth/login",
      headers: tailnetHeaders,
      payload: {
        identifier: "owner",
        password: "password123",
      },
    });
    expect(loginResponse.statusCode).toBe(200);
    const loginCookie = String(loginResponse.headers["set-cookie"] ?? "");
    expect(loginCookie).toContain("Secure");
    expect(loginCookie).toContain("HttpOnly");
    expect(loginCookie).toContain("SameSite=Strict");

    const refreshResponse = await context.app.inject({
      method: "POST",
      url: "/auth/refresh",
      headers: {
        ...tailnetHeaders,
        cookie: loginCookie.split(";", 1)[0],
      },
      payload: {},
    });
    expect(refreshResponse.statusCode).toBe(200);
    expect(String(refreshResponse.headers["set-cookie"] ?? "")).toContain("Secure");

    const lanLoginResponse = await context.app.inject({
      method: "POST",
      url: "/auth/login",
      headers: {
        ...transportHeaders,
        "x-braindrive-browser-access": "1",
        "x-braindrive-browser-client-ip": "192.168.1.50",
        "x-forwarded-proto": "http",
      },
      payload: {
        identifier: "owner",
        password: "password123",
      },
    });
    expect(lanLoginResponse.statusCode).toBe(200);
    const lanCookie = String(lanLoginResponse.headers["set-cookie"] ?? "");
    expect(lanCookie).toContain("HttpOnly");
    expect(lanCookie).toContain("SameSite=Strict");
    expect(lanCookie).not.toContain("Secure");
  });

  it("trusts a strict browser client ID only with the internal token and browser marker", async () => {
    context = await createTestServer({ internalTransportToken: "bridge-transport-token" });
    const internalHeaders = {
      "x-braindrive-internal-transport-token": "bridge-transport-token",
    };
    const aliceClientId = `tailnet:${"a".repeat(64)}`;
    const bobClientId = `tailnet:${"b".repeat(64)}`;

    const signupResponse = await context.app.inject({
      method: "POST",
      url: "/auth/signup",
      headers: internalHeaders,
      payload: {
        identifier: "owner",
        password: "password123",
      },
    });
    expect(signupResponse.statusCode).toBe(201);

    const attemptLogin = (headers: Record<string, string | string[]>) =>
      context!.app.inject({
        method: "POST",
        url: "/auth/login",
        headers,
        payload: {
          identifier: "owner",
          password: "incorrect-password",
        },
      });

    for (let attempt = 0; attempt < 5; attempt += 1) {
      expect((await attemptLogin({ ...internalHeaders, "x-braindrive-browser-client-id": aliceClientId })).statusCode)
        .toBe(401);
      expect((await attemptLogin({ ...internalHeaders, "x-braindrive-browser-client-id": bobClientId })).statusCode)
        .toBe(401);
    }
    expect(
      (await attemptLogin({ ...internalHeaders, "x-braindrive-browser-client-id": aliceClientId })).statusCode
    ).toBe(429);

    const trustedHeaders = {
      ...internalHeaders,
      "x-braindrive-browser-access": "1",
    };
    for (let attempt = 0; attempt < 10; attempt += 1) {
      expect((await attemptLogin({ ...trustedHeaders, "x-braindrive-browser-client-id": aliceClientId })).statusCode)
        .toBe(401);
      expect((await attemptLogin({ ...trustedHeaders, "x-braindrive-browser-client-id": bobClientId })).statusCode)
        .toBe(401);
    }
    expect(
      (await attemptLogin({ ...trustedHeaders, "x-braindrive-browser-client-id": aliceClientId })).statusCode
    ).toBe(429);

    expect(
      (
        await attemptLogin({
          ...trustedHeaders,
          "x-braindrive-browser-client-id": `tailnet:${"A".repeat(64)}`,
        })
      ).statusCode
    ).toBe(429);
    expect(
      (
        await attemptLogin({
          ...trustedHeaders,
          "x-braindrive-browser-client-id": [bobClientId],
        })
      ).statusCode
    ).toBe(429);
  });

  it("does not trust a directly spoofed browser client ID without an internal token", async () => {
    context = await createTestServer();

    const signupResponse = await context.app.inject({
      method: "POST",
      url: "/auth/signup",
      payload: {
        identifier: "owner",
        password: "password123",
      },
    });
    expect(signupResponse.statusCode).toBe(201);

    for (let attempt = 0; attempt < 10; attempt += 1) {
      const response = await context.app.inject({
        method: "POST",
        url: "/auth/login",
        headers: {
          "x-braindrive-browser-access": "1",
          "x-braindrive-browser-client-id": `tailnet:${(attempt % 2 === 0 ? "a" : "b").repeat(64)}`,
        },
        payload: {
          identifier: "owner",
          password: "incorrect-password",
        },
      });
      expect(response.statusCode).toBe(401);
    }

    const rateLimitedResponse = await context.app.inject({
      method: "POST",
      url: "/auth/login",
      headers: {
        "x-braindrive-browser-access": "1",
        "x-braindrive-browser-client-id": `tailnet:${"c".repeat(64)}`,
      },
      payload: {
        identifier: "owner",
        password: "incorrect-password",
      },
    });
    expect(rateLimitedResponse.statusCode).toBe(429);
  });

  it("blocks first signup through browser access transport without a pairing or bootstrap token", async () => {
    context = await createTestServer({ internalTransportToken: "bridge-transport-token" });

    const response = await context.app.inject({
      method: "POST",
      url: "/auth/signup",
      headers: {
        "x-braindrive-internal-transport-token": "bridge-transport-token",
        "x-braindrive-browser-access": "1",
        "x-braindrive-browser-client-ip": "192.168.1.50",
        "x-braindrive-browser-client-id": `tailnet:${"a".repeat(64)}`,
        "x-forwarded-proto": "https",
      },
      payload: {
        identifier: "owner",
        password: "password123",
      },
    });

    expect(response.statusCode).toBe(403);
    expect(parseJson<{ error: string }>(response.body).error).toBe("signup_local_only");
  });

  it("requires bootstrap token for first signup when configured", async () => {
    context = await createTestServer({ bootstrapToken: "test-bootstrap-token" });

    const response = await context.app.inject({
      method: "POST",
      url: "/auth/signup",
      payload: {
        identifier: "owner",
        password: "password123",
      },
    });

    expect(response.statusCode).toBe(403);
    expect(parseJson<{ error: string }>(response.body).error).toBe("signup_bootstrap_token_required");
  });

  it("accepts first signup when matching bootstrap token header is provided", async () => {
    context = await createTestServer({ bootstrapToken: "test-bootstrap-token" });

    const response = await context.app.inject({
      method: "POST",
      url: "/auth/signup",
      headers: {
        "x-paa-bootstrap-token": "test-bootstrap-token",
      },
      payload: {
        identifier: "owner",
        password: "password123",
      },
    });

    expect(response.statusCode).toBe(201);
    const body = parseJson<{ access_token: string; token_type: string }>(response.body);
    expect(body.token_type).toBe("Bearer");
    expect(body.access_token.length).toBeGreaterThan(0);
  });

  it("requires a configured bootstrap token even when allow-first-signup-any-ip is true", async () => {
    context = await createTestServer({
      bootstrapToken: "test-bootstrap-token",
      allowFirstSignupAnyIp: true,
    });

    const response = await context.app.inject({
      method: "POST",
      url: "/auth/signup",
      payload: {
        identifier: "owner",
        password: "password123",
      },
    });

    expect(response.statusCode).toBe(403);
    expect(parseJson<{ error: string }>(response.body).error).toBe("signup_bootstrap_token_required");

    const acceptedResponse = await context.app.inject({
      method: "POST",
      url: "/auth/signup",
      headers: {
        "x-paa-bootstrap-token": "test-bootstrap-token",
      },
      payload: {
        identifier: "owner",
        password: "password123",
      },
    });

    expect(acceptedResponse.statusCode).toBe(201);
  });

  it("rate-limits signup attempts", async () => {
    context = await createTestServer();
    const statusCodes: number[] = [];

    for (let attempt = 0; attempt < 6; attempt += 1) {
      const response = await context.app.inject({
        method: "POST",
        url: "/auth/signup",
        payload: {
          identifier: "owner",
          password: "short",
        },
      });
      statusCodes.push(response.statusCode);
    }

    expect(statusCodes.slice(0, 5)).toEqual([400, 400, 400, 400, 400]);
    expect(statusCodes[5]).toBe(429);
  });

  it("rejects unauthenticated support bundle requests", async () => {
    context = await createTestServer();

    const response = await context.app.inject({
      method: "POST",
      url: "/support/bundles",
      payload: {},
    });

    expect(response.statusCode).toBe(401);
    expect(parseJson<{ error: string }>(response.body).error).toBe("Unauthorized");
  });

  it("allows unauthenticated managed account proxy routes by default", async () => {
    context = await createTestServer({
      authMode: "local-owner",
      deploymentMode: "managed",
      managedApiBase: "https://managed.example",
    });
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ checkout_url: "https://checkout.stripe.com/c/pay_123" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    );
    vi.stubGlobal("fetch", fetchMock);

    const response = await context.app.inject({
      method: "POST",
      url: "/account/topup",
      payload: { amount_cents: 1000 },
    });

    expect(response.statusCode).toBe(200);
    expect(parseJson<{ checkout_url: string }>(response.body).checkout_url).toBe(
      "https://checkout.stripe.com/c/pay_123"
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("requires authentication for managed account proxy routes when explicitly disabled", async () => {
    context = await createTestServer({
      authMode: "local-owner",
      deploymentMode: "managed",
      managedApiBase: "https://managed.example",
      allowManagedPublicAccountProxyRoutes: false,
    });
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ checkout_url: "https://checkout.stripe.com/c/pay_123" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    );
    vi.stubGlobal("fetch", fetchMock);

    const response = await context.app.inject({
      method: "POST",
      url: "/account/topup",
      payload: { amount_cents: 1000 },
    });

    expect(response.statusCode).toBe(401);
    expect(parseJson<{ error: string }>(response.body).error).toBe("Unauthorized");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("creates, lists, and downloads support bundles for authenticated local JWT sessions", async () => {
    context = await createTestServer();

    const signupResponse = await context.app.inject({
      method: "POST",
      url: "/auth/signup",
      payload: {
        identifier: "owner",
        password: "password123",
      },
    });
    expect(signupResponse.statusCode).toBe(201);
    const tokenPayload = parseJson<{ access_token: string }>(signupResponse.body);

    const createResponse = await context.app.inject({
      method: "POST",
      url: "/support/bundles",
      headers: {
        authorization: `Bearer ${tokenPayload.access_token}`,
      },
      payload: {
        window_hours: 24,
      },
    });

    expect(createResponse.statusCode).toBe(201);
    const created = parseJson<{
      scope: string;
      file_name: string;
      included_audit_files: number;
      download_path: string;
    }>(createResponse.body);
    expect(created.scope).toBe("memory-only");
    expect(created.file_name).toMatch(/^support-bundle-\d{13}\.tar\.gz$/);
    expect(created.download_path).toBe(`/support/bundles/${encodeURIComponent(created.file_name)}`);

    const listResponse = await context.app.inject({
      method: "GET",
      url: "/support/bundles",
      headers: {
        authorization: `Bearer ${tokenPayload.access_token}`,
      },
    });
    expect(listResponse.statusCode).toBe(200);
    const listed = parseJson<{
      scope: string;
      bundles: Array<{ file_name: string; size_bytes: number; updated_at: string }>;
    }>(listResponse.body);
    expect(listed.scope).toBe("memory-only");
    expect(listed.bundles.some((entry) => entry.file_name === created.file_name)).toBe(true);

    const downloadResponse = await context.app.inject({
      method: "GET",
      url: `/support/bundles/${created.file_name}`,
      headers: {
        authorization: `Bearer ${tokenPayload.access_token}`,
      },
    });
    expect(downloadResponse.statusCode).toBe(200);
    expect(downloadResponse.headers["content-type"]).toContain("application/gzip");
    expect(downloadResponse.body.length).toBeGreaterThan(0);
  });

  it("denies support bundle endpoints in local-owner mode", async () => {
    context = await createTestServer({ authMode: "local-owner" });

    const response = await context.app.inject({
      method: "GET",
      url: "/support/bundles",
      headers: localOwnerAdminHeaders(),
    });

    expect(response.statusCode).toBe(403);
    expect(parseJson<{ error: string }>(response.body).error).toBe("support_bundle_requires_local_jwt_auth");
  });

  it("does not run legacy memory updates during startup", async () => {
    context = await createTestServer({
      authMode: "local-owner",
      memoryAutoUpdateEnabled: "true",
      seedLegacyMemoryUpdateState: true,
    });
    const memoryRoot = path.join(context.tempRoot, "memory");

    await expect(readFile(path.join(memoryRoot, "AGENT.md"), "utf8")).resolves.toBe("# Custom Agent\n\nKeep this.\n");
    await expect(readFile(path.join(memoryRoot, "me", "todo.md"), "utf8")).rejects.toMatchObject({ code: "ENOENT" });
    await expect(readFile(path.join(memoryRoot, "system", "updates", "memory-state.json"), "utf8")).resolves.toContain(
      "starter-pack-26.4.20"
    );
  });

  it("does not expose legacy memory update endpoints", async () => {
    context = await createTestServer({ authMode: "local-owner" });

    for (const request of [
      { method: "GET", url: "/updates/memory/status" },
      { method: "POST", url: "/updates/memory/plan" },
      { method: "POST", url: "/updates/memory/apply" },
      { method: "GET", url: "/updates/memory/reports/starter-pack-26.4.20" },
    ] as const) {
      const response = await context.app.inject({
        ...request,
        headers: localOwnerAdminHeaders(),
        payload: request.method === "POST" ? {} : undefined,
      });
      expect(response.statusCode).toBe(404);
    }
  });

  it("rejects unauthenticated memory backup settings updates", async () => {
    context = await createTestServer();

    const response = await context.app.inject({
      method: "PUT",
      url: "/settings/memory-backup",
      payload: {
        repository_url: "https://github.com/BrainDriveAI/braindrive-memory.git",
        frequency: "manual",
        git_token: "ghp_test",
      },
    });

    expect(response.statusCode).toBe(401);
    expect(parseJson<{ error: string }>(response.body).error).toBe("Unauthorized");
  });

  it("serves managed agent instructions and preserves a retired owner overlay", async () => {
    context = await createTestServer({ authMode: "local-owner" });
    const memoryRoot = path.join(context.tempRoot, "memory");
    await writeFile(path.join(memoryRoot, "AGENT.md"), "# BrainDrive Agent\n\nManaged default.\n", "utf8");
    const overlay = path.join(memoryRoot, "AGENT-user.md");
    await writeFile(overlay, "Use concise answers.\n", "utf8");

    const readResponse = await context.app.inject({
      method: "GET",
      url: "/agent",
      headers: localOwnerAdminHeaders(),
    });

    expect(readResponse.statusCode).toBe(200);
    expect(parseJson<{ managed_content: string }>(readResponse.body)).toEqual({
      managed_content: "# BrainDrive Agent\n\nManaged default.\n",
    });

    const index = "# Your pages\n\n- Finance: Organize your finances. Goals: not yet. Plan: not yet. Journal: not yet.\n";
    await mkdir(path.join(memoryRoot, "me"), { recursive: true });
    await writeFile(path.join(memoryRoot, "me", "pages.md"), index, "utf8");
    const readWithIndex = await context.app.inject({
      method: "GET",
      url: "/agent",
      headers: localOwnerAdminHeaders(),
    });
    expect(readWithIndex.statusCode).toBe(200);
    expect(parseJson<{ pages_index: string }>(readWithIndex.body).pages_index).toBe(index);

    const updateResponse = await context.app.inject({
      method: "PUT",
      url: "/agent",
      headers: localOwnerAdminHeaders(),
      payload: {
        overlay_content: "Replace the existing instructions.\n",
      },
    });

    expect(updateResponse.statusCode).toBe(404);
    await expect(readFile(overlay, "utf8")).resolves.toBe("Use concise answers.\n");
  });

  it("uses the request-time bootstrap prompt for message model requests", async () => {
    vi.stubEnv("BRAINDRIVE_CONTEXT_WINDOW_TOKENS", "32768");
    vi.mocked(buildBootstrapPromptConfigMock).mockReturnValueOnce("Today's date is 2026-06-30.\n");
    context = await createTestServer({
      authMode: "local-owner",
      adapterConfig: {
        base_url: "https://provider.example/v1",
        model: "test-model",
        api_key_env: "TEST_API_KEY",
        provider_id: "test-provider",
      },
    });

    vi.mocked(buildBootstrapPromptConfigMock).mockReset();
    vi.mocked(buildBootstrapPromptConfigMock).mockReturnValue("Today's date is 2026-07-03.\n");

    type ProviderRequestBody = { messages?: Array<{ role: string; content?: string }> };
    let providerRequestBody: ProviderRequestBody | null = null;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        providerRequestBody = JSON.parse(String(init?.body)) as ProviderRequestBody;
        return new Response(
          new ReadableStream({
            start(controller) {
              const encoder = new TextEncoder();
              controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"Done."}}]}\n\n'));
              controller.enqueue(encoder.encode('data: {"choices":[{"finish_reason":"stop","delta":{}}]}\n\n'));
              controller.enqueue(encoder.encode("data: [DONE]\n\n"));
              controller.close();
            },
          }),
          { status: 200, headers: { "content-type": "text/event-stream" } }
        );
      })
    );

    const response = await context.app.inject({
      method: "POST",
      url: "/message",
      headers: localOwnerAdminHeaders(),
      payload: {
        content: "What is today's date?",
      },
    });

    expect(response.statusCode).toBe(200);
    expect(buildBootstrapPromptConfigMock).toHaveBeenCalledWith(expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/u));
    expect(providerRequestBody).not.toBeNull();
    const capturedProviderRequestBody = providerRequestBody as unknown as ProviderRequestBody;
    expect(capturedProviderRequestBody.messages?.[0]).toMatchObject({
      role: "system",
      content: expect.stringContaining("Today's date is 2026-07-03."),
    });
    expect(capturedProviderRequestBody.messages?.[0]?.content).not.toContain("2026-06-30");
  });

  it("keeps full messages in history, selects whole turns for the current model, and stops before dispatch when required", async () => {
    vi.stubEnv("BRAINDRIVE_CONTEXT_WINDOW_TOKENS", undefined);
    vi.stubEnv("BRAINDRIVE_CONTEXT_RESPONSE_HEADROOM_TOKENS", "512");
    context = await createTestServer({
      authMode: "local-owner",
      adapterConfig: { base_url: "https://provider.example/v1", model: "large", api_key_env: "TEST_API_KEY" },
    });
    mockPreferences = { ...mockPreferences, active_provider_profile: "fixture" };
    const dispatched: Array<{ model: string; messages: Array<{ role: string; content: string }> }> = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string | URL, init?: RequestInit) => {
      if (String(url).endsWith("/models")) {
        return Response.json({ data: [
          { id: "large", context_length: 32768 }, { id: "small", context_length: 4096 },
        ] });
      }
      dispatched.push(JSON.parse(String(init?.body)));
      return streamingProviderResponse("Saved reply.");
    }));
    const send = (content: string, conversation?: string) => context!.app.inject({
      method: "POST",
      url: "/message",
      headers: { ...localOwnerAdminHeaders(), ...(conversation ? { "x-conversation-id": conversation } : {}) },
      payload: { content },
    });

    const ownerText = "first ".repeat(3_200) + "END OF OWNER MESSAGE";
    const first = await send(ownerText);
    expect(first.body).toContain("event: done");
    expect(first.body).not.toContain("event: context_notice");
    expect(dispatched[0]?.messages.at(-1)?.content).toBe(ownerText);
    const conversation = first.headers["x-conversation-id"] as string;

    mockPreferences = { ...mockPreferences, provider_default_models: { fixture: "small" } };
    const continued = await send("Continue.", conversation);
    const noticePosition = continued.body.indexOf("event: context_notice");
    expect(noticePosition).toBeGreaterThanOrEqual(0);
    expect(noticePosition).toBeLessThan(continued.body.indexOf("event: text-delta"));
    expect(continued.body).toContain('"omitted_turn_count":1');
    expect(dispatched[1]?.model).toBe("small");
    expect(dispatched[1]?.messages.at(1)).toMatchObject({
      role: "user", content: expect.stringContaining("END OF OWNER MESSAGE"),
    });
    expect(dispatched[1]?.messages.slice(2)).toEqual([{ role: "user", content: "Continue." }]);
    expect(continued.body).toContain('"action":"summarized"');
    expect(continued.headers["x-context-window-warning"]).toBeUndefined();
    const saved = await readFile(path.join(context.tempRoot, "memory", "conversations", conversation + ".md"), "utf8");
    expect(saved).toContain(ownerText);

    const overflow = await send(ownerText);
    expect(overflow.body).toContain('"code":"context_overflow"');
    expect(overflow.body).not.toContain("event: done");

    mockPreferences = { ...mockPreferences, provider_default_models: { fixture: "unknown" } };
    const unknown = await send("Hello.");
    expect(unknown.body).toContain('"code":"context_limit_unknown"');
    expect(dispatched).toHaveLength(2);
  });

  it("loads a cold Ollama model, budgets its first chat, and reports distinct context and connection failures", async () => {
    vi.stubEnv("BRAINDRIVE_CONTEXT_WINDOW_TOKENS", undefined);
    const model = "qwen3.5:9b";
    const baseUrl = "http://ollama.example/prefix/v1";
    context = await createTestServer({
      authMode: "local-owner",
      adapterConfig: { base_url: baseUrl, provider_id: "ollama", model, api_key_env: "OLLAMA_API_KEY" },
    });
    let loaded = false;
    let contextLength: number | undefined = 4096;
    let unreachable = false;
    const calls: string[] = [];
    const completions: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL, init?: RequestInit) => {
      const path = new URL(input).pathname;
      calls.push(path);
      if (unreachable) throw new TypeError("fetch failed");
      if (path === "/prefix/api/ps") {
        return Response.json({ models: loaded ? [{ model, context_length: contextLength }] : [] });
      }
      if (path === "/prefix/api/chat") {
        expect(JSON.parse(String(init?.body))).toEqual({ model, messages: [], stream: false });
        loaded = true;
        return Response.json({ done: true });
      }
      if (path === "/prefix/v1/models") return Response.json({ data: [{ id: model }] });
      expect(path).toBe("/prefix/v1/chat/completions");
      completions.push(JSON.parse(String(init?.body)).messages.at(-1).content);
      return streamingProviderResponse("READY");
    }));

    const send = (content: string, retry?: { conversation_id: string; retry_failure_id: string }) => context!.app.inject({
      method: "POST", url: "/message",
      headers: { ...localOwnerAdminHeaders(), ...(retry ? { "x-conversation-id": retry.conversation_id } : {}) },
      payload: { content, ...(retry ? { retry_failure_id: retry.retry_failure_id } : {}) },
    });
    const first = await send("Reply with READY.");
    expect(first.body).toContain("READY");
    expect(first.body).toContain("event: done");
    expect(calls).toEqual(["/prefix/api/ps", "/prefix/api/chat", "/prefix/api/ps", "/prefix/v1/chat/completions"]);

    const overflow = await send("Too much text. ".repeat(2_000));
    expect(overflow.body).toContain('"code":"context_overflow"');
    contextLength = undefined;
    const unknown = await send("Hello again.");
    expect(unknown.body).toContain('"code":"context_limit_unknown"');
    expect(unknown.body).toContain('"retryable":true');
    const { conversation_id, failure } = JSON.parse(unknown.body.match(/event: error\ndata: (.+)/u)![1]!);

    unreachable = true;
    const offline = await send("Hello from offline.");
    expect(offline.body).toContain('"code":"provider_error"');
    expect(offline.body).toContain('"reason":"provider_unreachable"');
    expect(completions).toEqual(["Reply with READY."]);

    unreachable = false;
    const saved = await context.app.inject({
      method: "PUT", url: "/settings", headers: localOwnerAdminHeaders(),
      payload: { ollama_context_window: { provider_profile: "default", base_url: baseUrl, model, tokens: 4096 } },
    });
    expect(saved.json().ollama_context_window).toEqual({ model, tokens: 4096 });
    const retried = await send("Hello again.", { conversation_id, retry_failure_id: failure.id });
    expect(retried.body).toContain("event: done");

    expect(completions).toEqual(["Reply with READY.", "Hello again."]);
  });

  it("saves Ollama context caps per endpoint and model, and uses the lower reported allocation", async () => {
    vi.stubEnv("BRAINDRIVE_CONTEXT_WINDOW_TOKENS", undefined);
    const baseUrl = "http://ollama.example/v1";
    const model = "qwen3.5:9b";
    const profile = { base_url: baseUrl, provider_id: "ollama", model, api_key_env: "OLLAMA_API_KEY" };
    context = await createTestServer({
      authMode: "local-owner",
      adapterConfig: { ...profile, default_provider_profile: "ollama", provider_profiles: { ollama: profile } },
    });
    const settings = (payload?: object) => context!.app.inject({
      method: payload ? "PUT" : "GET", url: "/settings", headers: localOwnerAdminHeaders(),
      ...(payload ? { payload } : {}),
    });
    const scope = { provider_profile: "ollama", base_url: baseUrl, model };
    const saved = await settings({ ollama_context_window: { ...scope, tokens: 8192 } });
    expect(saved.statusCode).toBe(200);
    expect(saved.json().ollama_context_window).toEqual({ model, tokens: 8192 });

    const otherEndpoint = await settings({ provider_base_url: { provider_profile: "ollama", base_url: "http://other.example/v1" } });
    expect(otherEndpoint.json().ollama_context_window.tokens).toBeNull();
    await settings({ provider_base_url: { provider_profile: "ollama", base_url: baseUrl } });
    const otherModel = await settings({ default_model: "llama3.2" });
    expect(otherModel.json().ollama_context_window).toEqual({ model: "llama3.2", tokens: null });
    await settings({ default_model: model });

    let allocated: number | undefined = 4096;
    let catalogMetadata: { context_length?: number } = {};
    const complete = vi.fn();
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL) => {
      const url = String(input);
      if (url.endsWith("/api/ps")) return Response.json({ models: [{ model, context_length: allocated }] });
      if (url.endsWith("/models")) return Response.json({ data: [{ id: model, ...catalogMetadata }] });
      expect(url).toBe(`${baseUrl}/chat/completions`);
      complete();
      return streamingProviderResponse("READY");
    }));
    const send = () => context!.app.inject({
      method: "POST", url: "/message", headers: localOwnerAdminHeaders(),
      payload: { content: "test ".repeat(3_000) },
    });
    expect((await send()).body).toContain('"code":"context_overflow"');
    expect(complete).not.toHaveBeenCalled();
    allocated = undefined;
    expect((await send()).body).toContain("event: done");
    const cleared = await settings({ ollama_context_window: { ...scope, tokens: null } });
    expect(cleared.json().ollama_context_window.tokens).toBeNull();
    expect((await send()).body).toContain('"code":"context_limit_unknown"');
    expect(complete).toHaveBeenCalledOnce();
    catalogMetadata = { context_length: 8192 };
    expect((await send()).body).toContain("event: done");
    expect(complete).toHaveBeenCalledTimes(2);
  });

  it("omits older history before a continuation and preserves the full live tool result", async () => {
    vi.stubEnv("BRAINDRIVE_CONTEXT_WINDOW_TOKENS", "4096");
    vi.stubEnv("BRAINDRIVE_CONTEXT_RESPONSE_HEADROOM_TOKENS", "512");
    const content = "synthetic tool result ".repeat(425);
    const read = vi.fn(async () => ({ content }));
    vi.mocked(discoverTools).mockResolvedValueOnce([{
      name: "read_fixture", description: "Read a synthetic fixture.", readOnly: true,
      requiresApproval: false, inputSchema: { type: "object" }, execute: read,
    }]);
    context = await createTestServer({
      authMode: "local-owner",
      adapterConfig: { base_url: "https://provider.example/v1", model: "fixture-model", api_key_env: "TEST_API_KEY" },
    });
    const dispatched: Array<Array<{ role: string; content: string; tool_call_id?: string }>> = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: string | URL, init?: RequestInit) => {
      dispatched.push(JSON.parse(String(init?.body)).messages);
      if (dispatched.length === 3) {
        const tool_calls = [{
          index: 0, id: "read-1", type: "function",
          function: { name: "read_fixture", arguments: "{}" },
        }];
        return new Response(
          `data: ${JSON.stringify({ choices: [{ delta: { tool_calls }, finish_reason: "tool_calls" }] })}\n\ndata: [DONE]\n\n`,
          { headers: { "content-type": "text/event-stream" } }
        );
      }
      return streamingProviderResponse();
    }));
    const send = (content: string, conversation?: string) => context!.app.inject({
      method: "POST",
      url: "/message",
      headers: { ...localOwnerAdminHeaders(), ...(conversation ? { "x-conversation-id": conversation } : {}) },
      payload: { content },
    });

    const oldest = "older words ".repeat(640) + "END OF OLDER TURN";
    const first = await send(oldest);
    expect(first.body).toContain("event: done");
    const conversation = first.headers["x-conversation-id"] as string;
    expect((await send("Keep this recent turn.", conversation)).body).toContain("event: done");

    const continued = await send("Read the fixture.", conversation);
    expect(continued.body).toContain("event: done");
    expect(continued.body).not.toContain("event: error");
    expect(continued.body).toContain('"omitted_turn_count":1');
    expect(continued.body.indexOf("event: context_notice")).toBeGreaterThan(continued.body.indexOf("event: tool-result"));
    expect(continued.body.indexOf("event: context_notice")).toBeLessThan(continued.body.indexOf("event: text-delta"));
    expect(read).toHaveBeenCalledTimes(1);
    expect(dispatched).toHaveLength(4);
    expect(dispatched[2]?.[1]?.content).toBe(oldest);
    expect(dispatched[3]?.at(1)?.content).toContain("END OF OLDER TURN");
    expect(dispatched[3]?.slice(2)).toEqual([
      { role: "user", content: "Keep this recent turn." },
      { role: "assistant", content: "Done." },
      { role: "user", content: "Read the fixture." },
      expect.objectContaining({ role: "assistant", tool_calls: [expect.objectContaining({ id: "read-1" })] }),
      { role: "tool", tool_call_id: "read-1", content: JSON.stringify({ status: "ok", output: { content } }) },
    ]);
    const saved = await readFile(path.join(context.tempRoot, "memory", "conversations", conversation + ".md"), "utf8");
    expect(saved).toContain(oldest);
    expect(saved).toContain(content);
  });

  it("flushes chat headers and records every timing phase before a delayed provider delta", async () => {
    vi.stubEnv("BRAINDRIVE_CONTEXT_WINDOW_TOKENS", "32768");
    const previousTiming = process.env.BRAINDRIVE_CHAT_TIMING;
    const previousAuditSink = process.env.PAA_AUDIT_FILE_SINK_ENABLED;
    process.env.BRAINDRIVE_CHAT_TIMING = "1";
    process.env.PAA_AUDIT_FILE_SINK_ENABLED = "true";
    try {
      context = await createTestServer({
        authMode: "local-owner",
        adapterConfig: {
          base_url: "https://provider.example/v1",
          model: "test-model",
          api_key_env: "TEST_API_KEY",
          provider_id: "test-provider",
        },
      });
      let providerResponseReady = false;
      vi.stubGlobal("fetch", vi.fn(async () => {
        await new Promise((resolve) => setTimeout(resolve, 180));
        providerResponseReady = true;
        return streamingProviderResponse("Measured.");
      }));
      const origin = await context.app.listen({ host: "127.0.0.1", port: 0 });
      const startedAt = performance.now();
      const result = await new Promise<{
        status: number;
        headersAt: number;
        firstBodyAt: number;
        providerRespondedAtHeaders: boolean;
      }>((resolve, reject) => {
        const request = httpRequest(new URL("/message", origin), {
          method: "POST",
          headers: {
            ...localOwnerAdminHeaders(),
            "content-type": "application/json",
            "content-length": String(Buffer.byteLength(JSON.stringify({ content: "Synthetic timing probe" }))),
            "x-braindrive-chat-timing-id": "12345678-1234-1234-1234-123456789abc",
          },
        }, (response) => {
          const headersAt = performance.now();
          const providerRespondedAtHeaders = providerResponseReady;
          let firstBodyAt = 0;
          response.on("data", () => {
            if (firstBodyAt === 0) firstBodyAt = performance.now();
          });
          response.on("end", () => resolve({
            status: response.statusCode ?? 0,
            headersAt,
            firstBodyAt,
            providerRespondedAtHeaders,
          }));
          response.on("error", reject);
        });
        request.on("error", reject);
        request.end(JSON.stringify({ content: "Synthetic timing probe" }));
      });

      expect(result.status).toBe(200);
      expect(result.headersAt - startedAt).toBeGreaterThanOrEqual(0);
      expect(result.providerRespondedAtHeaders,
        `headers arrived after provider response at ${(result.headersAt - startedAt).toFixed(1)}ms`).toBe(false);
      expect(result.firstBodyAt - result.headersAt).toBeGreaterThanOrEqual(140);
      const timingEvents = await readAuditEvents(context, "chat_timing.gateway_entry");
      const eventNames = [
        "chat_timing.gateway_entry",
        "chat_timing.gateway_pre_stream",
        "chat_timing.gateway_headers_written",
        "chat_timing.provider_request_started",
        "chat_timing.provider_response_headers",
        "chat_timing.provider_first_delta",
        "chat_timing.gateway_first_delta",
        "chat_timing.gateway_first_sse_write",
      ];
      const auditEvents = await Promise.all(eventNames.map((eventName) => readAuditEvents(context!, eventName)));
      expect(timingEvents).toHaveLength(1);
      const recordedNames = auditEvents.flat().map((event) => event.event);
      expect([...recordedNames].sort()).toEqual([...eventNames].sort());
      expect(recordedNames.indexOf("chat_timing.gateway_headers_written"))
        .toBeLessThan(recordedNames.indexOf("chat_timing.provider_request_started"));
      expect(recordedNames.indexOf("chat_timing.provider_first_delta"))
        .toBeLessThan(recordedNames.indexOf("chat_timing.gateway_first_sse_write"));
    } finally {
      if (typeof previousTiming === "string") process.env.BRAINDRIVE_CHAT_TIMING = previousTiming;
      else delete process.env.BRAINDRIVE_CHAT_TIMING;
      if (typeof previousAuditSink === "string") process.env.PAA_AUDIT_FILE_SINK_ENABLED = previousAuditSink;
      else delete process.env.PAA_AUDIT_FILE_SINK_ENABLED;
    }
  });

  it("requires onboarding when active provider credential is unset", async () => {
    context = await createTestServer({ authMode: "local-owner" });

    const response = await context.app.inject({
      method: "GET",
      url: "/settings/onboarding-status",
      headers: localOwnerAdminHeaders(),
    });

    expect(response.statusCode).toBe(200);
    const body = parseJson<{
      onboarding_required: boolean;
      providers: Array<{
        provider_id: string;
        credential_mode: "plain" | "secret_ref" | "unset";
        requires_secret: boolean;
        credential_resolved: boolean;
      }>;
    }>(response.body);
    expect(body.onboarding_required).toBe(true);
    expect(body.providers[0]).toMatchObject({
      provider_id: "openrouter",
      credential_mode: "unset",
      requires_secret: true,
      credential_resolved: false,
    });
  });

  it("activates OpenRouter without credentials while keeping onboarding unresolved", async () => {
    context = await createTestServer({
      authMode: "local-owner",
      adapterConfig: providerActivationAdapterConfig(),
    });
    mockPreferences = {
      ...mockPreferences,
      default_model: "braindrive-models-default",
      active_provider_profile: "braindrive-models",
      provider_activation_revision: 2,
    };

    const response = await context.app.inject({
      method: "PUT",
      url: "/settings",
      headers: localOwnerAdminHeaders(),
      payload: { active_provider_profile: "openrouter" },
    });

    expect(response.statusCode).toBe(200);
    expect(parseJson<{
      active_provider_profile: string | null;
      provider_activation_revision: number;
    }>(response.body)).toMatchObject({
      active_provider_profile: "openrouter",
      provider_activation_revision: 3,
    });
    expect(mockPreferences.active_provider_profile).toBe("openrouter");
    expect(mockPreferences.provider_activation_revision).toBe(3);
    expect(mockPreferences.provider_credentials).toBeUndefined();

    const onboardingResponse = await context.app.inject({
      method: "GET",
      url: "/settings/onboarding-status",
      headers: localOwnerAdminHeaders(),
    });
    expect(onboardingResponse.statusCode).toBe(200);
    expect(parseJson<{ onboarding_required: boolean }>(onboardingResponse.body).onboarding_required).toBe(true);
  });

  it("rejects unconfigured BrainDrive Models without changing provider intent", async () => {
    context = await createTestServer({
      authMode: "local-owner",
      adapterConfig: providerActivationAdapterConfig(),
    });
    mockPreferences = {
      ...mockPreferences,
      default_model: "",
      active_provider_profile: "ollama",
      provider_activation_revision: 2,
    };

    const response = await context.app.inject({
      method: "PUT",
      url: "/settings",
      headers: localOwnerAdminHeaders(),
      payload: { active_provider_profile: "braindrive-models" },
    });

    expect(response.statusCode).toBe(409);
    expect(parseJson<{ code: string; error: string }>(response.body)).toEqual({
      code: "provider_not_ready",
      error: "Configure this provider before activating it",
    });
    expect(mockPreferences.active_provider_profile).toBe("ollama");
    expect(mockPreferences.provider_activation_revision).toBe(2);
  });

  it("activates plain, vault-backed, environment-backed, and keyless providers with monotonic revisions", async () => {
    context = await createTestServer({
      authMode: "local-owner",
      adapterConfig: providerActivationAdapterConfig(),
    });
    mockPreferences = {
      ...mockPreferences,
      default_model: "braindrive-models-default",
      active_provider_profile: "braindrive-models",
      provider_activation_revision: 2,
      provider_credentials: {
        openrouter: {
          mode: "plain",
          required: false,
        },
      },
    };

    const activate = async (profile: string): Promise<number> => {
      const response = await context!.app.inject({
        method: "PUT",
        url: "/settings",
        headers: localOwnerAdminHeaders(),
        payload: { active_provider_profile: profile },
      });
      expect(response.statusCode).toBe(200);
      return parseJson<{ provider_activation_revision: number }>(response.body)
        .provider_activation_revision;
    };

    await expect(activate("openrouter")).resolves.toBe(3);

    mockPreferences = {
      ...mockPreferences,
      provider_credentials: {
        openrouter: {
          mode: "secret_ref",
          secret_ref: "provider/openrouter/activation-test",
          required: true,
        },
      },
    };
    await writeVaultSecret("provider/openrouter/activation-test", "sk-openrouter-vault-test");
    await expect(activate("openrouter")).resolves.toBe(4);

    mockPreferences = {
      ...mockPreferences,
      provider_credentials: undefined,
    };
    process.env.OPENROUTER_ACTIVATION_TEST_KEY = "sk-openrouter-environment-test";
    try {
      await expect(activate("openrouter")).resolves.toBe(5);
    } finally {
      delete process.env.OPENROUTER_ACTIVATION_TEST_KEY;
    }

    await expect(activate("ollama")).resolves.toBe(6);
    expect(mockPreferences.active_provider_profile).toBe("ollama");

    const events = await readAuditEvents(context, "settings.provider_activation_completed");
    expect(events).toHaveLength(4);
    expect(events.map((event) => event.details.source)).toEqual([
      "explicit",
      "explicit",
      "explicit",
      "explicit",
    ]);
    expect(events.at(-1)?.details).toMatchObject({
      previous_profile: "openrouter",
      target_profile: "ollama",
      resulting_profile: "ollama",
      previous_revision: 5,
      resulting_revision: 6,
      decision: "activated",
    });
  });

  it("keeps unknown profiles rejected without advancing provider intent", async () => {
    context = await createTestServer({
      authMode: "local-owner",
      adapterConfig: providerActivationAdapterConfig(),
    });
    mockPreferences = {
      ...mockPreferences,
      active_provider_profile: "braindrive-models",
      provider_activation_revision: 4,
    };

    const response = await context.app.inject({
      method: "PUT",
      url: "/settings",
      headers: localOwnerAdminHeaders(),
      payload: { active_provider_profile: "unknown-provider" },
    });

    expect(response.statusCode).toBe(400);
    expect(mockPreferences.active_provider_profile).toBe("braindrive-models");
    expect(mockPreferences.provider_activation_revision).toBe(4);
  });

  it("returns a safe activation failure without falsely changing persisted state", async () => {
    context = await createTestServer({
      authMode: "local-owner",
      adapterConfig: providerActivationAdapterConfig(),
    });
    mockPreferences = {
      ...mockPreferences,
      active_provider_profile: "braindrive-models",
      provider_activation_revision: 9,
    };
    mockSavePreferencesError = new Error("sensitive persistence backend detail");

    const response = await context.app.inject({
      method: "PUT",
      url: "/settings",
      headers: localOwnerAdminHeaders(),
      payload: { active_provider_profile: "ollama" },
    });

    expect(response.statusCode).toBe(500);
    expect(parseJson<{ code: string; error: string }>(response.body)).toEqual({
      code: "provider_activation_failed",
      error: "Unable to activate provider",
    });
    expect(response.body).not.toContain("sensitive persistence backend detail");
    expect(mockPreferences.active_provider_profile).toBe("braindrive-models");
    expect(mockPreferences.provider_activation_revision).toBe(9);
  });

  it("applies credential updates immediately without requiring restart", async () => {
    context = await createTestServer({ authMode: "local-owner" });

    const saveCredentialResponse = await context.app.inject({
      method: "PUT",
      url: "/settings/credentials",
      headers: localOwnerAdminHeaders(),
      payload: {
        provider_profile: "default",
        mode: "secret_ref",
        api_key: "sk-test-openrouter-key",
      },
    });

    expect(saveCredentialResponse.statusCode).toBe(200);
    const saveBody = parseJson<{
      settings: {
        active_provider_profile: string | null;
        provider_activation_revision: number;
        provider_profiles: Array<{ id: string; credential_mode: "plain" | "secret_ref" | "unset" }>;
      };
    }>(saveCredentialResponse.body);
    expect(saveBody.settings.active_provider_profile).toBe("default");
    expect(saveBody.settings.provider_activation_revision).toBe(1);
    expect(mockPreferences.provider_activation_revision).toBe(1);
    expect(saveBody.settings.provider_profiles.find((profile) => profile.id === "default")?.credential_mode).toBe(
      "secret_ref"
    );
    const activationEvents = await readAuditEvents(context, "settings.provider_activation_completed");
    expect(activationEvents.at(-1)?.details).toMatchObject({
      source: "credential_save",
      target_profile: "default",
      resulting_profile: "default",
      previous_revision: 0,
      resulting_revision: 1,
    });

    vi.mocked(loadPreferencesConfigMock).mockImplementationOnce(async () => {
      throw new Error("simulated transient read failure");
    });

    const settingsResponse = await context.app.inject({
      method: "GET",
      url: "/settings",
      headers: localOwnerAdminHeaders(),
    });

    expect(settingsResponse.statusCode).toBe(200);
    const settingsBody = parseJson<{
      active_provider_profile: string | null;
      provider_profiles: Array<{ id: string; credential_mode: "plain" | "secret_ref" | "unset" }>;
    }>(settingsResponse.body);
    expect(settingsBody.active_provider_profile).toBe("default");
    expect(settingsBody.provider_profiles.find((profile) => profile.id === "default")?.credential_mode).toBe(
      "secret_ref"
    );
  });

  it("removes a stored provider credential from the vault and settings", async () => {
    context = await createTestServer({ authMode: "local-owner" });
    const secretRef = "provider/openrouter/api_key";
    mockPreferences = {
      ...mockPreferences,
      active_provider_profile: "default",
      provider_credentials: {
        openrouter: {
          mode: "secret_ref",
          secret_ref: secretRef,
          required: true,
        },
      },
    };
    await writeVaultSecret(secretRef, "sk-test-remove-me");

    const response = await context.app.inject({
      method: "DELETE",
      url: "/settings/credentials",
      headers: localOwnerAdminHeaders(),
      payload: { provider_profile: "default" },
    });

    expect(response.statusCode).toBe(200);
    expect(mockPreferences.provider_credentials?.openrouter).toBeUndefined();
    expect(await readVaultSecret(secretRef)).toBeUndefined();
    expect(response.body).not.toContain("sk-test-remove-me");
    const body = parseJson<{
      settings: {
        active_provider_profile: string | null;
        default_model: string;
        provider_profiles: Array<{ id: string; credential_mode: "secret_ref" | "plain" | "unset" }>;
      };
      onboarding: {
        onboarding_required: boolean;
        active_provider_profile: string | null;
        providers: Array<{
          profile_id: string;
          credential_mode: "secret_ref" | "plain" | "unset";
          credential_resolved: boolean;
          resolution_source: "env_ref" | "vault" | "none";
          resolution_error: string | null;
        }>;
      };
    }>(response.body);
    expect(body.settings.active_provider_profile).toBe("default");
    expect(body.settings.default_model).toBe("openai/gpt-4o-mini");
    expect(body.settings.provider_profiles.find((profile) => profile.id === "default")?.credential_mode).toBe(
      "unset"
    );
    expect(body.onboarding).toMatchObject({
      onboarding_required: true,
      active_provider_profile: "default",
    });
    expect(body.onboarding.providers.find((provider) => provider.profile_id === "default")).toMatchObject({
      credential_mode: "unset",
      credential_resolved: false,
      resolution_source: "none",
      resolution_error: "Provider credential is not configured",
    });
  });

  it("does not activate a credential-save provider when preference persistence fails", async () => {
    context = await createTestServer({ authMode: "local-owner" });
    mockPreferences = {
      ...mockPreferences,
      active_provider_profile: "braindrive-models",
      provider_activation_revision: 4,
    };
    mockSavePreferencesError = new Error("sensitive credential persistence detail");

    const response = await context.app.inject({
      method: "PUT",
      url: "/settings/credentials",
      headers: localOwnerAdminHeaders(),
      payload: {
        provider_profile: "default",
        mode: "plain",
        set_active_provider: true,
      },
    });

    expect(response.statusCode).toBe(500);
    expect(parseJson<{ code: string; error: string }>(response.body)).toEqual({
      code: "provider_activation_failed",
      error: "Unable to activate provider",
    });
    expect(response.body).not.toContain("sensitive credential persistence detail");
    expect(mockPreferences.active_provider_profile).toBe("braindrive-models");
    expect(mockPreferences.provider_activation_revision).toBe(4);

    const events = await readAuditEvents(context, "settings.provider_activation_rejected");
    expect(events.at(-1)?.details).toMatchObject({
      source: "credential_save",
      target_profile: "default",
      current_profile: "braindrive-models",
      current_revision: 4,
      decision: "rejected",
      error_code: "provider_activation_failed",
    });
  });

  it("normalizes local Ollama server URLs to the OpenAI-compatible base URL", async () => {
    context = await createTestServer({
      authMode: "local-owner",
      adapterConfig: {
        base_url: "https://my.braindrive.ai/credits/v1",
        model: "braindrive-models-default",
        api_key_env: "AI_GATEWAY_API_KEY",
        provider_id: "braindrive-models",
        default_provider_profile: "braindrive-models",
        provider_profiles: {
          "braindrive-models": {
            base_url: "https://my.braindrive.ai/credits/v1",
            model: "braindrive-models-default",
            api_key_env: "AI_GATEWAY_API_KEY",
            provider_id: "braindrive-models",
          },
          ollama: {
            base_url: "http://host.docker.internal:11434/v1",
            model: "",
            api_key_env: "OLLAMA_API_KEY",
            provider_id: "ollama",
          },
        },
      },
    });

    const response = await context.app.inject({
      method: "PUT",
      url: "/settings",
      headers: localOwnerAdminHeaders(),
      payload: {
        active_provider_profile: "ollama",
        provider_base_url: {
          provider_profile: "ollama",
          base_url: "http://localhost:11434",
        },
      },
    });

    expect(response.statusCode).toBe(200);
    expect(mockPreferences.provider_base_urls?.ollama).toBe("http://localhost:11434/v1");
  });

  it.each(["davidwaring@local.paa", "owner@local.braindrive"])(
    "rejects synthetic checkout email %s before upstream checkout",
    async (email) => {
      context = await createTestServer({
        authMode: "local-owner",
        adapterConfig: brainDriveModelsAdapterConfig(),
      });
      const fetchMock = vi.fn(async (url: string | URL) => {
        const requestUrl = String(url);
        if (requestUrl.endsWith("/credits/key/provision")) {
          return new Response(
            JSON.stringify({
              api_key: "sk-should-not-provision",
              key_id: "token-should-not-provision",
              key_hash: "hash-should-not-provision",
              status: "active",
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          );
        }
        if (requestUrl.endsWith("/credits/checkout")) {
          return new Response(JSON.stringify({ checkout_url: "https://checkout.stripe.com/c/pay_synthetic" }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        return new Response("not found", { status: 404 });
      });
      vi.stubGlobal("fetch", fetchMock);

      const response = await context.app.inject({
        method: "POST",
        url: "/credits/checkout",
        headers: localOwnerAdminHeaders(),
        payload: { amount: 5, email },
      });

      expect(response.statusCode).toBeGreaterThanOrEqual(400);
      expect(response.statusCode).toBeLessThan(500);
      expect(fetchMock).not.toHaveBeenCalled();
    }
  );

  it("provisions a BrainDrive Models key only when checkout starts and stores it in the vault", async () => {
    context = await createTestServer({
      authMode: "local-owner",
      adapterConfig: brainDriveModelsAdapterConfig(),
    });

    const fetchMock = vi.fn(async (url: string | URL, init?: RequestInit) => {
      const requestUrl = String(url);
      if (requestUrl.endsWith("/credits/key/provision")) {
        return new Response(
          JSON.stringify({
            api_key: "sk-auto-provisioned-key",
            key_id: "token-auto",
            key_hash: "hash-auto",
            status: "active",
            expires_unfunded_at: "2026-07-07T12:00:00.000Z",
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      if (requestUrl.endsWith("/credits/checkout")) {
        expect(init?.headers).toMatchObject({
          Authorization: "Bearer sk-auto-provisioned-key",
        });
        expect(JSON.parse(String(init?.body ?? "{}"))).toEqual({
          amount: 5,
          email: "owner@example.com",
        });
        expect(String(init?.body ?? "")).not.toContain("sk-auto-provisioned-key");
        return new Response(JSON.stringify({ checkout_url: "https://checkout.stripe.com/c/pay_auto" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response("not found", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const response = await context.app.inject({
      method: "POST",
      url: "/credits/checkout",
      headers: localOwnerAdminHeaders(),
      payload: { amount: 5, email: "owner@example.com" },
    });

    expect(response.statusCode).toBe(200);
    expect(parseJson<{ checkout_url: string }>(response.body).checkout_url).toBe(
      "https://checkout.stripe.com/c/pay_auto"
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await expect(readVaultSecret("provider/ai-gateway/api_key")).resolves.toBe("sk-auto-provisioned-key");
    expect(JSON.stringify(mockPreferences)).not.toContain("sk-auto-provisioned-key");
    expect(mockPreferences.provider_credentials?.["braindrive-models"]).toMatchObject({
      mode: "secret_ref",
      secret_ref: "provider/ai-gateway/api_key",
    });
    expect(mockPreferences.braindrive_models_key).toMatchObject({
      key_id: "token-auto",
      key_hash: "hash-auto",
      masked_key: "sk-...-key",
      status: "provisioned",
      checkout_pending: true,
    });
  });

  it.each([
    [200, { checkout_url: "https://checkout.stripe.com@untrusted.example.test/pay" }, 502, "checkout_invalid_link"],
    [403, { detail: { code: "account_suspended", message: "upstream-private-detail" } }, 403, "account_suspended"],
    [429, { detail: "upstream-private-detail" }, 429, "checkout_rate_limited"],
  ])("leaves checkout inactive when the hosted session fails with %s", async (upstreamStatus, body, status, code) => {
    context = await createTestServer({
      authMode: "local-owner",
      adapterConfig: brainDriveModelsAdapterConfig(),
    });
    vi.stubGlobal("fetch", vi.fn(async (url: string | URL) => {
      if (String(url).endsWith("/credits/key/provision")) {
        return Response.json({
          api_key: "sk-checkout-test",
          key_id: "token-checkout",
          key_hash: "hash-checkout",
          status: "active",
        });
      }
      return Response.json(body, { status: upstreamStatus });
    }));

    const response = await context.app.inject({
      method: "POST",
      url: "/credits/checkout",
      headers: localOwnerAdminHeaders(),
      payload: { amount: 5, email: "owner@example.com" },
    });

    expect(response.statusCode).toBe(status);
    expect(parseJson(response.body)).toMatchObject({ code });
    expect(response.body).not.toContain("upstream-private-detail");
    expect(response.body).not.toContain("untrusted.example.test");
    expect(mockPreferences.braindrive_models_key?.checkout_pending).toBe(false);
    await expect(readVaultSecret("provider/ai-gateway/api_key")).resolves.toBe("sk-checkout-test");
  });

  it("discards a checkout link if the bound key changed while it was created", async () => {
    context = await createTestServer({
      authMode: "local-owner",
      adapterConfig: brainDriveModelsAdapterConfig(),
    });
    const secretRef = "provider/ai-gateway/api_key";
    await writeVaultSecret(secretRef, "sk-original-checkout-key");
    vi.stubGlobal("fetch", vi.fn(async (url: string | URL) => {
      if (String(url).endsWith("/credits/status")) return Response.json({});
      await writeVaultSecret(secretRef, "sk-replacement-checkout-key");
      return Response.json({ checkout_url: "https://checkout.stripe.com/c/pay_old_key" });
    }));

    const response = await context.app.inject({
      method: "POST",
      url: "/credits/checkout",
      headers: localOwnerAdminHeaders(),
      payload: { amount: 5, email: "owner@example.com" },
    });

    expect(response.statusCode).toBe(409);
    expect(parseJson(response.body)).toMatchObject({ code: "checkout_key_changed" });
    expect(response.body).not.toContain("pay_old_key");
    expect(mockPreferences.braindrive_models_key?.checkout_pending).toBeFalsy();
    await expect(readVaultSecret(secretRef)).resolves.toBe("sk-replacement-checkout-key");
  });

  it("returns a checkout-specific timeout when the hosted request stalls", async () => {
    context = await createTestServer({
      authMode: "local-owner",
      adapterConfig: brainDriveModelsAdapterConfig(),
    });
    const checkoutDeadline = new AbortController();
    const deadline = vi.spyOn(AbortSignal, "timeout").mockReturnValue(checkoutDeadline.signal);
    const hostedStarted = createDeferred<void>();
    vi.stubGlobal("fetch", vi.fn(async (_url: string | URL, init?: RequestInit) => {
      expect(init?.signal).toBe(checkoutDeadline.signal);
      return new Promise<Response>((_, reject) => {
        checkoutDeadline.signal.addEventListener("abort", () => reject(checkoutDeadline.signal.reason), { once: true });
        hostedStarted.resolve(undefined);
      });
    }));

    try {
      const response = context.app.inject({
        method: "POST",
        url: "/credits/checkout",
        headers: localOwnerAdminHeaders(),
        payload: { amount: 5, email: "owner@example.com" },
      }).then((result) => result);
      await hostedStarted.promise;
      checkoutDeadline.abort();

      const result = await response;
      expect(deadline).toHaveBeenCalledWith(25_000);
      expect(result.statusCode).toBe(504);
      expect(parseJson(result.body)).toMatchObject({ code: "checkout_timeout" });
      expect(mockPreferences.braindrive_models_key?.checkout_pending).toBeFalsy();
    } finally {
      deadline.mockRestore();
    }
  });

  it("returns honest live Models diagnostics without exposing credentials", async () => {
    context = await createTestServer({
      authMode: "local-owner",
      adapterConfig: brainDriveModelsAdapterConfig(),
    });
    mockPreferences = {
      ...mockPreferences,
      provider_credentials: {
        "braindrive-models": {
          mode: "secret_ref",
          secret_ref: "provider/ai-gateway/api_key",
          required: true,
        },
      },
    };
    await writeVaultSecret("provider/ai-gateway/api_key", "sk-diagnostics-secret");

    const fetchMock = vi.fn(async (url: string | URL, init?: RequestInit) => {
      expect(String(url)).toBe("https://my.braindrive.ai/credits/diagnostics");
      expect(init?.headers).toMatchObject({ Authorization: "Bearer sk-diagnostics-secret" });
      return new Response(
        JSON.stringify({
          client_alias: "braindrive-models-default",
          backing_route: "credits/v1/chat/completions",
          provider: "braindrive-models",
          model: "braindrive-models-default",
          configuration_source: "managed",
          process_start_time: "2026-11-10T12:00:00.000Z",
          live_vs_disk_match: true,
          verified: true,
          verification_id: "verification-1",
          api_key: "sk-must-not-leak",
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    const response = await context.app.inject({
      method: "GET",
      url: "/credits/diagnostics",
      headers: localOwnerAdminHeaders(),
    });

    expect(response.statusCode).toBe(200);
    expect(parseJson(response.body)).toEqual({
      client_alias: "braindrive-models-default",
      backing_route: "credits/v1/chat/completions",
      provider: "braindrive-models",
      model: "braindrive-models-default",
      configuration_source: "managed",
      process_start_time: "2026-11-10T12:00:00.000Z",
      live_vs_disk_match: true,
      verified: true,
      verification_id: "verification-1",
    });
    expect(response.body).not.toContain("sk-diagnostics-secret");
    expect(response.body).not.toContain("sk-must-not-leak");
  });

  it("marks a live route mismatch unverified and reports missing diagnostics explicitly", async () => {
    context = await createTestServer({
      authMode: "local-owner",
      adapterConfig: brainDriveModelsAdapterConfig(),
    });
    mockPreferences = {
      ...mockPreferences,
      provider_credentials: {
        "braindrive-models": {
          mode: "secret_ref",
          secret_ref: "provider/ai-gateway/api_key",
          required: true,
        },
      },
    };
    await writeVaultSecret("provider/ai-gateway/api_key", "sk-diagnostics-mismatch");

    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            client_alias: "unexpected-alias",
            backing_route: "credits/v1/chat/completions",
            provider: "braindrive-models",
            model: "braindrive-models-default",
            configuration_source: "managed",
            process_start_time: "2026-11-10T12:00:00.000Z",
            verified: true,
            live_vs_disk_match: true,
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      )
    );

    const mismatchResponse = await context.app.inject({
      method: "GET",
      url: "/credits/diagnostics",
      headers: localOwnerAdminHeaders(),
    });
    expect(mismatchResponse.statusCode).toBe(200);
    expect(parseJson<{ verified: boolean; live_vs_disk_match: boolean }>(mismatchResponse.body)).toMatchObject({
      verified: false,
      live_vs_disk_match: false,
    });

    await rm(path.join(context.tempRoot, "secrets", "vault.json"), { force: true });
    const unavailableResponse = await context.app.inject({
      method: "GET",
      url: "/credits/diagnostics",
      headers: localOwnerAdminHeaders(),
    });
    expect(unavailableResponse.statusCode).toBe(404);
    expect(parseJson<{ verified: boolean; error_code: string }>(unavailableResponse.body)).toMatchObject({
      verified: false,
      error_code: "diagnostics_credential_unavailable",
    });
  });

  it("exposes only an explicitly configured safe deployment record", async () => {
    context = await createTestServer({
      authMode: "local-owner",
      adapterConfig: brainDriveModelsAdapterConfig(),
    });
    const recordPath = path.join(context.tempRoot, "models-deployment.json");
    await writeFile(
      recordPath,
      JSON.stringify({
        deployment_id: "models-deployment-1",
        approval_source: "model-evaluation-approval-1",
        provider_route: "credits/v1/chat/completions",
        model_route: "braindrive-models-default",
        configuration_target: "credits-service",
        pricing_assumptions: "prepaid USD budget",
        verification_steps: ["GET /credits/diagnostics", "complete test chat"],
        rollback_path: "restore last-known-good policy",
        reevaluation_trigger: "provider or pricing policy change",
        verification_status: "verified",
        api_key: "sk-must-not-leak",
      }),
      "utf8"
    );

    const previousRecordPath = process.env.BRAINDRIVE_MODELS_DEPLOYMENT_RECORD;
    process.env.BRAINDRIVE_MODELS_DEPLOYMENT_RECORD = recordPath;
    try {
      const response = await context.app.inject({
        method: "GET",
        url: "/credits/deployment",
        headers: localOwnerAdminHeaders(),
      });
      expect(response.statusCode).toBe(200);
      expect(parseJson(response.body)).toEqual({
        verified: true,
        record: {
          deployment_id: "models-deployment-1",
          approval_source: "model-evaluation-approval-1",
          provider_route: "credits/v1/chat/completions",
          model_route: "braindrive-models-default",
          configuration_target: "credits-service",
          pricing_assumptions: "prepaid USD budget",
          verification_steps: ["GET /credits/diagnostics", "complete test chat"],
          rollback_path: "restore last-known-good policy",
          reevaluation_trigger: "provider or pricing policy change",
          verification_status: "verified",
        },
      });
      expect(response.body).not.toContain("sk-must-not-leak");
    } finally {
      if (typeof previousRecordPath === "string") {
        process.env.BRAINDRIVE_MODELS_DEPLOYMENT_RECORD = previousRecordPath;
      } else {
        delete process.env.BRAINDRIVE_MODELS_DEPLOYMENT_RECORD;
      }
    }
  });

  it("rejects checkout amounts below the $5 minimum before contacting billing", async () => {
    context = await createTestServer({
      authMode: "local-owner",
      adapterConfig: brainDriveModelsAdapterConfig(),
    });
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const response = await context.app.inject({
      method: "POST",
      url: "/credits/checkout",
      headers: localOwnerAdminHeaders(),
      payload: { amount: 4.99, email: "owner@example.com" },
    });

    expect(response.statusCode).toBe(400);
    expect(response.body).toContain("amount must be >= 5");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("preserves a valid existing BrainDrive Models vault key during checkout", async () => {
    context = await createTestServer({
      authMode: "local-owner",
      adapterConfig: brainDriveModelsAdapterConfig(),
    });
    mockPreferences = {
      ...mockPreferences,
      provider_credentials: {
        "braindrive-models": {
          mode: "secret_ref",
          secret_ref: "provider/ai-gateway/api_key",
          required: true,
        },
      },
    };
    await writeVaultSecret("provider/ai-gateway/api_key", "sk-existing-paid-key");

    const fetchMock = vi.fn(async (url: string | URL, init?: RequestInit) => {
      const requestUrl = String(url);
      if (requestUrl.endsWith("/credits/status")) {
        expect(init?.headers).toMatchObject({ Authorization: "Bearer sk-existing-paid-key" });
        return new Response(JSON.stringify({ remaining_usd: 8, key_valid: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (requestUrl.endsWith("/credits/checkout")) {
        expect(init?.headers).toMatchObject({ Authorization: "Bearer sk-existing-paid-key" });
        return new Response(JSON.stringify({ checkout_url: "https://checkout.stripe.com/c/pay_existing" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (requestUrl.endsWith("/credits/key/provision")) {
        throw new Error("provision must not be called");
      }
      return new Response("not found", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const response = await context.app.inject({
      method: "POST",
      url: "/credits/checkout",
      headers: localOwnerAdminHeaders(),
      payload: { amount: 10, email: "owner@example.com" },
    });

    expect(response.statusCode).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await expect(readVaultSecret("provider/ai-gateway/api_key")).resolves.toBe("sk-existing-paid-key");
  });

  it("returns only the browser-safe checkout contract even if the host adds success-poll fields", async () => {
    context = await createTestServer({
      authMode: "local-owner",
      adapterConfig: brainDriveModelsAdapterConfig(),
    });
    mockPreferences = {
      ...mockPreferences,
      provider_credentials: {
        "braindrive-models": {
          mode: "secret_ref",
          secret_ref: "provider/ai-gateway/api_key",
          required: true,
        },
      },
    };
    await writeVaultSecret("provider/ai-gateway/api_key", "sk-existing-safe-checkout");

    const fetchMock = vi.fn(async (url: string | URL, init?: RequestInit) => {
      const requestUrl = String(url);
      if (requestUrl.endsWith("/credits/status")) {
        expect(init?.headers).toMatchObject({ Authorization: "Bearer sk-existing-safe-checkout" });
        return new Response(JSON.stringify({ remaining_usd: 0, key_valid: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (requestUrl.endsWith("/credits/checkout")) {
        expect(init?.headers).toMatchObject({ Authorization: "Bearer sk-existing-safe-checkout" });
        expect(String(init?.body ?? "")).not.toContain("sk-existing-safe-checkout");
        return new Response(
          JSON.stringify({
            checkout_url: "https://checkout.stripe.com/c/pay_safe",
            purchase_status: "ready",
            checkout_pending: false,
            state: "completed_auto_bound",
            mode: "auto_bound",
            message_code: "completed_auto_bound",
            key: "sk-host-must-not-reach-browser",
            api_key: "sk-api-key-must-not-reach-browser",
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      return new Response("not found", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const response = await context.app.inject({
      method: "POST",
      url: "/credits/checkout",
      headers: localOwnerAdminHeaders(),
      payload: { amount: 5, email: "owner@example.com" },
    });

    expect(response.statusCode).toBe(200);
    expect(parseJson(response.body)).toEqual({
      checkout_url: "https://checkout.stripe.com/c/pay_safe",
      purchase_status: "activating",
    });
    expect(response.body).not.toContain("sk-host-must-not-reach-browser");
    expect(response.body).not.toContain("completed_auto_bound");
  });

  it("preserves an existing zero-balance BrainDrive Models vault key during checkout", async () => {
    context = await createTestServer({
      authMode: "local-owner",
      adapterConfig: brainDriveModelsAdapterConfig(),
    });
    mockPreferences = {
      ...mockPreferences,
      provider_credentials: {
        "braindrive-models": {
          mode: "secret_ref",
          secret_ref: "provider/ai-gateway/api_key",
          required: true,
        },
      },
    };
    await writeVaultSecret("provider/ai-gateway/api_key", "sk-existing-zero-balance");

    const fetchMock = vi.fn(async (url: string | URL, init?: RequestInit) => {
      const requestUrl = String(url);
      if (requestUrl.endsWith("/credits/status")) {
        expect(init?.headers).toMatchObject({ Authorization: "Bearer sk-existing-zero-balance" });
        return new Response(JSON.stringify({ remaining_usd: 0, total_purchased_usd: 0, key_valid: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (requestUrl.endsWith("/credits/checkout")) {
        expect(init?.headers).toMatchObject({ Authorization: "Bearer sk-existing-zero-balance" });
        return new Response(JSON.stringify({ checkout_url: "https://checkout.stripe.com/c/pay_zero" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (requestUrl.endsWith("/credits/key/provision")) {
        throw new Error("provision must not be called for zero-balance key");
      }
      return new Response("not found", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const response = await context.app.inject({
      method: "POST",
      url: "/credits/checkout",
      headers: localOwnerAdminHeaders(),
      payload: { amount: 5, email: "owner@example.com" },
    });

    expect(response.statusCode).toBe(200);
    await expect(readVaultSecret("provider/ai-gateway/api_key")).resolves.toBe("sk-existing-zero-balance");
  });

  it("does not silently overwrite an invalid existing BrainDrive Models key", async () => {
    context = await createTestServer({
      authMode: "local-owner",
      adapterConfig: brainDriveModelsAdapterConfig(),
    });
    mockPreferences = {
      ...mockPreferences,
      provider_credentials: {
        "braindrive-models": {
          mode: "secret_ref",
          secret_ref: "provider/ai-gateway/api_key",
          required: true,
        },
      },
    };
    await writeVaultSecret("provider/ai-gateway/api_key", "sk-invalid-existing-key");

    const fetchMock = vi.fn(async (url: string | URL) => {
      const requestUrl = String(url);
      if (requestUrl.endsWith("/credits/status")) {
        return new Response(JSON.stringify({ key_valid: false }), { status: 401 });
      }
      if (requestUrl.endsWith("/credits/key/provision")) {
        throw new Error("provision must not be called over an invalid existing key");
      }
      return new Response("not found", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const response = await context.app.inject({
      method: "POST",
      url: "/credits/checkout",
      headers: localOwnerAdminHeaders(),
      payload: { amount: 5, email: "owner@example.com" },
    });

    expect(response.statusCode).toBe(409);
    expect(parseJson<{ code: string }>(response.body).code).toBe("braindrive_models_key_repair_required");
    await expect(readVaultSecret("provider/ai-gateway/api_key")).resolves.toBe("sk-invalid-existing-key");
  });

  it("does not silently provision over a missing vault key when prior BrainDrive Models metadata exists", async () => {
    context = await createTestServer({
      authMode: "local-owner",
      adapterConfig: brainDriveModelsAdapterConfig(),
    });
    mockPreferences = {
      ...mockPreferences,
      provider_credentials: {
        "braindrive-models": {
          mode: "secret_ref",
          secret_ref: "provider/ai-gateway/api_key",
          required: true,
        },
      },
      braindrive_models_key: {
        install_public_id: "install-existing",
        masked_key: "sk-...-old",
        status: "provisioned",
        checkout_pending: false,
      },
    };

    const fetchMock = vi.fn(async (url: string | URL) => {
      if (String(url).endsWith("/credits/key/provision")) {
        throw new Error("provision must not be called when metadata says a key existed");
      }
      return new Response("not found", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const response = await context.app.inject({
      method: "POST",
      url: "/credits/checkout",
      headers: localOwnerAdminHeaders(),
      payload: { amount: 5, email: "owner@example.com" },
    });

    expect(response.statusCode).toBe(409);
    expect(parseJson<{ code: string }>(response.body).code).toBe("braindrive_models_key_repair_required");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("keeps signup and non-BrainDrive provider settings independent when provisioning fails", async () => {
    context = await createTestServer({
      authMode: "local-owner",
      adapterConfig: brainDriveModelsAdapterConfig(),
    });
    const fetchMock = vi.fn(async () => new Response("unavailable", { status: 503 }));
    vi.stubGlobal("fetch", fetchMock);

    const ollamaResponse = await context.app.inject({
      method: "PUT",
      url: "/settings",
      headers: localOwnerAdminHeaders(),
      payload: {
        active_provider_profile: "ollama",
        provider_base_url: {
          provider_profile: "ollama",
          base_url: "http://localhost:11434",
        },
      },
    });
    expect(ollamaResponse.statusCode).toBe(200);
    expect(fetchMock).not.toHaveBeenCalled();

    const checkoutResponse = await context.app.inject({
      method: "POST",
      url: "/credits/checkout",
      headers: localOwnerAdminHeaders(),
      payload: { amount: 5, email: "owner@example.com" },
    });
    expect(checkoutResponse.statusCode).toBe(502);
  });

  it.each(["ollama", "openrouter"] as const)(
    "uses only the dedicated BrainDrive Models key for credits status while %s is active",
    async (activeProvider) => {
      context = await createTestServer({
        authMode: "local-owner",
        adapterConfig: brainDriveModelsAdapterConfig(),
      });
      mockPreferences = {
        ...mockPreferences,
        active_provider_profile: activeProvider,
        provider_credentials: {
          "braindrive-models": {
            mode: "secret_ref",
            secret_ref: "provider/ai-gateway/api_key",
            required: true,
          },
          openrouter: {
            mode: "secret_ref",
            secret_ref: "provider/openrouter/byok",
            required: true,
          },
        },
        braindrive_models_key: {
          install_public_id: "install-status-dedicated",
          masked_key: "sk-...ated",
          status: "ready",
          checkout_pending: false,
        },
      };
      await writeVaultSecret("provider/ai-gateway/api_key", "sk-dedicated-status-key");
      await writeVaultSecret("provider/openrouter/byok", "sk-openrouter-status-key");
      vi.mocked(resolveProviderCredentialForStartup).mockClear();
      vi.mocked(resolveProviderCredentialForStartup).mockResolvedValue({
        providerId: activeProvider,
        secretRef: "provider/openrouter/byok",
        source: "vault",
        apiKey: "sk-openrouter-status-key",
      });

      const fetchMock = vi.fn(async (url: string | URL, init?: RequestInit) => {
        expect(String(url)).toBe("https://my.braindrive.ai/credits/status");
        expect(init?.headers).toMatchObject({ Authorization: "Bearer sk-dedicated-status-key" });
        expect(JSON.stringify(init)).not.toContain("sk-openrouter-status-key");
        return new Response(
          JSON.stringify({ remaining_usd: 12, total_purchased_usd: 20, total_spent_usd: 8 }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      });
      vi.stubGlobal("fetch", fetchMock);

      const response = await context.app.inject({
        method: "GET",
        url: "/credits/status",
        headers: localOwnerAdminHeaders(),
      });

      expect(response.statusCode).toBe(200);
      expect(parseJson(response.body)).toMatchObject({
        remaining_usd: 12,
        key_valid: true,
        purchase_status: "ready",
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(resolveProviderCredentialForStartup).not.toHaveBeenCalled();
    }
  );

  it("maps host checkout_pending status to activating without clearing local pending", async () => {
    context = await createTestServer({
      authMode: "local-owner",
      adapterConfig: brainDriveModelsAdapterConfig(),
    });
    mockPreferences = {
      ...mockPreferences,
      provider_credentials: {
        "braindrive-models": {
          mode: "secret_ref",
          secret_ref: "provider/ai-gateway/api_key",
          required: true,
        },
      },
      braindrive_models_key: {
        install_public_id: "install-host-pending",
        masked_key: "sk-...ding",
        status: "checkout_pending",
        checkout_pending: true,
      },
    };
    await writeVaultSecret("provider/ai-gateway/api_key", "sk-host-pending-key");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            remaining_usd: 0,
            total_purchased_usd: 0,
            total_spent_usd: 0,
            checkout_pending: true,
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      )
    );

    const response = await context.app.inject({
      method: "GET",
      url: "/credits/status",
      headers: localOwnerAdminHeaders(),
    });

    expect(parseJson(response.body)).toMatchObject({ purchase_status: "activating" });
    expect(mockPreferences.braindrive_models_key).toMatchObject({
      status: "checkout_pending",
      checkout_pending: true,
      last_error: null,
    });
  });

  it("clears pending and returns ready only when the exact host status is funded", async () => {
    context = await createTestServer({
      authMode: "local-owner",
      adapterConfig: brainDriveModelsAdapterConfig(),
    });
    mockPreferences = {
      ...mockPreferences,
      provider_credentials: {
        "braindrive-models": {
          mode: "secret_ref",
          secret_ref: "provider/ai-gateway/api_key",
          required: true,
        },
      },
      braindrive_models_key: {
        install_public_id: "install-funded",
        masked_key: "sk-...nded",
        status: "checkout_pending",
        checkout_pending: true,
      },
    };
    await writeVaultSecret("provider/ai-gateway/api_key", "sk-funded-status-key");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(JSON.stringify({ remaining_usd: 6, total_purchased_usd: 10, total_spent_usd: 4 }), {
          status: 200,
          headers: { "content-type": "application/json" },
        })
      )
    );

    const response = await context.app.inject({
      method: "GET",
      url: "/credits/status",
      headers: localOwnerAdminHeaders(),
    });

    expect(parseJson(response.body)).toMatchObject({ remaining_usd: 6, purchase_status: "ready" });
    expect(mockPreferences.braindrive_models_key).toMatchObject({
      status: "ready",
      checkout_pending: false,
      last_error: null,
    });
  });

  it("clears pending and returns zero balance when host status is settled at zero", async () => {
    context = await createTestServer({
      authMode: "local-owner",
      adapterConfig: brainDriveModelsAdapterConfig(),
    });
    mockPreferences = {
      ...mockPreferences,
      provider_credentials: {
        "braindrive-models": {
          mode: "secret_ref",
          secret_ref: "provider/ai-gateway/api_key",
          required: true,
        },
      },
      braindrive_models_key: {
        install_public_id: "install-zero-settled",
        masked_key: "sk-...zero",
        status: "checkout_pending",
        checkout_pending: true,
      },
    };
    await writeVaultSecret("provider/ai-gateway/api_key", "sk-zero-settled-key");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            remaining_usd: 0,
            total_purchased_usd: 0,
            total_spent_usd: 0,
            checkout_pending: false,
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      )
    );

    const response = await context.app.inject({
      method: "GET",
      url: "/credits/status",
      headers: localOwnerAdminHeaders(),
    });

    expect(parseJson(response.body)).toMatchObject({ purchase_status: "zero_balance" });
    expect(mockPreferences.braindrive_models_key).toMatchObject({
      status: "zero_balance",
      checkout_pending: false,
      last_error: null,
    });
  });

  it("does not clear pending solely because historical purchases are nonzero", async () => {
    context = await createTestServer({
      authMode: "local-owner",
      adapterConfig: brainDriveModelsAdapterConfig(),
    });
    mockPreferences = {
      ...mockPreferences,
      provider_credentials: {
        "braindrive-models": {
          mode: "secret_ref",
          secret_ref: "provider/ai-gateway/api_key",
          required: true,
        },
      },
      braindrive_models_key: {
        install_public_id: "install-history-pending",
        masked_key: "sk-...tory",
        status: "checkout_pending",
        checkout_pending: true,
      },
    };
    await writeVaultSecret("provider/ai-gateway/api_key", "sk-history-pending-key");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(JSON.stringify({ remaining_usd: 0, total_purchased_usd: 50, total_spent_usd: 50 }), {
          status: 200,
          headers: { "content-type": "application/json" },
        })
      )
    );

    const response = await context.app.inject({
      method: "GET",
      url: "/credits/status",
      headers: localOwnerAdminHeaders(),
    });

    expect(parseJson(response.body)).toMatchObject({ purchase_status: "activating" });
    expect(mockPreferences.braindrive_models_key).toMatchObject({
      status: "checkout_pending",
      checkout_pending: true,
    });
  });

  it("maps a missing dedicated secret with prior state to repair required", async () => {
    context = await createTestServer({
      authMode: "local-owner",
      adapterConfig: brainDriveModelsAdapterConfig(),
    });
    mockPreferences = {
      ...mockPreferences,
      provider_credentials: {
        "braindrive-models": {
          mode: "secret_ref",
          secret_ref: "provider/ai-gateway/api_key",
          required: true,
        },
      },
      braindrive_models_key: {
        install_public_id: "install-missing-secret",
        masked_key: "sk-...sing",
        status: "ready",
        checkout_pending: false,
      },
    };
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const response = await context.app.inject({
      method: "GET",
      url: "/credits/status",
      headers: localOwnerAdminHeaders(),
    });

    expect(parseJson(response.body)).toMatchObject({
      key_valid: false,
      purchase_status: "repair_required",
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(mockPreferences.braindrive_models_key).toMatchObject({
      status: "repair_required",
      checkout_pending: false,
      last_error: "missing_existing_key",
    });
  });

  it("maps a missing dedicated secret without prior setup to zero balance without provisioning", async () => {
    context = await createTestServer({
      authMode: "local-owner",
      adapterConfig: brainDriveModelsAdapterConfig(),
    });
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const response = await context.app.inject({
      method: "GET",
      url: "/credits/status",
      headers: localOwnerAdminHeaders(),
    });

    expect(parseJson(response.body)).toEqual({
      remaining_usd: 0,
      total_purchased_usd: 0,
      total_spent_usd: 0,
      purchase_status: "zero_balance",
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(mockPreferences.braindrive_models_key).toBeUndefined();
  });

  it("maps a missing dedicated secret with only a provider credential reference to zero balance without repair", async () => {
    context = await createTestServer({
      authMode: "local-owner",
      adapterConfig: brainDriveModelsAdapterConfig(),
    });
    mockPreferences = {
      ...mockPreferences,
      provider_credentials: {
        "braindrive-models": {
          mode: "secret_ref",
          secret_ref: "provider/ai-gateway/api_key",
          required: true,
        },
      },
    };
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const response = await context.app.inject({
      method: "GET",
      url: "/credits/status",
      headers: localOwnerAdminHeaders(),
    });

    expect(parseJson(response.body)).toEqual({
      remaining_usd: 0,
      total_purchased_usd: 0,
      total_spent_usd: 0,
      purchase_status: "zero_balance",
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(mockPreferences.braindrive_models_key).toBeUndefined();
    expect(mockPreferences.provider_credentials?.["braindrive-models"]).toMatchObject({
      mode: "secret_ref",
      secret_ref: "provider/ai-gateway/api_key",
    });
  });

  it("maps host rejection of the dedicated key to repair required", async () => {
    context = await createTestServer({
      authMode: "local-owner",
      adapterConfig: brainDriveModelsAdapterConfig(),
    });
    mockPreferences = {
      ...mockPreferences,
      provider_credentials: {
        "braindrive-models": {
          mode: "secret_ref",
          secret_ref: "provider/ai-gateway/api_key",
          required: true,
        },
      },
      braindrive_models_key: {
        install_public_id: "install-rejected",
        masked_key: "sk-...cted",
        status: "ready",
        checkout_pending: false,
      },
    };
    await writeVaultSecret("provider/ai-gateway/api_key", "sk-rejected-status-key");
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ key_valid: false }), { status: 403 })));

    const response = await context.app.inject({
      method: "GET",
      url: "/credits/status",
      headers: localOwnerAdminHeaders(),
    });

    expect(parseJson(response.body)).toMatchObject({
      key_valid: false,
      purchase_status: "repair_required",
    });
    expect(mockPreferences.braindrive_models_key).toMatchObject({
      status: "repair_required",
      checkout_pending: false,
      last_error: "invalid_existing_key",
    });
  });

  it.each(["timeout", "5xx", "malformed"] as const)(
    "maps %s host status failure to unavailable while preserving pending metadata",
    async (failureMode) => {
      context = await createTestServer({
        authMode: "local-owner",
        adapterConfig: brainDriveModelsAdapterConfig(),
      });
      mockPreferences = {
        ...mockPreferences,
        provider_credentials: {
          "braindrive-models": {
            mode: "secret_ref",
            secret_ref: "provider/ai-gateway/api_key",
            required: true,
          },
        },
        braindrive_models_key: {
          install_public_id: `install-${failureMode}`,
          masked_key: "sk-...able",
          status: "checkout_pending",
          checkout_pending: true,
          last_error: null,
        },
      };
      await writeVaultSecret("provider/ai-gateway/api_key", `sk-${failureMode}-status-key`);
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => {
          if (failureMode === "timeout") {
            throw new DOMException("status timeout detail", "AbortError");
          }
          if (failureMode === "5xx") {
            return new Response("host unavailable detail", { status: 503 });
          }
          return new Response(JSON.stringify({ total_purchased_usd: 10, total_spent_usd: 0 }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        })
      );

      const response = await context.app.inject({
        method: "GET",
        url: "/credits/status",
        headers: localOwnerAdminHeaders(),
      });

      expect(parseJson(response.body)).toEqual({
        remaining_usd: 0,
        total_purchased_usd: 0,
        total_spent_usd: 0,
        purchase_status: "unavailable",
      });
      expect(response.body).not.toContain("status timeout detail");
      expect(response.body).not.toContain("host unavailable detail");
      expect(mockPreferences.braindrive_models_key).toMatchObject({
        status: "checkout_pending",
        checkout_pending: true,
        last_error: null,
      });
    }
  );

  it("remains compatible with older host status responses without checkout_pending", async () => {
    context = await createTestServer({
      authMode: "local-owner",
      adapterConfig: brainDriveModelsAdapterConfig(),
    });
    mockPreferences = {
      ...mockPreferences,
      provider_credentials: {
        "braindrive-models": {
          mode: "secret_ref",
          secret_ref: "provider/ai-gateway/api_key",
          required: true,
        },
      },
      braindrive_models_key: {
        install_public_id: "install-legacy-host",
        masked_key: "sk-...gacy",
        status: "ready",
        checkout_pending: false,
      },
    };
    await writeVaultSecret("provider/ai-gateway/api_key", "sk-legacy-host-status-key");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(JSON.stringify({ remaining_usd: 3, total_purchased_usd: 10, total_spent_usd: 7 }), {
          status: 200,
          headers: { "content-type": "application/json" },
        })
      )
    );

    const response = await context.app.inject({
      method: "GET",
      url: "/credits/status",
      headers: localOwnerAdminHeaders(),
    });

    expect(parseJson(response.body)).toMatchObject({
      remaining_usd: 3,
      key_valid: true,
      purchase_status: "ready",
    });
  });

  it("treats absent and managed hosted entitlement capability as disabled", async () => {
    context = await createTestServer({
      authMode: "local-owner",
      adapterConfig: brainDriveModelsAdapterConfig(),
    });
    const fetchMock = vi.fn(async () => new Response("not found", { status: 404 }));
    vi.stubGlobal("fetch", fetchMock);

    const localResponse = await context.app.inject({
      method: "GET",
      url: "/credits/entitlements/capability",
      headers: localOwnerAdminHeaders(),
    });
    expect(localResponse.statusCode).toBe(200);
    expect(parseJson(localResponse.body)).toEqual({ available: false, version: null });

    await destroyTestServer(context);
    context = await createTestServer({
      authMode: "local-owner",
      deploymentMode: "managed",
      adapterConfig: brainDriveModelsAdapterConfig(),
    });
    fetchMock.mockClear();
    const managedResponse = await context.app.inject({
      method: "GET",
      url: "/credits/entitlements/capability",
      headers: localOwnerAdminHeaders(),
    });
    expect(parseJson(managedResponse.body)).toEqual({ available: false, version: null });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("vaults and records a claim key before using it as the hosted bearer, then returns only safe exact results", async () => {
    vi.stubEnv("BRAINDRIVE_CONTEXT_WINDOW_TOKENS", "32768");
    context = await createTestServer({
      authMode: "local-owner",
      adapterConfig: brainDriveModelsAdapterConfig(),
    });
    const rawKey = "sk-entitlement-vault-first";
    let providerMessageUrl: string | null = null;
    const fetchMock = vi.fn(async (url: string | URL, init?: RequestInit) => {
      const requestUrl = String(url);
      if (requestUrl.endsWith("/credits/key/provision")) {
        return new Response(
          JSON.stringify({ api_key: rawKey, key_id: "claim-key", key_hash: "claim-hash" }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      if (requestUrl.endsWith("/credits/entitlements/claim")) {
        await expect(readVaultSecret("provider/ai-gateway/api_key")).resolves.toBe(rawKey);
        expect(mockPreferences.braindrive_models_key).toMatchObject({
          install_public_id: expect.any(String),
          checkout_pending: false,
        });
        expect(init?.headers).toMatchObject({ Authorization: `Bearer ${rawKey}` });
        expect(JSON.parse(String(init?.body))).toEqual({
          email: "recipient@example.com",
          install_public_id: mockPreferences.braindrive_models_key?.install_public_id,
        });
        return new Response(
          JSON.stringify({ operation_id: "operation-1", status: "completed", applied_cents: 2500 }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      if (requestUrl.endsWith("/credits/status")) {
        expect(init?.headers).toMatchObject({ Authorization: `Bearer ${rawKey}` });
        return new Response(
          JSON.stringify({ remaining_usd: 25, total_purchased_usd: 25, total_spent_usd: 0 }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      if (requestUrl.endsWith("/chat/completions")) {
        providerMessageUrl = requestUrl;
        expect(init?.headers).toMatchObject({ authorization: `Bearer ${rawKey}` });
        return streamingProviderResponse();
      }
      return new Response("not found", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const response = await context.app.inject({
      method: "POST",
      url: "/credits/entitlements/claim",
      headers: localOwnerAdminHeaders(),
      payload: { email: "recipient@example.com" },
    });

    expect(response.statusCode).toBe(200);
    const body = parseJson<{
      state: string;
      operation_id: string;
      applied_cents: number;
      balance: Record<string, unknown>;
      settings: {
        active_provider_profile: string | null;
        provider_activation_revision: number;
      };
    }>(response.body);
    expect(body).toMatchObject({
      state: "completed",
      operation_id: "operation-1",
      applied_cents: 2500,
      balance: {
        remaining_usd: 25,
        total_purchased_usd: 25,
        total_spent_usd: 0,
        key_valid: true,
        purchase_status: "ready",
      },
      settings: {
        active_provider_profile: "braindrive-models",
        provider_activation_revision: 1,
      },
    });
    expect(response.body).not.toContain(rawKey);
    expect(response.body.toLowerCase()).not.toContain("authorization");
    expect(JSON.stringify(mockPreferences)).not.toContain(rawKey);
    expect(JSON.stringify(mockPreferences)).not.toContain("recipient@example.com");
    expect(mockPreferences.braindrive_models_entitlement).toMatchObject({
      operation_id: "operation-1",
      status: "completed",
      applied_cents: 2500,
      provider_activation_revision_at_start: 0,
    });
    expect(mockPreferences.active_provider_profile).toBe("braindrive-models");
    expect(mockPreferences.provider_activation_revision).toBe(1);

    vi.mocked(resolveProviderCredentialForStartup).mockResolvedValue({
      providerId: "braindrive-models",
      secretRef: "provider/ai-gateway/api_key",
      source: "vault",
      apiKey: rawKey,
    });
    const messageResponse = await context.app.inject({
      method: "POST",
      url: "/message",
      headers: localOwnerAdminHeaders(),
      payload: { content: "Use the claimed provider" },
    });
    expect(messageResponse.statusCode).toBe(200);
    expect(providerMessageUrl).toBe("https://my.braindrive.ai/credits/v1/chat/completions");

    const activationEvents = await readAuditEvents(context, "credits.entitlement_provider_activation");
    expect(activationEvents.at(-1)?.details).toMatchObject({
      source: "email_credit_claim",
      operation_id: "operation-1",
      claim_state: "completed",
      previous_profile: null,
      target_profile: "braindrive-models",
      resulting_profile: "braindrive-models",
      captured_revision: 0,
      current_revision: 0,
      resulting_revision: 1,
      decision: "activated",
      error_code: null,
    });
    const serializedEvent = JSON.stringify(activationEvents.at(-1));
    expect(serializedEvent).not.toContain(rawKey);
    expect(serializedEvent).not.toContain("recipient@example.com");
    expect(serializedEvent.toLowerCase()).not.toContain("authorization");
  });

  it("refreshes only the persisted pending operation and a duplicate submit does not create another claim", async () => {
    context = await createTestServer({
      authMode: "local-owner",
      adapterConfig: brainDriveModelsAdapterConfig(),
    });
    mockPreferences = {
      ...mockPreferences,
      provider_credentials: {
        "braindrive-models": {
          mode: "secret_ref",
          secret_ref: "provider/ai-gateway/api_key",
          required: true,
        },
      },
      braindrive_models_key: {
        install_public_id: "install-persisted",
        masked_key: "sk-...sted",
        status: "ready",
        checkout_pending: false,
      },
      braindrive_models_entitlement: {
        operation_id: "operation-persisted",
        status: "pending",
      },
    };
    await writeVaultSecret("provider/ai-gateway/api_key", "sk-operation-persisted");
    let statusCalls = 0;
    const fetchMock = vi.fn(async (url: string | URL, init?: RequestInit) => {
      const requestUrl = String(url);
      if (requestUrl.endsWith("/credits/status")) {
        statusCalls += 1;
        return new Response(
          JSON.stringify({
            remaining_usd: statusCalls === 1 ? 0 : 10,
            total_purchased_usd: statusCalls === 1 ? 0 : 10,
            total_spent_usd: 0,
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      if (requestUrl.endsWith("/credits/entitlements/operations/operation-persisted")) {
        expect(init?.headers).toMatchObject({ Authorization: "Bearer sk-operation-persisted" });
        return new Response(
          JSON.stringify({ operation_id: "operation-persisted", status: "pending" }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      if (requestUrl.endsWith("/credits/entitlements/claim")) {
        throw new Error("a persisted operation must never create a second claim");
      }
      return new Response("not found", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const refreshResponse = await context.app.inject({
      method: "GET",
      url: "/credits/entitlements/status?operation_id=operation-attacker",
      headers: localOwnerAdminHeaders(),
    });
    expect(refreshResponse.statusCode).toBe(202);
    expect(parseJson<{ operation_id: string }>(refreshResponse.body).operation_id).toBe("operation-persisted");

    const duplicateResponse = await context.app.inject({
      method: "POST",
      url: "/credits/entitlements/claim",
      headers: localOwnerAdminHeaders(),
      payload: { email: "other@example.com" },
    });
    expect(duplicateResponse.statusCode).toBe(202);
    expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith("/credits/entitlements/claim"))).toBe(false);
  });

  it("starts a new explicit claim after a completed operation and repairs a missing provider mapping", async () => {
    context = await createTestServer({
      authMode: "local-owner",
      adapterConfig: brainDriveModelsAdapterConfig(),
    });
    mockPreferences = {
      ...mockPreferences,
      active_provider_profile: "braindrive-models",
      provider_activation_revision: 2,
      provider_credentials: undefined,
      braindrive_models_key: {
        install_public_id: "install-retest",
        masked_key: "sk-...test",
        status: "ready",
        checkout_pending: false,
      },
      braindrive_models_entitlement: {
        operation_id: "operation-first",
        status: "completed",
        applied_cents: 100,
      },
    };
    await writeVaultSecret("provider/ai-gateway/api_key", "sk-existing-retest-key");
    let statusCalls = 0;
    let claimCalls = 0;
    const fetchMock = vi.fn(async (url: string | URL, init?: RequestInit) => {
      const requestUrl = String(url);
      if (requestUrl.endsWith("/credits/status")) {
        statusCalls += 1;
        return new Response(
          JSON.stringify({
            remaining_usd: statusCalls === 1 ? 1 : 2,
            total_purchased_usd: statusCalls === 1 ? 1 : 2,
            total_spent_usd: 0,
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      if (requestUrl.endsWith("/credits/entitlements/claim")) {
        claimCalls += 1;
        expect(init?.headers).toMatchObject({
          Authorization: "Bearer sk-existing-retest-key",
        });
        return new Response(
          JSON.stringify({
            operation_id: "operation-retest",
            status: "completed",
            applied_cents: 100,
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      if (requestUrl.includes("/credits/entitlements/operations/")) {
        throw new Error("a completed operation must not block an explicit retest");
      }
      return new Response("not found", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const response = await context.app.inject({
      method: "POST",
      url: "/credits/entitlements/claim",
      headers: localOwnerAdminHeaders(),
      payload: { email: "recipient@example.com" },
    });

    expect(response.statusCode).toBe(200);
    expect(claimCalls).toBe(1);
    expect(parseJson(response.body)).toMatchObject({
      operation_id: "operation-retest",
      settings: {
        active_provider_profile: "braindrive-models",
        provider_activation_revision: 3,
      },
    });
    expect(mockPreferences.provider_credentials?.["braindrive-models"]).toEqual({
      mode: "secret_ref",
      secret_ref: "provider/ai-gateway/api_key",
      required: true,
    });
    expect(mockPreferences.braindrive_models_entitlement).toMatchObject({
      operation_id: "operation-retest",
      status: "completed",
      applied_cents: 100,
      provider_activation_revision_at_start: 2,
    });
    expect(mockPreferences.provider_activation_revision).toBe(3);
    const events = await readAuditEvents(context, "credits.entitlement_provider_activation");
    expect(events.at(-1)?.details).toMatchObject({
      operation_id: "operation-retest",
      captured_revision: 2,
      current_revision: 2,
      resulting_revision: 3,
      decision: "retained",
    });
  });

  it("returns durable partial success when completion is proven but balance refresh fails", async () => {
    context = await createTestServer({
      authMode: "local-owner",
      adapterConfig: brainDriveModelsAdapterConfig(),
    });
    mockPreferences = {
      ...mockPreferences,
      provider_credentials: {
        "braindrive-models": {
          mode: "secret_ref",
          secret_ref: "provider/ai-gateway/api_key",
          required: true,
        },
      },
      braindrive_models_key: {
        install_public_id: "install-partial",
        masked_key: "sk-...tial",
        status: "ready",
        checkout_pending: false,
      },
    };
    await writeVaultSecret("provider/ai-gateway/api_key", "sk-partial-success");
    let statusCalls = 0;
    let claimCalls = 0;
    const fetchMock = vi.fn(async (url: string | URL) => {
      const requestUrl = String(url);
      if (requestUrl.endsWith("/credits/status")) {
        statusCalls += 1;
        return statusCalls === 1
          ? new Response(JSON.stringify({ remaining_usd: 0, total_purchased_usd: 0 }), {
              status: 200,
              headers: { "content-type": "application/json" },
            })
          : new Response("balance backend detail", { status: 503 });
      }
      if (requestUrl.endsWith("/credits/entitlements/claim")) {
        claimCalls += 1;
        return new Response(
          JSON.stringify({ operation_id: "operation-partial", status: "completed", applied_cents: 750 }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      if (requestUrl.endsWith("/credits/entitlements/operations/operation-partial")) {
        return new Response(
          JSON.stringify({ operation_id: "operation-partial", status: "completed", applied_cents: 750 }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      return new Response("not found", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const response = await context.app.inject({
      method: "POST",
      url: "/credits/entitlements/claim",
      headers: localOwnerAdminHeaders(),
      payload: { email: "recipient@example.com" },
    });
    expect(response.statusCode).toBe(200);
    expect(parseJson(response.body)).toMatchObject({
      state: "partial_success",
      operation_id: "operation-partial",
      applied_cents: 750,
      error_code: "balance_refresh_unavailable",
      settings: {
        active_provider_profile: "braindrive-models",
        provider_activation_revision: 1,
      },
    });
    expect(response.body).not.toContain("balance backend detail");
    expect(mockPreferences.braindrive_models_entitlement).toMatchObject({
      operation_id: "operation-partial",
      status: "partial_success",
      applied_cents: 750,
      provider_activation_revision_at_start: 0,
    });
    expect(mockPreferences.provider_activation_revision).toBe(1);

    await context.app.inject({
      method: "POST",
      url: "/credits/entitlements/claim",
      headers: localOwnerAdminHeaders(),
      payload: { email: "different@example.com" },
    });
    expect(claimCalls).toBe(1);
    expect(mockPreferences.provider_activation_revision).toBe(1);
  });

  it("returns safe recovery evidence when claim-side provider activation persistence fails", async () => {
    context = await createTestServer({
      authMode: "local-owner",
      adapterConfig: providerActivationAdapterConfig(),
    });
    mockPreferences = {
      ...mockPreferences,
      active_provider_profile: "openrouter",
      provider_activation_revision: 2,
      provider_credentials: {
        "braindrive-models": {
          mode: "secret_ref",
          secret_ref: "provider/ai-gateway/api_key",
          required: true,
        },
      },
      braindrive_models_key: {
        install_public_id: "install-activation-failure",
        masked_key: "sk-...lure",
        status: "ready",
        checkout_pending: false,
      },
    };
    const rawKey = "sk-claim-activation-failure";
    await writeVaultSecret("provider/ai-gateway/api_key", rawKey);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string | URL) => {
        const requestUrl = String(url);
        if (requestUrl.endsWith("/credits/entitlements/claim")) {
          return new Response(
            JSON.stringify({
              operation_id: "operation-activation-failure",
              status: "completed",
              applied_cents: 500,
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          );
        }
        if (requestUrl.endsWith("/credits/status")) {
          return new Response(
            JSON.stringify({
              remaining_usd: 5,
              total_purchased_usd: 5,
              total_spent_usd: 0,
              key_valid: true,
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          );
        }
        return new Response("not found", { status: 404 });
      })
    );
    mockSavePreferencesError = new Error("sensitive claim persistence detail");
    mockSavePreferencesErrorWhen = (nextPreferences) =>
      nextPreferences.active_provider_profile === "braindrive-models" &&
      nextPreferences.provider_activation_revision === 3;

    const response = await context.app.inject({
      method: "POST",
      url: "/credits/entitlements/claim",
      headers: localOwnerAdminHeaders(),
      payload: { email: "activation-failure@example.com" },
    });

    expect(response.statusCode).toBe(500);
    expect(parseJson<{ code: string; error: string }>(response.body)).toEqual({
      code: "provider_activation_failed",
      error: "Unable to activate BrainDrive Models",
    });
    expect(response.body).not.toContain("sensitive claim persistence detail");
    expect(response.body).not.toContain(rawKey);
    expect(mockPreferences.active_provider_profile).toBe("openrouter");
    expect(mockPreferences.provider_activation_revision).toBe(2);
    expect(mockPreferences.braindrive_models_entitlement).toMatchObject({
      operation_id: "operation-activation-failure",
      status: "completed",
      applied_cents: 500,
      provider_activation_revision_at_start: 2,
    });

    const events = await readAuditEvents(
      context,
      "credits.entitlement_provider_activation"
    );
    expect(events.at(-1)?.details).toMatchObject({
      source: "email_credit_claim",
      operation_id: "operation-activation-failure",
      claim_state: "completed",
      previous_profile: "openrouter",
      target_profile: "braindrive-models",
      resulting_profile: "openrouter",
      captured_revision: 2,
      current_revision: 2,
      resulting_revision: 2,
      decision: "failed",
      error_code: "provider_activation_failed",
    });
    const serializedEvent = JSON.stringify(events.at(-1));
    expect(serializedEvent).not.toContain(rawKey);
    expect(serializedEvent).not.toContain("activation-failure@example.com");
    expect(serializedEvent.toLowerCase()).not.toContain("authorization");
  });

  it.each([
    [422, 400, "invalid_email"],
    [404, 404, "no_available_credit"],
    [429, 429, "throttled"],
    [503, 503, "campaign_unavailable"],
  ])("maps hosted claim status %i to safe local category %s", async (hostedStatus, localStatus, code) => {
    context = await createTestServer({
      authMode: "local-owner",
      adapterConfig: brainDriveModelsAdapterConfig(),
    });
    mockPreferences = {
      ...mockPreferences,
      active_provider_profile: "ollama",
      provider_activation_revision: 5,
    };
    const fetchMock = vi.fn(async (url: string | URL) => {
      const requestUrl = String(url);
      if (requestUrl.endsWith("/credits/key/provision")) {
        return new Response(JSON.stringify({ api_key: "sk-safe-error-mapping" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (requestUrl.endsWith("/credits/entitlements/claim")) {
        return new Response("internal upstream detail must not escape", { status: hostedStatus });
      }
      return new Response("not found", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const response = await context.app.inject({
      method: "POST",
      url: "/credits/entitlements/claim",
      headers: localOwnerAdminHeaders(),
      payload: { email: "recipient@example.com" },
    });
    expect(response.statusCode).toBe(localStatus);
    expect(parseJson<{ code: string }>(response.body).code).toBe(code);
    expect(response.body).not.toContain("internal upstream detail");
    expect(mockPreferences.active_provider_profile).toBe("ollama");
    expect(mockPreferences.provider_activation_revision).toBe(5);
  });

  it("preserves a later explicit provider when a deferred claim completes and routes the next message to it", async () => {
    vi.stubEnv("BRAINDRIVE_CONTEXT_WINDOW_TOKENS", "32768");
    context = await createTestServer({
      authMode: "local-owner",
      adapterConfig: providerActivationAdapterConfig(),
    });
    mockPreferences = {
      ...mockPreferences,
      default_model: "z-ai/glm-5.2",
      active_provider_profile: "openrouter",
      provider_activation_revision: 3,
      provider_credentials: {
        "braindrive-models": {
          mode: "secret_ref",
          secret_ref: "provider/ai-gateway/api_key",
          required: true,
        },
      },
      braindrive_models_key: {
        install_public_id: "install-concurrent",
        masked_key: "sk-...rent",
        status: "ready",
        checkout_pending: false,
      },
    };
    const rawKey = "sk-concurrent-claim-key";
    await writeVaultSecret("provider/ai-gateway/api_key", rawKey);
    const claimStarted = createDeferred<void>();
    const claimResult = createDeferred<Response>();
    let providerMessageUrl: string | null = null;
    const fetchMock = vi.fn(async (url: string | URL) => {
      const requestUrl = String(url);
      if (requestUrl.endsWith("/credits/status")) {
        return new Response(
          JSON.stringify({ remaining_usd: 25, total_purchased_usd: 25, total_spent_usd: 0 }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      if (requestUrl.endsWith("/credits/entitlements/claim")) {
        claimStarted.resolve(undefined);
        return claimResult.promise;
      }
      if (requestUrl.endsWith("/chat/completions")) {
        providerMessageUrl = requestUrl;
        return streamingProviderResponse("Ollama response");
      }
      return new Response("not found", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const claimRequest = context.app.inject({
      method: "POST",
      url: "/credits/entitlements/claim",
      headers: localOwnerAdminHeaders(),
      payload: { email: "concurrent@example.com" },
    });
    await claimStarted.promise;

    const activationResponse = await context.app.inject({
      method: "PUT",
      url: "/settings",
      headers: localOwnerAdminHeaders(),
      payload: { active_provider_profile: "ollama" },
    });
    expect(activationResponse.statusCode).toBe(200);
    expect(parseJson<{ provider_activation_revision: number }>(activationResponse.body).provider_activation_revision)
      .toBe(4);

    claimResult.resolve(
      new Response(
        JSON.stringify({ operation_id: "operation-concurrent", status: "completed", applied_cents: 500 }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    );
    const claimResponse = await claimRequest;
    expect(claimResponse.statusCode).toBe(200);
    expect(parseJson(claimResponse.body)).toMatchObject({
      state: "completed",
      settings: {
        active_provider_profile: "ollama",
        provider_activation_revision: 4,
      },
    });
    expect(mockPreferences.braindrive_models_entitlement).toMatchObject({
      operation_id: "operation-concurrent",
      provider_activation_revision_at_start: 3,
    });
    expect(mockPreferences.active_provider_profile).toBe("ollama");
    expect(mockPreferences.provider_activation_revision).toBe(4);

    const messageResponse = await context.app.inject({
      method: "POST",
      url: "/message",
      headers: localOwnerAdminHeaders(),
      payload: { content: "Use my newer provider" },
    });
    expect(messageResponse.statusCode).toBe(200);
    expect(providerMessageUrl).toBe("http://host.docker.internal:11434/v1/chat/completions");

    const events = await readAuditEvents(context, "credits.entitlement_provider_activation");
    expect(events.at(-1)?.details).toMatchObject({
      operation_id: "operation-concurrent",
      captured_revision: 3,
      current_revision: 4,
      resulting_revision: 4,
      previous_profile: "ollama",
      resulting_profile: "ollama",
      decision: "preserved_newer_intent",
    });
  });

  it("resumes a pending operation after server reconstruction with its original captured revision", async () => {
    context = await createTestServer({
      authMode: "local-owner",
      adapterConfig: providerActivationAdapterConfig(),
    });
    mockPreferences = {
      ...mockPreferences,
      active_provider_profile: "openrouter",
      provider_activation_revision: 6,
      provider_credentials: {
        "braindrive-models": {
          mode: "secret_ref",
          secret_ref: "provider/ai-gateway/api_key",
          required: true,
        },
      },
      braindrive_models_key: {
        install_public_id: "install-restart",
        masked_key: "sk-...tart",
        status: "ready",
        checkout_pending: false,
      },
    };
    await writeVaultSecret("provider/ai-gateway/api_key", "sk-restart-claim-key");
    let operationStatus: "pending" | "completed" = "pending";
    let operationStatusCalls = 0;
    const fetchMock = vi.fn(async (url: string | URL) => {
      const requestUrl = String(url);
      if (requestUrl.endsWith("/credits/status")) {
        return new Response(
          JSON.stringify({ remaining_usd: 10, total_purchased_usd: 10, total_spent_usd: 0 }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      if (requestUrl.endsWith("/credits/entitlements/claim")) {
        return new Response(
          JSON.stringify({ operation_id: "operation-restart", status: "pending" }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      if (requestUrl.endsWith("/credits/entitlements/operations/operation-restart")) {
        operationStatusCalls += 1;
        return new Response(
          JSON.stringify({
            operation_id: "operation-restart",
            status: operationStatus,
            ...(operationStatus === "completed" ? { applied_cents: 1000 } : {}),
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      return new Response("not found", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const pendingResponse = await context.app.inject({
      method: "POST",
      url: "/credits/entitlements/claim",
      headers: localOwnerAdminHeaders(),
      payload: { email: "restart@example.com" },
    });
    expect(pendingResponse.statusCode).toBe(202);
    expect(mockPreferences.braindrive_models_entitlement).toMatchObject({
      operation_id: "operation-restart",
      status: "pending",
      provider_activation_revision_at_start: 6,
    });
    expect(mockPreferences.provider_activation_revision).toBe(6);

    const activationResponse = await context.app.inject({
      method: "PUT",
      url: "/settings",
      headers: localOwnerAdminHeaders(),
      payload: { active_provider_profile: "ollama" },
    });
    expect(activationResponse.statusCode).toBe(200);
    expect(mockPreferences.provider_activation_revision).toBe(7);

    await restartTestServer(context);
    operationStatus = "completed";

    const completedResponse = await context.app.inject({
      method: "GET",
      url: "/credits/entitlements/status",
      headers: localOwnerAdminHeaders(),
    });
    expect(completedResponse.statusCode).toBe(200);
    expect(parseJson(completedResponse.body)).toMatchObject({
      state: "completed",
      settings: {
        active_provider_profile: "ollama",
        provider_activation_revision: 7,
      },
    });
    expect(operationStatusCalls).toBe(1);
    expect(mockPreferences.braindrive_models_entitlement?.provider_activation_revision_at_start).toBe(6);
    expect(mockPreferences.active_provider_profile).toBe("ollama");
    expect(mockPreferences.provider_activation_revision).toBe(7);
  });

  it("keeps replay and legacy completed operations idempotent without replacing current provider intent", async () => {
    context = await createTestServer({
      authMode: "local-owner",
      adapterConfig: providerActivationAdapterConfig(),
    });
    mockPreferences = {
      ...mockPreferences,
      active_provider_profile: "openrouter",
      provider_activation_revision: 4,
      provider_credentials: {
        "braindrive-models": {
          mode: "secret_ref",
          secret_ref: "provider/ai-gateway/api_key",
          required: true,
        },
      },
      braindrive_models_key: {
        install_public_id: "install-legacy",
        masked_key: "sk-...gacy",
        status: "ready",
        checkout_pending: false,
      },
      braindrive_models_entitlement: {
        operation_id: "operation-legacy",
        status: "completed",
        applied_cents: 900,
      },
    };
    await writeVaultSecret("provider/ai-gateway/api_key", "sk-legacy-claim-key");
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string | URL) => {
        if (String(url).endsWith("/credits/status")) {
          return new Response(
            JSON.stringify({ remaining_usd: 9, total_purchased_usd: 9, total_spent_usd: 0 }),
            { status: 200, headers: { "content-type": "application/json" } }
          );
        }
        return new Response("not found", { status: 404 });
      })
    );

    const legacyResponse = await context.app.inject({
      method: "GET",
      url: "/credits/entitlements/status",
      headers: localOwnerAdminHeaders(),
    });
    expect(legacyResponse.statusCode).toBe(200);
    expect(parseJson(legacyResponse.body)).toMatchObject({
      state: "completed",
      settings: {
        active_provider_profile: "openrouter",
        provider_activation_revision: 4,
      },
    });
    expect(mockPreferences.provider_activation_revision).toBe(4);

    const legacyEvents = await readAuditEvents(context, "credits.entitlement_provider_activation");
    expect(legacyEvents.at(-1)?.details).toMatchObject({
      operation_id: "operation-legacy",
      captured_revision: null,
      current_revision: 4,
      resulting_revision: 4,
      decision: "skipped_missing_revision",
    });

    mockPreferences = {
      ...mockPreferences,
      active_provider_profile: "braindrive-models",
      provider_activation_revision: 5,
      braindrive_models_entitlement: {
        ...mockPreferences.braindrive_models_entitlement,
        provider_activation_revision_at_start: 4,
      },
    };
    const replayResponse = await context.app.inject({
      method: "GET",
      url: "/credits/entitlements/status",
      headers: localOwnerAdminHeaders(),
    });
    expect(replayResponse.statusCode).toBe(200);
    expect(parseJson(replayResponse.body)).toMatchObject({
      settings: {
        active_provider_profile: "braindrive-models",
        provider_activation_revision: 5,
      },
    });
    expect(mockPreferences.provider_activation_revision).toBe(5);

    const replayEvents = await readAuditEvents(context, "credits.entitlement_provider_activation");
    expect(replayEvents.at(-1)?.details.decision).toBe("already_applied");
  });

  it.each(["network", "malformed"] as const)(
    "keeps provider intent unchanged for a %s hosted claim failure",
    async (failureMode) => {
      context = await createTestServer({
        authMode: "local-owner",
        adapterConfig: providerActivationAdapterConfig(),
      });
      mockPreferences = {
        ...mockPreferences,
        active_provider_profile: "ollama",
        provider_activation_revision: 8,
        provider_credentials: {
          "braindrive-models": {
            mode: "secret_ref",
            secret_ref: "provider/ai-gateway/api_key",
            required: true,
          },
        },
        braindrive_models_key: {
          install_public_id: "install-failure",
          masked_key: "sk-...lure",
          status: "ready",
          checkout_pending: false,
        },
      };
      await writeVaultSecret("provider/ai-gateway/api_key", "sk-hosted-failure-key");
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string | URL) => {
          const requestUrl = String(url);
          if (requestUrl.endsWith("/credits/status")) {
            return new Response(JSON.stringify({ remaining_usd: 0, total_purchased_usd: 0 }), {
              status: 200,
              headers: { "content-type": "application/json" },
            });
          }
          if (requestUrl.endsWith("/credits/entitlements/claim")) {
            if (failureMode === "network") {
              throw new Error("upstream network detail");
            }
            return new Response(JSON.stringify({ status: "completed", applied_cents: 500 }), {
              status: 200,
              headers: { "content-type": "application/json" },
            });
          }
          return new Response("not found", { status: 404 });
        })
      );

      const response = await context.app.inject({
        method: "POST",
        url: "/credits/entitlements/claim",
        headers: localOwnerAdminHeaders(),
        payload: { email: "failure@example.com" },
      });

      expect(response.statusCode).toBe(503);
      expect(parseJson<{ code: string }>(response.body).code).toBe("campaign_unavailable");
      expect(response.body).not.toContain("upstream network detail");
      expect(mockPreferences.active_provider_profile).toBe("ollama");
      expect(mockPreferences.provider_activation_revision).toBe(8);
    }
  );

  it("persists memory backup settings and returns a safe payload", async () => {
    context = await createTestServer({ authMode: "local-owner" });

    const response = await context.app.inject({
      method: "PUT",
      url: "/settings/memory-backup",
      headers: localOwnerAdminHeaders(),
      payload: {
        repository_url: "https://github.com/BrainDriveAI/braindrive-memory.git",
        frequency: "manual",
        git_token: "ghp_test",
      },
    });

    expect(response.statusCode).toBe(200);
    const body = parseJson<{
      memory_backup: {
        repository_url: string;
        frequency: string;
        token_configured: boolean;
        last_result: string;
        last_error: string | null;
      } | null;
    }>(response.body);
    expect(body.memory_backup).toMatchObject({
      repository_url: "https://github.com/BrainDriveAI/braindrive-memory.git",
      frequency: "manual",
      token_configured: true,
      last_result: "never",
      last_error: null,
    });
    expect(response.body.includes("ghp_test")).toBe(false);
    expect(response.body.includes("token_secret_ref")).toBe(false);

    expect(mockPreferences.memory_backup).toMatchObject({
      repository_url: "https://github.com/BrainDriveAI/braindrive-memory.git",
      frequency: "manual",
      token_secret_ref: "backup/git/token",
    });
  });

  it("requires token for first-time memory backup setup", async () => {
    context = await createTestServer({ authMode: "local-owner" });

    const response = await context.app.inject({
      method: "PUT",
      url: "/settings/memory-backup",
      headers: localOwnerAdminHeaders(),
      payload: {
        repository_url: "https://github.com/BrainDriveAI/braindrive-memory.git",
        frequency: "manual",
      },
    });

    expect(response.statusCode).toBe(400);
    expect(parseJson<{ error: string }>(response.body).error).toBe("Invalid request");
  });

  it("rejects unsupported memory backup repository URL formats", async () => {
    context = await createTestServer({ authMode: "local-owner" });
    mockPreferences = {
      ...mockPreferences,
      memory_backup: {
        repository_url: "https://github.com/BrainDriveAI/braindrive-memory.git",
        frequency: "manual",
        token_secret_ref: "backup/git/token",
      },
    };

    const sshResponse = await context.app.inject({
      method: "PUT",
      url: "/settings/memory-backup",
      headers: localOwnerAdminHeaders(),
      payload: {
        repository_url: "ssh://github.com/BrainDriveAI/braindrive-memory.git",
        frequency: "manual",
      },
    });
    expect(sshResponse.statusCode).toBe(400);
    expect(parseJson<{ error: string }>(sshResponse.body).error).toBe("Invalid request");

    const credentialsResponse = await context.app.inject({
      method: "PUT",
      url: "/settings/memory-backup",
      headers: localOwnerAdminHeaders(),
      payload: {
        repository_url: "https://user:pass@github.com/BrainDriveAI/braindrive-memory.git",
        frequency: "manual",
      },
    });
    expect(credentialsResponse.statusCode).toBe(400);
    expect(parseJson<{ error: string }>(credentialsResponse.body).error).toBe("Invalid request");
  });

  it("allows memory backup updates without token after initial setup", async () => {
    context = await createTestServer({ authMode: "local-owner" });
    mockPreferences = {
      ...mockPreferences,
      memory_backup: {
        repository_url: "https://github.com/BrainDriveAI/braindrive-memory.git",
        frequency: "manual",
        token_secret_ref: "backup/git/token",
      },
    };

    const response = await context.app.inject({
      method: "PUT",
      url: "/settings/memory-backup",
      headers: localOwnerAdminHeaders(),
      payload: {
        repository_url: "https://github.com/BrainDriveAI/braindrive-memory.git",
        frequency: "daily",
      },
    });

    expect(response.statusCode).toBe(200);
    expect(mockPreferences.memory_backup).toMatchObject({
      repository_url: "https://github.com/BrainDriveAI/braindrive-memory.git",
      frequency: "daily",
      token_secret_ref: "backup/git/token",
    });
  });

  it("rejects unauthenticated manual memory backup saves", async () => {
    context = await createTestServer();

    const response = await context.app.inject({
      method: "POST",
      url: "/settings/memory-backup/save",
      payload: {},
    });

    expect(response.statusCode).toBe(401);
    expect(parseJson<{ error: string }>(response.body).error).toBe("Unauthorized");
  });

  it("runs manual memory backup save and returns refreshed settings", async () => {
    context = await createTestServer({ authMode: "local-owner" });
    mockPreferences = {
      ...mockPreferences,
      memory_backup: {
        repository_url: "https://github.com/BrainDriveAI/braindrive-memory.git",
        frequency: "manual",
        token_secret_ref: "backup/git/token",
      },
    };

    const response = await context.app.inject({
      method: "POST",
      url: "/settings/memory-backup/save",
      headers: localOwnerAdminHeaders(),
      payload: {},
    });

    expect(response.statusCode).toBe(200);
    const body = parseJson<{
      result: { result: string; saved_at?: string };
      settings: { memory_backup: { last_result: string; last_save_at?: string; last_error: string | null } | null };
    }>(response.body);
    expect(body.result.result).toBe("success");
    expect(body.settings.memory_backup?.last_result).toBe("success");
    expect(body.settings.memory_backup?.last_save_at).toBe("2026-04-07T12:00:01.000Z");
    expect(body.settings.memory_backup?.last_error).toBeNull();
    expect(runMemoryBackupMock).toHaveBeenCalledTimes(1);
  });

  it("passes explicit remote replacement choice to manual memory backup save", async () => {
    context = await createTestServer({ authMode: "local-owner" });
    mockPreferences = {
      ...mockPreferences,
      memory_backup: {
        repository_url: "https://github.com/BrainDriveAI/braindrive-memory.git",
        frequency: "manual",
        token_secret_ref: "backup/git/token",
      },
    };

    const response = await context.app.inject({
      method: "POST",
      url: "/settings/memory-backup/save",
      headers: localOwnerAdminHeaders(),
      payload: { on_remote_conflict: "replace_remote" },
    });

    expect(response.statusCode).toBe(200);
    expect(runMemoryBackupMock).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ memory_backup: expect.any(Object) }),
      { onRemoteConflict: "replace_remote" }
    );
  });

  it("restores memory backup and returns restore summary", async () => {
    context = await createTestServer({ authMode: "local-owner" });
    mockPreferences = {
      ...mockPreferences,
      memory_backup: {
        repository_url: "https://github.com/BrainDriveAI/braindrive-memory.git",
        frequency: "manual",
        token_secret_ref: "backup/git/token",
      },
    };

    const response = await context.app.inject({
      method: "POST",
      url: "/settings/memory-backup/restore",
      headers: localOwnerAdminHeaders(),
      payload: {},
    });

    expect(response.statusCode).toBe(200);
    const body = parseJson<{
      result: { commit: string; source_branch: string };
      settings: { memory_backup: object | null };
      logout_required: boolean;
    }>(response.body);
    expect(body.result.commit).toBe("abc123def456");
    expect(body.result.source_branch).toBe("braindrive-memory-backup");
    expect(body.settings.memory_backup).not.toBeNull();
    expect(body.logout_required).toBe(false);
    expect(restoreMemoryBackupMock).toHaveBeenCalledTimes(1);
  });

  it("forces logout after memory backup restore in local auth mode", async () => {
    context = await createTestServer();
    mockPreferences = {
      ...mockPreferences,
      memory_backup: {
        repository_url: "https://github.com/BrainDriveAI/braindrive-memory.git",
        frequency: "manual",
        token_secret_ref: "backup/git/token",
      },
    };

    const signupResponse = await context.app.inject({
      method: "POST",
      url: "/auth/signup",
      payload: {
        identifier: "owner",
        password: "password123",
      },
    });
    expect(signupResponse.statusCode).toBe(201);
    const tokenPayload = parseJson<{ access_token: string }>(signupResponse.body);

    const response = await context.app.inject({
      method: "POST",
      url: "/settings/memory-backup/restore",
      headers: {
        authorization: `Bearer ${tokenPayload.access_token}`,
      },
      payload: {},
    });

    expect(response.statusCode).toBe(200);
    const body = parseJson<{ logout_required: boolean }>(response.body);
    expect(body.logout_required).toBe(true);
    const setCookieHeader = response.headers["set-cookie"];
    expect(typeof setCookieHeader === "string" ? setCookieHeader : "").toContain("Max-Age=0");

    const oldSession = await context.app.inject({
      method: "GET",
      url: "/session",
      headers: { authorization: `Bearer ${tokenPayload.access_token}` },
    });
    expect(oldSession.statusCode).toBe(401);
    const signIn = await context.app.inject({
      method: "POST",
      url: "/auth/login",
      payload: { identifier: "owner", password: "password123" },
    });
    expect(signIn.statusCode).toBe(200);
  });

  it("round-trips memory backup save then restore through the settings API", async () => {
    context = await createTestServer({ authMode: "local-owner" });
    mockPreferences = {
      ...mockPreferences,
      memory_backup: {
        repository_url: "https://github.com/BrainDriveAI/braindrive-memory.git",
        frequency: "manual",
        token_secret_ref: "backup/git/token",
      },
    };

    const memoryRoot = path.join(context.tempRoot, "memory");
    await mkdir(path.join(memoryRoot, "documents"), { recursive: true });
    const notePath = path.join(memoryRoot, "documents", "backup-roundtrip.md");
    await writeFile(notePath, "before-backup\n", "utf8");

    let snapshot = "";
    runMemoryBackupMock.mockImplementationOnce(async (rootArg: string) => {
      snapshot = await readFile(path.join(rootArg, "documents", "backup-roundtrip.md"), "utf8");
      return {
        attempted_at: "2026-04-07T12:00:00.000Z",
        saved_at: "2026-04-07T12:00:01.000Z",
        result: "success" as const,
      };
    });
    restoreMemoryBackupMock.mockImplementationOnce(async (rootArg: string) => {
      await writeFile(path.join(rootArg, "documents", "backup-roundtrip.md"), snapshot, "utf8");
      return {
        attempted_at: "2026-04-07T12:10:00.000Z",
        restored_at: "2026-04-07T12:10:03.000Z",
        commit: "abc123def456",
        source_branch: "braindrive-memory-backup",
        warnings: [],
      };
    });

    const saveResponse = await context.app.inject({
      method: "POST",
      url: "/settings/memory-backup/save",
      headers: localOwnerAdminHeaders(),
      payload: {},
    });
    expect(saveResponse.statusCode).toBe(200);

    await writeFile(notePath, "after-mutation\n", "utf8");

    const restoreResponse = await context.app.inject({
      method: "POST",
      url: "/settings/memory-backup/restore",
      headers: localOwnerAdminHeaders(),
      payload: {},
    });
    expect(restoreResponse.statusCode).toBe(200);

    const restored = await readFile(notePath, "utf8");
    expect(restored).toBe("before-backup\n");
  });

  it("exports and imports migration archives through the gateway API", async () => {
    context = await createTestServer();

    const memoryRoot = path.join(context.tempRoot, "memory");
    const secretsRoot = path.join(context.tempRoot, "secrets");
    await writeFile(path.join(memoryRoot, "documents", "migration-note.md"), "original\n", "utf8").catch(async () => {
      await mkdir(path.join(memoryRoot, "documents"), { recursive: true });
      await writeFile(path.join(memoryRoot, "documents", "migration-note.md"), "original\n", "utf8");
    });

    const signupResponse = await context.app.inject({
      method: "POST",
      url: "/auth/signup",
      payload: {
        identifier: "owner",
        password: "password123",
      },
    });
    expect(signupResponse.statusCode).toBe(201);
    const tokenPayload = parseJson<{ access_token: string }>(signupResponse.body);

    const exportResponse = await context.app.inject({
      method: "GET",
      url: "/export",
      headers: {
        authorization: `Bearer ${tokenPayload.access_token}`,
      },
    });
    expect(exportResponse.statusCode).toBe(200);
    expect(exportResponse.headers["content-type"]).toContain("application/gzip");

    const existingNote = path.join(memoryRoot, "documents", "migration-note.md");
    const newNote = path.join(memoryRoot, "documents", "saturday-prep.md");
    await writeFile(existingNote, "newer revision\n");
    await writeFile(newNote, "Pack the blue folder on Saturday.\n");
    const ownerHeaders = { authorization: `Bearer ${tokenPayload.access_token}` };
    const importArchive = (url: string, payload: Buffer, headers = ownerHeaders) => context!.app.inject({
      method: "POST", url, headers: { ...headers, "content-type": "application/gzip" }, payload,
    });
    const importPath = "/migration/import?confirm=replace-memory";
    const recoveryPath = "/migration/recovery";
    expect((await importArchive("/migration/import", exportResponse.rawPayload)).statusCode).toBe(400);
    expect((await importArchive(importPath, Buffer.from("not a gzip archive"))).statusCode).toBe(400);
    expect((await context.app.inject({ method: "GET", url: recoveryPath, headers: ownerHeaders })).json()).toEqual({ available: false });
    expect(await readFile(existingNote, "utf8")).toBe("newer revision\n");
    expect(await readFile(newNote, "utf8")).toBe("Pack the blue folder on Saturday.\n");

    const importResponse = await importArchive(importPath, exportResponse.rawPayload);
    expect(importResponse.statusCode).toBe(201);
    const imported = parseJson<{
      restored: { memory: boolean; secrets: boolean };
      source_format: string;
      settings: { approval_mode: string };
      logout_required: boolean;
    }>(importResponse.body);
    expect(imported.restored.memory).toBe(true);
    expect(imported.source_format).toBe("migration-v1");
    expect(imported.settings.approval_mode).toBe("ask-on-write");
    expect(imported.logout_required).toBe(true);
    const importSetCookie = importResponse.headers["set-cookie"];
    expect(typeof importSetCookie === "string" ? importSetCookie : "").toContain("Max-Age=0");

    const restoredFile = await readFile(path.join(memoryRoot, "documents", "migration-note.md"), "utf8");
    expect(restoredFile).toBe("original\n");
    await expect(readFile(newNote, "utf8")).rejects.toMatchObject({ code: "ENOENT" });

    const restoredVault = await readFile(path.join(secretsRoot, "vault.json"), "utf8");
    expect(restoredVault).toContain("auth/jwt/signing_key");

    expect((await context.app.inject({ method: "GET", url: recoveryPath + "/download" })).statusCode).toBe(401);
    const login = await context.app.inject({
      method: "POST", url: "/auth/login",
      payload: { identifier: "owner", password: "password123" },
    });
    expect(login.statusCode).toBe(200);
    const freshHeaders = { authorization: `Bearer ${login.json().access_token}` };
    const status = await context.app.inject({ method: "GET", url: recoveryPath, headers: freshHeaders });
    expect(status.json()).toEqual({ available: true });
    const recovery = await context.app.inject({ method: "GET", url: recoveryPath + "/download", headers: freshHeaders });
    expect(recovery.statusCode).toBe(200);
    expect(recovery.headers["content-disposition"]).toMatch(/attachment; filename="memory-before-import-/u);
    const reapplied = await importArchive(importPath, recovery.rawPayload, freshHeaders);
    expect(reapplied.statusCode).toBe(201);
    expect(reapplied.json().restored).toEqual({ memory: true, secrets: false });
    expect(await readFile(existingNote, "utf8")).toBe("newer revision\n");
    expect(await readFile(newNote, "utf8")).toBe("Pack the blue folder on Saturday.\n");
  });
});
