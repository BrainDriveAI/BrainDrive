import path from "node:path";
import { isDeepStrictEqual } from "node:util";

import { MODEL_PREFERENCES_PATH, parseSavedPreferences, readPreferencesSnapshot } from "../config.js";
import type { Preferences } from "../contracts.js";
import { prepareFileRestore, type FileRestore } from "../memory/history.js";
import { ToolExecutionFailure } from "../tool-error.js";
import { decideExplicitProviderActivation } from "./provider-activation.js";

function selection(preferences: Preferences) {
  return {
    default_model: preferences.default_model,
    active_provider_profile: preferences.active_provider_profile,
    provider_default_models: preferences.provider_default_models,
  };
}

export function createModelSettingsHistory({
  memoryRoot, defaultProfile, withProviderMutation, validateSelection, save,
}: {
  memoryRoot: string;
  defaultProfile?: string;
  withProviderMutation: <T>(action: () => Promise<T>) => Promise<T>;
  validateSelection: (preferences: Preferences, provider?: string) => Promise<void>;
  save: (preferences: Preferences, history: { expected: string; message: string }) => Promise<void>;
}) {
  return {
    matches(file: string) {
      return path.resolve(memoryRoot, file.trim()) === path.resolve(memoryRoot, MODEL_PREFERENCES_PATH);
    },
    prepare(version: string) {
      return prepareFileRestore(path.resolve(memoryRoot), path.resolve(memoryRoot, MODEL_PREFERENCES_PATH), version);
    },
    summary(restore: FileRestore) {
      if (restore.current === null) throw new ToolExecutionFailure("invalid_input", "Open Settings before restoring a selection.");
      const current = selection(parseSavedPreferences(restore.current));
      const saved = selection(parseSavedPreferences(restore.earlier));
      if (isDeepStrictEqual(current, saved)) {
        throw new ToolExecutionFailure("invalid_input", "That model selection is already current.");
      }
      return [
        `Restore model settings from version ${restore.version}?`,
        `Current selection: ${JSON.stringify(current)}`,
        `Saved selection: ${JSON.stringify(saved)}`,
      ].join("\n");
    },
    async restore(restore: FileRestore) {
      await withProviderMutation(async () => {
        const current = await readPreferencesSnapshot(memoryRoot);
        if (current.raw !== restore.current) {
          throw new ToolExecutionFailure("invalid_input", "Settings changed during review. Ask to review the restore again.");
        }
        const previous = parseSavedPreferences(restore.earlier);
        const next = { ...current.preferences, ...selection(previous) };
        const provider = next.active_provider_profile ?? defaultProfile;
        if (provider && previous.provider_base_urls?.[provider] !== next.provider_base_urls?.[provider]) {
          throw new ToolExecutionFailure("invalid_input", "The provider endpoint changed since this version. Review the provider in Settings.");
        }
        await validateSelection(next, provider);
        next.provider_activation_revision = decideExplicitProviderActivation({
          currentProviderProfile: current.preferences.active_provider_profile,
          currentRevision: current.preferences.provider_activation_revision,
          targetProviderProfile: next.active_provider_profile,
        }).providerActivationRevision;
        await save(next, { expected: current.raw, message: "Restore saved model settings" });
      });
    },
  };
}
