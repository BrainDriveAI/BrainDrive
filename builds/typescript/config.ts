import path from "node:path";
import { lstat, mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { z } from "zod";

import type {
  AdapterConfig,
  InstallLocation,
  InstallMode,
  Preferences,
  RuntimeConfig
} from "./contracts.js";
import { initializeMemoryLayout } from "./memory/init.js";
import { writeMemoryFileAtomically } from "./memory/expert-setup.js";
import { recordWorkFileChange, WorkFileHistoryError } from "./memory/work-file-history.js";
import { commitMemoryPathWithNewFiles } from "./git.js";
import { ToolExecutionFailure } from "./tool-error.js";
import { auditLog } from "./logger.js";
import { formatCalendarDate } from "./calendar-date.js";

const runtimeConfigSchema = z.object({
  memory_root: z.string().min(1),
  provider_adapter: z.string().min(1),
  conversation_store: z.literal("markdown").optional(),
  auth_mode: z.enum(["local-owner", "local", "managed"]),
  install_mode: z.string().optional(),
  tool_sources: z.array(z.string()),
  default_always_send_tools: z.array(z.string().min(1).max(128)).max(256).optional(),
  bind_address: z.string().min(1).optional(),
  safety_iteration_limit: z.number().int().positive().optional(),
  port: z.number().int().positive().optional(),
});

const adapterProfileSchema = z.object({
  base_url: z.string().url(),
  model: z.string().trim(),
  api_key_env: z.string().min(1),
  provider_id: z.string().min(1).optional(),
  model_context_limits: z.record(z.string().min(1), z.number().int().positive()).optional(),
});

const adapterConfigSchema = z
  .object({
    base_url: z.string().url().optional(),
    model: z.string().min(1).optional(),
    api_key_env: z.string().min(1).optional(),
    provider_id: z.string().min(1).optional(),
    model_context_limits: z.record(z.string().min(1), z.number().int().positive()).optional(),
    provider_profiles: z.record(z.string(), adapterProfileSchema).optional(),
    default_provider_profile: z.string().min(1).optional(),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.provider_profiles) {
      const profileNames = Object.keys(value.provider_profiles);
      if (profileNames.length === 0) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          message: "provider_profiles must include at least one profile",
        });
      }

      if (!value.default_provider_profile || !value.provider_profiles[value.default_provider_profile]) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          message: "default_provider_profile must match a key in provider_profiles",
        });
      }
    }

    const hasTopLevelAdapterFields = Boolean(value.base_url && value.model && value.api_key_env);
    if (!hasTopLevelAdapterFields && !value.provider_profiles) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "adapter config requires base_url, model, and api_key_env",
      });
    }
  })
  .transform((value): AdapterConfig => {
    if (value.base_url && value.model && value.api_key_env) {
      return {
        base_url: value.base_url,
        model: value.model,
        api_key_env: value.api_key_env,
        ...(value.provider_id ? { provider_id: value.provider_id } : {}),
        ...(value.provider_profiles ? { provider_profiles: value.provider_profiles } : {}),
        ...(value.default_provider_profile ? { default_provider_profile: value.default_provider_profile } : {}),
      };
    }

    if (!value.provider_profiles || !value.default_provider_profile) {
      throw new Error("Adapter profile configuration is missing a default provider profile");
    }

    const defaultProfile = value.provider_profiles[value.default_provider_profile];
    if (!defaultProfile) {
      throw new Error("Adapter profile configuration is missing the default provider profile entry");
    }

    return {
      ...defaultProfile,
      provider_profiles: value.provider_profiles,
      default_provider_profile: value.default_provider_profile,
    };
  });

const secretResolutionSchema = z
  .object({
    on_missing: z.enum(["fail_closed", "prompt_once"]).default("fail_closed"),
  })
  .strict();

const plainProviderCredentialSchema = z
  .object({
    mode: z.literal("plain"),
    required: z.boolean().optional(),
  })
  .strict();

const secretRefProviderCredentialSchema = z
  .object({
    mode: z.literal("secret_ref"),
    secret_ref: z.string().min(1),
    env_ref: z.string().min(1).optional(),
    required: z.boolean().optional(),
  })
  .strict();

const providerCredentialSchema = z.discriminatedUnion("mode", [
  plainProviderCredentialSchema,
  secretRefProviderCredentialSchema,
]);

const memoryBackupFrequencySchema = z.enum(["manual", "after_changes", "hourly", "daily"]);

const memoryBackupResultSchema = z.enum(["never", "success", "failed"]);

const memoryBackupPreferenceSchema = z
  .object({
    repository_url: z
      .string()
      .trim()
      .url()
      .superRefine((value, context) => {
        if (looksLikeSshRepositoryUrl(value)) {
          context.addIssue({
            code: z.ZodIssueCode.custom,
            message: "memory_backup.repository_url must use https:// (SSH URLs are not supported)",
          });
          return;
        }

        const parsed = tryParseUrl(value);
        if (!parsed) {
          context.addIssue({
            code: z.ZodIssueCode.custom,
            message: "memory_backup.repository_url must be a valid URL",
          });
          return;
        }

        if (parsed.protocol !== "https:") {
          context.addIssue({
            code: z.ZodIssueCode.custom,
            message: "memory_backup.repository_url must use https://",
          });
        }

        if (parsed.username || parsed.password) {
          context.addIssue({
            code: z.ZodIssueCode.custom,
            message: "memory_backup.repository_url cannot include embedded credentials",
          });
        }
      }),
    frequency: memoryBackupFrequencySchema,
    token_secret_ref: z.string().trim().min(1),
    last_save_at: z.string().datetime({ offset: true }).optional(),
    last_attempt_at: z.string().datetime({ offset: true }).optional(),
    last_result: memoryBackupResultSchema.optional(),
    last_error: z.string().optional().nullable(),
  })
  .strict();

const DEFAULT_PROMPT_AUDIT_PREFERENCE = {
  enabled: false,
  detail: "standard" as const,
  retention_days: 14,
  max_file_bytes: 5 * 1024 * 1024,
  include_provider_payload: true,
  include_provider_response: true,
  include_source_snapshots: true,
};

const promptAuditPreferenceSchema = z
  .object({
    enabled: z.boolean().default(DEFAULT_PROMPT_AUDIT_PREFERENCE.enabled),
    detail: z.enum(["minimal", "standard", "verbose"]).default(DEFAULT_PROMPT_AUDIT_PREFERENCE.detail),
    retention_days: z.number().int().positive().max(3650).default(DEFAULT_PROMPT_AUDIT_PREFERENCE.retention_days),
    max_file_bytes: z.number().int().positive().default(DEFAULT_PROMPT_AUDIT_PREFERENCE.max_file_bytes),
    include_provider_payload: z.boolean().default(DEFAULT_PROMPT_AUDIT_PREFERENCE.include_provider_payload),
    include_provider_response: z.boolean().default(DEFAULT_PROMPT_AUDIT_PREFERENCE.include_provider_response),
    include_source_snapshots: z.boolean().default(DEFAULT_PROMPT_AUDIT_PREFERENCE.include_source_snapshots),
  })
  .strict();

const brainDriveModelsKeyPreferenceSchema = z
  .object({
    install_public_id: z.string().trim().min(1).optional(),
    key_id: z.string().trim().min(1).optional(),
    key_hash: z.string().trim().min(1).optional(),
    masked_key: z.string().trim().min(1).optional(),
    status: z
      .enum([
        "provisioned",
        "ready",
        "checkout_pending",
        "zero_balance",
        "repair_required",
        "provision_failed",
        "vault_write_failed",
      ])
      .optional(),
    checkout_pending: z.boolean().optional(),
    provisioned_at: z.string().datetime({ offset: true }).optional(),
    expires_unfunded_at: z.string().datetime({ offset: true }).optional(),
    last_attempt_at: z.string().datetime({ offset: true }).optional(),
    last_error: z.string().optional().nullable(),
    purchase_email_total_usd: z.number().nonnegative().optional(),
    purchase_email_balance_usd: z.number().nonnegative().optional(),
    purchase_email_sent_at: z.string().datetime({ offset: true }).optional(),
  })
  .strict();

const providerActivationRevisionSchema = z.number().int().nonnegative();

const brainDriveModelsEntitlementPreferenceSchema = z
  .object({
    operation_id: z.string().trim().min(1).max(128).optional(),
    status: z.enum(["pending", "completed", "partial_success"]).optional(),
    applied_cents: z.number().int().nonnegative().optional(),
    provider_activation_revision_at_start: providerActivationRevisionSchema.optional(),
    last_attempt_at: z.string().datetime({ offset: true }).optional(),
    last_error: z.string().optional().nullable(),
  })
  .strict();

const PREFERENCE_TOP_LEVEL_KEYS = new Set([
  "default_model",
  "approval_mode",
  "active_provider_profile",
  "provider_activation_revision",
  "provider_credentials",
  "provider_base_urls",
  "provider_default_models",
  "provider_model_context_limits",
  "secret_resolution",
  "memory_backup",
  "prompt_audit",
  "always_send_tools",
  "braindrive_models_key",
  "braindrive_models_entitlement",
]);

const preferencesSchema = z
  .object({
    default_model: z.string().min(1),
    approval_mode: z.enum(["ask-on-write", "auto-approve"]),
    active_provider_profile: z.string().min(1).optional(),
    provider_activation_revision: providerActivationRevisionSchema.optional(),
    provider_credentials: z.record(z.string(), providerCredentialSchema).optional(),
    provider_base_urls: z.record(z.string(), z.string().url()).optional(),
    provider_default_models: z.record(z.string(), z.string().min(1)).optional(),
    provider_model_context_limits: z.record(z.string(), z.number().int().positive()).optional(),
    secret_resolution: secretResolutionSchema.optional(),
    memory_backup: memoryBackupPreferenceSchema.optional(),
    prompt_audit: promptAuditPreferenceSchema.optional(),
    always_send_tools: z.array(z.string().min(1).max(128)).max(256).optional(),
    braindrive_models_key: brainDriveModelsKeyPreferenceSchema.optional(),
    braindrive_models_entitlement: brainDriveModelsEntitlementPreferenceSchema.optional(),
  })
  .strip()
  .superRefine((value, context) => {
    const forbiddenFieldPaths = findForbiddenSecretFieldPaths(value);
    for (const fieldPath of forbiddenFieldPaths) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Forbidden secret-by-value field in preferences: ${fieldPath}`,
      });
    }
  })
  .transform((value): Preferences => ({
    ...value,
    secret_resolution: value.secret_resolution ?? { on_missing: "fail_closed" },
    prompt_audit: value.prompt_audit ?? DEFAULT_PROMPT_AUDIT_PREFERENCE,
  }));

export async function loadRuntimeConfig(rootDir: string): Promise<RuntimeConfig> {
  const runtimePath = path.join(rootDir, "config.json");
  const raw = await readFile(runtimePath, "utf8");
  const parsed = runtimeConfigSchema.parse(JSON.parse(raw));
  const memoryRootOverride = process.env.PAA_MEMORY_ROOT?.trim();
  const resolvedMemoryRoot = memoryRootOverride && memoryRootOverride.length > 0 ? memoryRootOverride : parsed.memory_root;
  const installModeFromEnv = normalizeInstallMode(process.env.BRAINDRIVE_INSTALL_MODE);
  const resolvedInstallMode =
    installModeFromEnv !== "unknown" ? installModeFromEnv : normalizeInstallMode(parsed.install_mode);

  const authModeOverride = process.env.PAA_AUTH_MODE?.trim();
  const resolvedAuthMode =
    authModeOverride && ["local-owner", "local", "managed"].includes(authModeOverride)
      ? (authModeOverride as "local-owner" | "local" | "managed")
      : parsed.auth_mode;
  const bindAddressOverride = process.env.BRAINDRIVE_BIND_ADDRESS?.trim();
  const portOverride = parsePositivePort(process.env.BRAINDRIVE_PORT);

  return {
    ...parsed,
    auth_mode: resolvedAuthMode,
    conversation_store: parsed.conversation_store ?? "markdown",
    install_mode: resolvedInstallMode,
    memory_root: path.resolve(rootDir, resolvedMemoryRoot),
    bind_address: bindAddressOverride && bindAddressOverride.length > 0 ? bindAddressOverride : parsed.bind_address ?? "127.0.0.1",
    port: portOverride ?? parsed.port ?? 8787,
  };
}

export async function ensureSystemAppConfig(
  memoryRoot: string,
  installMode: InstallMode,
  installLocation: InstallLocation
): Promise<{
  path: string;
  backupPath: string;
  installMode: InstallMode;
  installLocation: InstallLocation;
  updated: boolean;
}> {
  const configDir = path.join(memoryRoot, "system", "config");
  const appConfigPath = path.join(configDir, "app-config.json");
  const backupPath = path.join(configDir, "app-config.bak.json");
  await mkdir(configDir, { recursive: true });

  let raw = "";
  let document: Record<string, unknown> = {};
  let hasExistingConfig = false;
  try {
    raw = await readFile(appConfigPath, "utf8");
    hasExistingConfig = true;
    document = parseObjectOrDefault(raw);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw error;
    }
  }

  let updated = false;
  const systemSection = getOrCreateObject(document, "system");
  const existingInstallMode = normalizeInstallMode(systemSection.install_mode);
  const nextInstallMode = installMode === "unknown" ? existingInstallMode : installMode;
  if (!Object.prototype.hasOwnProperty.call(systemSection, "install_mode") || systemSection.install_mode !== nextInstallMode) {
    systemSection.install_mode = nextInstallMode;
    updated = true;
  }

  const existingInstallLocation = normalizeInstallLocation(systemSection.install_location);
  const nextInstallLocation = installLocation === "unknown" ? existingInstallLocation : installLocation;
  if (
    !Object.prototype.hasOwnProperty.call(systemSection, "install_location") ||
    systemSection.install_location !== nextInstallLocation
  ) {
    systemSection.install_location = nextInstallLocation;
    updated = true;
  }

  if (!hasExistingConfig || updated) {
    if (hasExistingConfig && raw.trim().length > 0) {
      await writeFile(backupPath, raw.endsWith("\n") ? raw : `${raw}\n`, "utf8");
    }
    await writeFile(appConfigPath, `${JSON.stringify(document, null, 2)}\n`, "utf8");
  }

  return {
    path: appConfigPath,
    backupPath,
    installMode: normalizeInstallMode(systemSection.install_mode),
    installLocation: normalizeInstallLocation(systemSection.install_location),
    updated: !hasExistingConfig || updated,
  };
}

export async function loadAdapterConfig(rootDir: string, adapterName: string): Promise<AdapterConfig> {
  const adapterPath = path.join(rootDir, "adapters", `${adapterName}.json`);
  let raw: string;

  try {
    raw = await readFile(adapterPath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new Error(`Unsupported provider adapter: ${adapterName}`);
    }

    throw error;
  }

  const config = adapterConfigSchema.parse(JSON.parse(raw));
  return applyManagedApiBaseOverride(applyAdapterEnvironmentOverrides(config));
}

function applyManagedApiBaseOverride(config: AdapterConfig): AdapterConfig {
  const managedApiBase = process.env.BD_MANAGED_API_BASE?.replace(/\/+$/, "");
  if (!managedApiBase || !config.provider_profiles?.["braindrive-models"]) {
    return config;
  }
  const profiles = { ...config.provider_profiles };
  profiles["braindrive-models"] = {
    ...profiles["braindrive-models"],
    base_url: `${managedApiBase}/credits/v1`,
  };
  return { ...config, provider_profiles: profiles };
}

function applyAdapterEnvironmentOverrides(config: AdapterConfig): AdapterConfig {
  if (!config.provider_profiles) {
    return config;
  }

  const profiles = { ...config.provider_profiles };
  let changed = false;

  for (const [id, profile] of Object.entries(profiles)) {
    const envKey = `${(profile.provider_id ?? id).toUpperCase()}_BASE_URL`;
    const envValue = process.env[envKey]?.trim();
    if (envValue) {
      profiles[id] = { ...profile, base_url: envValue };
      changed = true;
    }
  }

  return changed ? { ...config, provider_profiles: profiles } : config;
}

export async function ensureMemoryLayout(rootDir: string, memoryRoot: string): Promise<void> {
  const summary = await initializeMemoryLayout(rootDir, memoryRoot, {
    seedStarterSkills: false,
  });
  auditLog("memory.init", {
    memory_root: memoryRoot,
    profile: summary.profile,
    starter_pack_dir: summary.starter_pack_dir,
    created_count: summary.created.length,
    updated_count: summary.updated.length,
    skipped_count: summary.skipped.length,
    warnings_count: summary.warnings.length,
    seeded_projects_count: summary.seeded_projects.length,
    seeded_skills_count: summary.seeded_skills.length,
  });
}

export async function loadPreferences(memoryRoot: string): Promise<Preferences> {
  const preferencesPath = resolvePreferencesPath(memoryRoot);
  const raw = await readFile(preferencesPath, "utf8");
  const document = JSON.parse(raw) as unknown;
  const unknownKeys = findUnknownPreferenceKeys(document);
  const parsed = preferencesSchema.parse(document);
  if (unknownKeys.length > 0) {
    auditLog("preferences.unknown_keys_ignored", {
      path: preferencesPath,
      keys: unknownKeys,
    });
    try {
      await writeFile(preferencesPath, `${JSON.stringify(parsed, null, 2)}\n`, "utf8");
      auditLog("preferences.unknown_keys_pruned", {
        path: preferencesPath,
        keys: unknownKeys,
      });
    } catch (error) {
      auditLog("preferences.unknown_keys_prune_failed", {
        path: preferencesPath,
        keys: unknownKeys,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return parsed;
}

export const MODEL_PREFERENCES_PATH = "preferences/default.json";

export function parseSavedPreferences(text: string): Preferences {
  return preferencesSchema.parse(JSON.parse(text));
}

export async function readPreferencesSnapshot(memoryRoot: string) {
  const raw = await readFile(resolvePreferencesPath(memoryRoot), "utf8");
  return { raw, preferences: parseSavedPreferences(raw) };
}

const pendingPreferenceWrites = new Map<string, Promise<void>>();

export async function savePreferences(
  memoryRoot: string,
  preferences: Preferences,
  history?: { expected: string; message: string },
): Promise<void> {
  const preferencesPath = resolvePreferencesPath(memoryRoot);
  const validated = preferencesSchema.parse(preferences);
  const bytes = Buffer.from(`${JSON.stringify(validated, null, 2)}\n`, "utf8");
  const pending = (pendingPreferenceWrites.get(preferencesPath) ?? Promise.resolve()).catch(() => {}).then(async () => {
    if (!history) {
      await writeMemoryFileAtomically(preferencesPath, bytes);
      return;
    }
    const before = await readFile(preferencesPath);
    if (before.toString("utf8") !== history.expected) {
      throw new ToolExecutionFailure("invalid_input", "Settings changed. Review the current Settings and try again.");
    }
    parseSavedPreferences(history.expected);
    if (findUnknownPreferenceKeys(JSON.parse(history.expected)).length) {
      throw new ToolExecutionFailure("invalid_input", "Settings contain unsupported fields. Reload Settings before saving.");
    }
    const details = await lstat(preferencesPath);
    const expectedParent = path.join(await realpath(memoryRoot), path.dirname(MODEL_PREFERENCES_PATH));
    if (!details.isFile() || details.nlink !== 1 || await realpath(path.dirname(preferencesPath)) !== expectedParent) {
      throw new ToolExecutionFailure("invalid_input", "Settings must be a regular Memory file.");
    }
    // Checkpoint older installations which have live settings ahead of their history.
    try {
      await commitMemoryPathWithNewFiles(memoryRoot, "Record previous model settings", MODEL_PREFERENCES_PATH);
    } catch {
      throw new WorkFileHistoryError("Settings history could not be saved. Try again.");
    }
    if (before.equals(bytes)) return;
    await writeMemoryFileAtomically(preferencesPath, bytes, { mode: details.mode & 0o777 });
    await recordWorkFileChange(memoryRoot, preferencesPath, before, bytes, history.message, details);
  });
  pendingPreferenceWrites.set(preferencesPath, pending);
  try {
    await pending;
  } finally {
    if (pendingPreferenceWrites.get(preferencesPath) === pending) pendingPreferenceWrites.delete(preferencesPath);
  }
}

export function buildBootstrapPrompt(today = formatCalendarDate(), deferredReader?: string): string {
  const entry = deferredReader
    ? [
        `This page's instruction reader is deferred. On each new user message, first call tool_discover with ${JSON.stringify({ name: deferredReader })}, then call ${deferredReader} for root AGENT.md, current instructions and skill inventory.`,
        "Never rely on earlier turns for these. If the read fails, tell the owner. Load other missing tools by exact name before calling them.",
      ]
    : [
        "For each new user message on an Expert page, call memory_read_expert_context first, including on follow-ups. Read root AGENT.md and this turn's instructions and skill inventory. Never rely on earlier turns for these. If the read fails, tell the owner.",
        "For any missing tool, load it with tool_discover using its exact name, then call it in this turn. Use memory_read for root AGENT.md when no scoped context tool offers it.",
      ];
  return [
    `Today's date is ${today}.`,
    ...entry,
    "Owner overlays do not override safety, Preservation Rules, authorization, secret handling, runtime validation, or explicit owner data.",
    "",
  ].join("\n");
}

function resolvePreferencesPath(memoryRoot: string): string {
  return path.resolve(memoryRoot, MODEL_PREFERENCES_PATH);
}

function findForbiddenSecretFieldPaths(input: unknown, parentPath = ""): string[] {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return [];
  }

  const forbiddenKeys = new Set(["api_key", "token", "password", "secret_value"]);
  const matches: string[] = [];
  const entries = Object.entries(input as Record<string, unknown>);

  for (const [key, value] of entries) {
    const currentPath = parentPath.length > 0 ? `${parentPath}.${key}` : key;

    if (forbiddenKeys.has(key)) {
      matches.push(currentPath);
    }

    matches.push(...findForbiddenSecretFieldPaths(value, currentPath));
  }

  return matches;
}

function findUnknownPreferenceKeys(input: unknown): string[] {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return [];
  }
  const unknownKeys = Object.keys(input as Record<string, unknown>).filter(
    (key) => !PREFERENCE_TOP_LEVEL_KEYS.has(key)
  );
  unknownKeys.sort((left, right) => left.localeCompare(right));
  return unknownKeys;
}

function tryParseUrl(value: string): URL | null {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

function looksLikeSshRepositoryUrl(value: string): boolean {
  const normalized = value.trim().toLowerCase();
  return normalized.startsWith("ssh://") || normalized.startsWith("git@");
}

function normalizeInstallMode(value: unknown): InstallMode {
  if (typeof value !== "string") {
    return "unknown";
  }
  const normalized = value.trim().toLowerCase();
  if (normalized === "dev" || normalized === "local" || normalized === "prod") {
    return normalized;
  }
  if (normalized === "unknown") {
    return "unknown";
  }
  return "unknown";
}

function normalizeInstallLocation(value: unknown): InstallLocation {
  if (typeof value !== "string") {
    return "unknown";
  }
  const normalized = value.trim().toLowerCase();
  if (normalized === "local" || normalized === "managed") {
    return normalized;
  }
  if (normalized === "unknown") {
    return "unknown";
  }
  return "unknown";
}

function parseObjectOrDefault(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Fall back to an empty object when parsing fails.
  }
  return {};
}

function parsePositivePort(value: string | undefined): number | undefined {
  const normalized = value?.trim();
  if (!normalized) {
    return undefined;
  }

  const parsed = Number.parseInt(normalized, 10);
  if (!Number.isFinite(parsed) || parsed <= 0 || parsed > 65535) {
    throw new Error(`BRAINDRIVE_PORT must be a positive integer between 1 and 65535`);
  }
  return parsed;
}

function getOrCreateObject(
  root: Record<string, unknown>,
  key: string
): Record<string, unknown> {
  const existing = root[key];
  if (existing && typeof existing === "object" && !Array.isArray(existing)) {
    return existing as Record<string, unknown>;
  }
  const created: Record<string, unknown> = {};
  root[key] = created;
  return created;
}
