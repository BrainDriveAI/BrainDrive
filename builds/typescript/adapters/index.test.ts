import { describe, expect, it } from "vitest";

import { loadAdapterConfig } from "../config.js";
import type { Preferences } from "../contracts.js";
import { resolveEffectiveAdapterConfig } from "./index.js";

describe("resolveEffectiveAdapterConfig", () => {
  it("uses the owner's saved OpenRouter model before the bundled default", async () => {
    const adapterConfig = await loadAdapterConfig(process.cwd(), "openai-compatible");
    const preferences: Preferences = {
      default_model: "z-ai/glm-5.2",
      approval_mode: "auto-approve",
      active_provider_profile: "openrouter",
      provider_default_models: {
        openrouter: "google/gemini-3.5-flash",
      },
    };

    expect(resolveEffectiveAdapterConfig(adapterConfig, preferences)).toMatchObject({
      base_url: "https://openrouter.ai/api/v1",
      provider_id: "openrouter",
      model: "google/gemini-3.5-flash",
    });
  });

  it("uses GPT-5.6 Luna for OpenRouter in place of the legacy bootstrap model", async () => {
    const adapterConfig = await loadAdapterConfig(process.cwd(), "openai-compatible");
    const preferences: Preferences = {
      default_model: "llama3.1",
      approval_mode: "auto-approve",
      active_provider_profile: "openrouter",
      provider_default_models: {
        openrouter: "llama3.1",
      },
    };

    expect(resolveEffectiveAdapterConfig(adapterConfig, preferences).model).toBe("openai/gpt-5.6-luna");
  });
});
