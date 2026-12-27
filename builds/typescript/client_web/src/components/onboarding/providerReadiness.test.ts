import { getCreditsStatus, getOnboardingStatus, getProviderModels, getSettings } from "@/api/gateway-adapter";
import type { GatewayOnboardingStatus, GatewaySettings } from "@/api/types";
import { connectTestModel, hasSpendableCredits, verifyConnection, type Connection } from "./providerReadiness";

vi.mock("@/api/gateway-adapter", () => ({
  getCreditsStatus: vi.fn(), getSettings: vi.fn(), getProviderModels: vi.fn(), getOnboardingStatus: vi.fn(),
}));

const cloud: Connection = { kind: "braindrive-models", id: "cloud" };
const local: Connection = { kind: "ollama", id: "ollama" };
const signal = new AbortController().signal;
function configure({ id, kind }: Connection) {
  const settings = {
    default_model: "example", active_provider_profile: id, provider_activation_revision: 1,
    provider_profiles: [{ id, provider_id: kind, credential_mode: "secret_ref", credential_ref: "example", model: "example", base_url: "https://example.test" }],
  } as GatewaySettings;
  vi.mocked(getSettings).mockResolvedValue(settings);
  vi.mocked(getOnboardingStatus).mockResolvedValue({
    active_provider_profile: id, onboarding_required: false, providers: [{
      profile_id: id, provider_id: kind, credential_resolved: true, credential_mode: "secret_ref",
    }],
  } as GatewayOnboardingStatus);
  return settings;
}

beforeEach(() => { vi.resetAllMocks(); });

it("only resumes a funded, resolved, ready Cloud profile", async () => {
  configure(cloud);
  vi.mocked(getCreditsStatus).mockResolvedValue({ key_valid: true, purchase_status: "ready", remaining_usd: 1 });
  expect(await verifyConnection(cloud, signal)).toBe(true);
  vi.mocked(getOnboardingStatus).mockResolvedValue({ onboarding_required: true, active_provider_profile: "cloud", providers: [], default_provider_profile: null });
  expect(await verifyConnection(cloud, signal)).toBe(false);
});

it("keeps an offline, blocked, unconfirmed or unfunded balance from authorizing a message", async () => {
  configure(cloud);
  expect(hasSpendableCredits(null)).toBe(false);
  for (const remaining_usd of [0, -1, NaN, Infinity]) {
    expect(hasSpendableCredits({ key_valid: true, purchase_status: "ready", remaining_usd })).toBe(false);
  }
  for (const purchase_status of ["zero_balance", "repair_required", "unavailable", "activating", undefined] as const) {
    vi.mocked(getCreditsStatus).mockResolvedValue({ key_valid: true, purchase_status, remaining_usd: 10 });
    expect(await verifyConnection(cloud, signal)).toBe(false);
  }
  expect(hasSpendableCredits({ key_valid: false, purchase_status: "ready", remaining_usd: 10 })).toBe(false);
  vi.mocked(getCreditsStatus).mockRejectedValue(new Error("offline"));
  await expect(verifyConnection(cloud, signal)).rejects.toThrow("offline");
});

it("rejects a provider change during verification and a stale or fallback model list", async () => {
  const start = configure(local);
  const catalog = { provider_id: "ollama", provider_profile: "ollama", source: "provider" as const, models: [{ id: "example" }] };
  vi.mocked(getProviderModels).mockResolvedValue(catalog);
  expect(await verifyConnection(local, signal)).toBe(true);
  vi.mocked(getSettings).mockResolvedValueOnce(start).mockResolvedValueOnce({ ...start, provider_activation_revision: 2 });
  expect(await verifyConnection(local, signal)).toBe(false);
  vi.mocked(getProviderModels).mockResolvedValue({ ...catalog, source: "fallback" });
  expect(await verifyConnection(local, signal)).toBe(false);
  vi.mocked(getProviderModels).mockResolvedValue({ ...catalog, models: [] });
  expect(await verifyConnection(local, signal)).toBe(false);
});

it("cannot authorize through simulation in a regular development client", async () => {
  await expect(connectTestModel("invite", signal)).rejects.toThrow("Local review is unavailable");
  expect(await verifyConnection({ ...local, fixture: true }, signal)).toBe(false);
  expect(getSettings).not.toHaveBeenCalled();
});

it("rejects simulated credit success pointing to an actual provider", async () => {
  vi.stubEnv("VITE_LOCAL_ONBOARDING_TEST", "1");
  try {
    configure(local);
    expect(await verifyConnection({ ...local, fixture: true }, signal)).toBe(false);
    expect(getProviderModels).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllEnvs();
  }
});
