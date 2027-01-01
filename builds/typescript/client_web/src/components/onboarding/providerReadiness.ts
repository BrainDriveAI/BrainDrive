import { getCreditsStatus, getOnboardingStatus, getProviderModels, getSettings } from "@/api/gateway-adapter";
import type { GatewayCreditsStatus, GatewayOnboardingStatus } from "@/api/types";

export type Connection = { id: string; kind: "braindrive-models" | "ollama" | "openrouter"; fixture?: boolean };

export function hasSpendableCredits(balance: GatewayCreditsStatus | null) {
  return balance?.key_valid === true && balance.purchase_status === "ready" &&
    Number.isFinite(balance.remaining_usd) && balance.remaining_usd > 0;
}

export function hasConfiguredProvider(status: GatewayOnboardingStatus) {
  const selected = status.active_provider_profile ?? status.default_provider_profile;
  const provider = status.providers.find((entry) => entry.profile_id === selected);
  return Boolean(!status.onboarding_required && provider && provider.credential_resolved &&
    (provider.provider_id.toLowerCase() === "ollama" || provider.credential_mode !== "unset"));
}

export function localReviewEnabled() {
  return import.meta.env.DEV && import.meta.env.VITE_LOCAL_ONBOARDING_TEST === "1" &&
    /^(?:127\.0\.0\.1|(?:[a-z0-9-]+\.)?localhost)$/.test(window.location.hostname);
}

export async function connectTestModel(scenario: string, signal: AbortSignal): Promise<Connection> {
  if (!localReviewEnabled()) throw Error("Local review is unavailable.");
  const path = "/__local_onboarding";
  const options = { signal, redirect: "error", cache: "no-store", mode: "same-origin" } as const;
  const check = await fetch(path, options);
  if (!check.ok || (await check.json()).mode !== "local-test") throw Error("Local review is unavailable.");
  const response = await fetch(path, { ...options, method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ scenario }) });
  if (!response.ok || (await response.json()).profile !== "ollama") throw Error("Local review is unavailable.");
  return { id: "ollama", kind: "ollama", fixture: true };
}

// A saved credential or a return from checkout alone is insufficient. Verify
// the selected provider again after the balance/catalog round trip.
export async function verifyConnection({ id, kind, fixture }: Connection, signal: AbortSignal) {
  if (fixture && (!localReviewEnabled() || kind !== "ollama" || id !== "ollama")) return false;
  const settings = await getSettings();
  signal.throwIfAborted();
  const profile = settings.provider_profiles.find((entry) => entry.id === id);
  if ((settings.active_provider_profile ?? settings.default_provider_profile) !== id ||
      profile?.provider_id.toLowerCase() !== kind || !settings.default_model) return false;
  if (fixture && (profile.base_url !== "http://127.0.0.1:11500/v1" ||
      settings.default_model !== "braindrive-e2e")) return false;
  if (kind === "braindrive-models") {
    if (!hasSpendableCredits(await getCreditsStatus())) return false;
  } else {
    const catalog = await getProviderModels(id);
    if (catalog.provider_profile !== id || catalog.provider_id.toLowerCase() !== kind ||
        catalog.source !== "provider" || catalog.warning ||
        !catalog.models.some((model) => model.id === settings.default_model)) return false;
  }
  signal.throwIfAborted();
  const [current, status] = await Promise.all([getSettings(), getOnboardingStatus()]);
  signal.throwIfAborted();
  const active = current.provider_profiles.find((entry) => entry.id === id);
  return hasConfiguredProvider(status) && (status.active_provider_profile ?? status.default_provider_profile) === id &&
    status.providers.some((p) => p.profile_id === id && p.provider_id.toLowerCase() === kind) &&
    (current.active_provider_profile ?? current.default_provider_profile) === id &&
    current.provider_activation_revision === settings.provider_activation_revision &&
    current.default_model === settings.default_model && active?.base_url === profile.base_url &&
    active?.provider_id === profile.provider_id && active.credential_ref === profile.credential_ref;
}
