import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MODEL_PREFERENCES_PATH, readPreferencesSnapshot, savePreferences } from "../config.js";
import type { Preferences } from "../contracts.js";
import { ensureGitReady, historyForPath } from "../git.js";
import { createModelSettingsHistory } from "./model-settings-history.js";

const baseline: Preferences = {
  default_model: "local/first",
  active_provider_profile: "local",
  provider_default_models: { local: "local/first" },
  provider_base_urls: { local: "http://127.0.0.1:33333/v1" },
  approval_mode: "ask-on-write",
  secret_resolution: { on_missing: "fail_closed" },
};

describe("model settings history", () => {
  let memoryRoot: string;
  const validSelection = vi.fn(async () => {});

  beforeEach(async () => {
    memoryRoot = await mkdtemp(path.join(os.tmpdir(), "braindrive-settings-history-"));
    await ensureGitReady(memoryRoot);
    await savePreferences(memoryRoot, baseline);
    validSelection.mockReset();
  });

  afterEach(async () => {
    await rm(memoryRoot, { recursive: true, force: true });
  });

  async function writeSettings(next: Preferences) {
    const { raw } = await readPreferencesSnapshot(memoryRoot);
    await savePreferences(memoryRoot, next, { expected: raw, message: "Update test settings" });
  }

  async function changes() {
    await writeSettings({
      ...baseline, default_model: "local/second", provider_default_models: { local: "local/second" },
      approval_mode: "auto-approve", provider_activation_revision: 4,
    });
    const { preferences: current } = await readPreferencesSnapshot(memoryRoot);
    const history = () => historyForPath(memoryRoot, path.join(memoryRoot, MODEL_PREFERENCES_PATH));
    const versions = await history();
    expect(versions).toHaveLength(2);
    const settings = createModelSettingsHistory({
      memoryRoot,
      withProviderMutation: (action) => action(),
      validateSelection: validSelection,
      save: (preferences, options) => savePreferences(memoryRoot, preferences, options),
    });
    return { current, history, settings, review: await settings.prepare(versions[1]!.commit) };
  }

  it("reviews the previous model, revalidates it, and records the restored selection in a new revision", async () => {
    const { current, history, settings, review } = await changes();
    expect(settings.summary(review)).toContain("local/first");
    expect((await readPreferencesSnapshot(memoryRoot)).preferences).toEqual(current);
    await settings.restore(review);
    const restored = {
      ...current, default_model: baseline.default_model, provider_default_models: baseline.provider_default_models,
      provider_activation_revision: 5,
    };
    expect(validSelection).toHaveBeenCalledWith(restored, "local");
    expect((await readPreferencesSnapshot(memoryRoot)).preferences).toEqual(restored);
    expect(await history()).toHaveLength(3);
  });

  it("rejects a restore after a newer save or a failed provider check", async () => {
    const { current, settings, review } = await changes();
    validSelection.mockRejectedValueOnce(new Error("Provider unavailable"));
    await expect(settings.restore(review)).rejects.toThrow("Provider unavailable");
    expect((await readPreferencesSnapshot(memoryRoot)).preferences).toEqual(current);

    const newer = { ...current, default_model: "local/third", provider_default_models: { local: "local/third" } };
    await writeSettings(newer);
    await expect(settings.restore(review)).rejects.toThrow("Settings changed during review.");
    expect((await readPreferencesSnapshot(memoryRoot)).preferences).toEqual(newer);
    expect(validSelection).toHaveBeenCalledTimes(1);
  });
});
