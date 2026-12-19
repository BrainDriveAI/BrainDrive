vi.mock("./auth-adapter", () => ({
  authenticatedFetch: (input: RequestInfo | URL, init?: RequestInit) => fetch(input, init),
}));

import {
  claimEmailCredit,
  createCreditsCheckout,
  getEmailCreditCapability,
  getOnboardingStatus,
  getProviderModels,
  importLibraryArchive,
  refreshEmailCreditStatus,
  restoreMemoryBackup,
  runMemoryBackupNow,
  sendMessage,
  updateSettings,
  updateMemoryBackupSettings,
  updateProviderCredential,
  type ChatEvent,
} from "./gateway-adapter";

it("bounds checkout preparation even when the request stalls", async () => {
  const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(
    () => new Promise<Response>(() => {})
  );
  vi.useFakeTimers();
  vi.stubGlobal("fetch", fetchMock);
  try {
    const result = expect(createCreditsCheckout({ amount: 5, email: "owner@example.test" }))
      .rejects.toMatchObject({ status: 504, code: "checkout_timeout" });

    await vi.advanceTimersByTimeAsync(35_000);
    await result;
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[1].signal?.aborted).toBe(true);
  } finally {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

describe("gateway-adapter email credit calls", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("loads capability without eligibility input", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ available: true, version: "1" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(getEmailCreditCapability()).resolves.toEqual({ available: true, version: "1" });
    expect(fetchMock).toHaveBeenCalledWith("/api/credits/entitlements/capability", {
      headers: {},
    });
  });

  it("sends only the recipient email when explicitly claiming", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          state: "completed",
          operation_id: "operation-1",
          applied_cents: 2500,
          balance: { remaining_usd: 25 },
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    );
    vi.stubGlobal("fetch", fetchMock);

    await claimEmailCredit({ email: "recipient@example.com" });
    expect(fetchMock).toHaveBeenCalledWith("/api/credits/entitlements/claim", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "recipient@example.com" }),
    });
    const serialized = JSON.stringify(fetchMock.mock.calls);
    expect(serialized).not.toContain("api_key");
    expect(serialized).not.toContain("Authorization");
    expect(serialized).not.toContain("operation_id");
  });

  it("refreshes the gateway-persisted operation without accepting an operation or key", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ state: "pending", operation_id: "operation-safe" }), {
        status: 202,
        headers: { "content-type": "application/json" },
      })
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(refreshEmailCreditStatus()).resolves.toMatchObject({ state: "pending" });
    expect(fetchMock).toHaveBeenCalledWith("/api/credits/entitlements/status", {
      headers: {},
    });
  });

  it("preserves additive authoritative settings and activation revision in claim results", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            state: "completed",
            operation_id: "operation-authoritative",
            applied_cents: 500,
            settings: {
              default_model: "braindrive-models-default",
              approval_mode: "ask-on-write",
              active_provider_profile: "braindrive-models",
              provider_activation_revision: 3,
              default_provider_profile: "braindrive-models",
              available_models: ["braindrive-models-default"],
              provider_profiles: [],
              braindrive_models_key: null,
              memory_backup: null,
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      )
    );

    await expect(claimEmailCredit({ email: "recipient@example.com" })).resolves.toMatchObject({
      settings: {
        active_provider_profile: "braindrive-models",
        provider_activation_revision: 3,
      },
    });
  });

  it("preserves the safe provider_not_ready code without exposing hidden details", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            error: "Configure this provider before activating it",
            code: "provider_not_ready",
          }),
          { status: 409, headers: { "content-type": "application/json" } }
        )
      )
    );

    await expect(
      updateSettings({ active_provider_profile: "openrouter" })
    ).rejects.toMatchObject({
      status: 409,
      code: "provider_not_ready",
      message: "Configure this provider before activating it",
    });
  });
});

function sseResponse(frames: string, headers?: Record<string, string>): Response {
  return new Response(frames, {
    status: 200,
    headers: {
      "content-type": "text/event-stream",
      ...(headers ?? {}),
    },
  });
}

async function collectEvents(stream: AsyncIterable<ChatEvent>): Promise<ChatEvent[]> {
  const events: ChatEvent[] = [];
  for await (const event of stream) {
    events.push(event);
  }
  return events;
}

describe("gateway-adapter SSE parsing", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("sends the client's time zone for the current message", async () => {
    const formatter = Intl.DateTimeFormat.prototype;
    const localOptions = new Intl.DateTimeFormat().resolvedOptions();
    const timeZone = vi.spyOn(formatter, "resolvedOptions").mockReturnValue({
      ...localOptions, timeZone: "America/Los_Angeles",
    });
    const fetchMock = vi.fn<typeof fetch>(async () => sseResponse(
      'event: done\ndata: {"finish_reason":"stop","conversation_id":"conv_1"}\n\n'
    ));
    vi.stubGlobal("fetch", fetchMock);
    try {
      await collectEvents(sendMessage(null, "Log today's walk."));
      expect(new Headers(fetchMock.mock.calls[0]?.[1]?.headers).get("x-braindrive-time-zone")).toBe("America/Los_Angeles");
      timeZone.mockReturnValue({ ...localOptions, timeZone: "Asia/Tokyo" });
      await collectEvents(sendMessage("conv_1", "Log today's check-in."));
      expect(new Headers(fetchMock.mock.calls[1]?.[1]?.headers).get("x-braindrive-time-zone")).toBe("Asia/Tokyo");
    } finally {
      timeZone.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it("accepts canonical SSE payloads that omit type in data", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        sseResponse(
          [
            'event: text-delta',
            'data: {"delta":"Hello"}',
            "",
            "event: done",
            'data: {"finish_reason":"stop","conversation_id":"conv_1"}',
            "",
          ].join("\n")
        )
      )
    );

    const events = await collectEvents(sendMessage(null, "hi"));
    expect(events).toEqual([
      {
        type: "text-delta",
        delta: "Hello",
      },
      {
        type: "done",
        finish_reason: "stop",
        conversation_id: "conv_1",
      },
    ]);
  });

  it("maps legacy text-delta content field to delta", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        sseResponse(
          [
            "event: text-delta",
            'data: {"content":"Legacy format"}',
            "",
            "event: done",
            'data: {"finish_reason":"stop","conversation_id":"conv_2"}',
            "",
          ].join("\n")
        )
      )
    );

    const events = await collectEvents(sendMessage(null, "hi"));
    expect(events[0]).toMatchObject({
      type: "text-delta",
      delta: "Legacy format",
    });
  });

  it("emits one content-free timing event when the first text delta is parsed", async () => {
    (window as Window & { __BRAINDRIVE_CHAT_TIMING__?: boolean }).__BRAINDRIVE_CHAT_TIMING__ = true;
    (window as Window & { __BRAINDRIVE_CHAT_TIMING_ID__?: string }).__BRAINDRIVE_CHAT_TIMING_ID__ =
      "12345678-1234-1234-1234-123456789abc";
    const timingEvents: Array<Record<string, unknown>> = [];
    const listener = (event: Event) => {
      timingEvents.push((event as CustomEvent<Record<string, unknown>>).detail);
    };
    window.addEventListener("braindrive:host-chat-timing", listener);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => sseResponse([
        "event: text-delta", 'data: {"delta":"first private text"}', "",
        "event: text-delta", 'data: {"delta":"second private text"}', "",
        "event: done", 'data: {"finish_reason":"stop"}', "",
      ].join("\n")))
    );

    try {
      const events = await collectEvents(sendMessage(null, "hi"));
      expect(events).toHaveLength(3);
      expect(timingEvents).toHaveLength(1);
      expect(timingEvents[0]).toMatchObject({
        phase: "client_parsed_delta", timing_id: "12345678-1234-1234-1234-123456789abc",
      });
      expect(typeof timingEvents[0]?.at).toBe("number");
      expect(JSON.stringify(timingEvents)).not.toContain("private text");
    } finally {
      window.removeEventListener("braindrive:host-chat-timing", listener);
      delete (window as Window & { __BRAINDRIVE_CHAT_TIMING__?: boolean }).__BRAINDRIVE_CHAT_TIMING__;
      delete (window as Window & { __BRAINDRIVE_CHAT_TIMING_ID__?: string }).__BRAINDRIVE_CHAT_TIMING_ID__;
    }
  });

  it("exposes context-window warnings from response headers", async () => {
    const onContextWarning = vi.fn();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        sseResponse(
          [
            "event: done",
            'data: {"finish_reason":"stop","conversation_id":"conv_3"}',
            "",
          ].join("\n"),
          {
            "x-context-window-warning": "1",
            "x-context-window-estimated-tokens": "90000",
            "x-context-window-budget-tokens": "100000",
            "x-context-window-ratio": "0.9",
            "x-context-window-threshold": "0.8",
            "x-context-window-managed": "1",
            "x-context-window-message": "This session is getting long.",
          }
        )
      )
    );

    const events = await collectEvents(sendMessage(null, "hi", { onContextWarning }));
    expect(events).toEqual([
      {
        type: "done",
        finish_reason: "stop",
        conversation_id: "conv_3",
      },
    ]);
    expect(onContextWarning).toHaveBeenCalledWith({
      estimated_tokens: 90000,
      budget_tokens: 100000,
      ratio: 0.9,
      threshold: 0.8,
      managed: true,
      message: "This session is getting long.",
    });
  });

  it("streams the context notice action during a tool continuation", async () => {
    const onContextWarning = vi.fn();
    vi.stubGlobal("fetch", vi.fn(async () => sseResponse([
      "event: tool-result", 'data: {"id":"read-1","status":"ok","output":{}}', "",
      "event: context_notice", 'data: {"action":"omitted","omitted_turn_count":1,"message":"Earlier turns were left out."}', "",
      "event: text-delta", 'data: {"delta":"Here is the result."}', "",
      "event: done", 'data: {"finish_reason":"stop"}', "",
    ].join("\n"))));

    const events = await collectEvents(sendMessage(null, "Continue", { onContextWarning }));
    expect(onContextWarning).not.toHaveBeenCalled();
    expect(events.map((event) => event.type)).toEqual(["tool-result", "context_notice", "text-delta", "done"]);
    expect(events[1]).toMatchObject({ action: "omitted", omitted_turn_count: 1 });
  });
});

describe("gateway-adapter settings models", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("fetches provider models for a selected profile", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          provider_profile: "openrouter",
          provider_id: "openrouter",
          source: "provider",
          models: [{ id: "openai/gpt-4o-mini" }],
        }),
        {
          status: 200,
          headers: { "content-type": "application/json" },
        }
      )
    );
    vi.stubGlobal("fetch", fetchMock);

    const payload = await getProviderModels("openrouter");
    expect(payload.provider_profile).toBe("openrouter");
    expect(payload.models).toEqual([{ id: "openai/gpt-4o-mini" }]);
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/settings/models?provider_profile=openrouter",
      expect.objectContaining({ headers: expect.any(Object) })
    );
  });
});

describe("gateway-adapter onboarding settings", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("fetches onboarding status", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          onboarding_required: true,
          active_provider_profile: "openrouter",
          default_provider_profile: "openrouter",
          providers: [
            {
              profile_id: "openrouter",
              provider_id: "openrouter",
              credential_mode: "secret_ref",
              credential_ref: "provider/openrouter/api_key",
              requires_secret: true,
              credential_resolved: false,
              resolution_source: "none",
              resolution_error: "Secret reference is not set in vault",
            },
          ],
        }),
        {
          status: 200,
          headers: { "content-type": "application/json" },
        }
      )
    );
    vi.stubGlobal("fetch", fetchMock);

    const payload = await getOnboardingStatus();
    expect(payload.onboarding_required).toBe(true);
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/settings/onboarding-status",
      expect.objectContaining({ headers: expect.any(Object) })
    );
  });

  it("updates provider credential through settings endpoint", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          settings: {
            default_model: "openai/gpt-4o-mini",
            approval_mode: "ask-on-write",
            active_provider_profile: "openrouter",
            default_provider_profile: "openrouter",
            available_models: ["openai/gpt-4o-mini"],
            provider_profiles: [],
            memory_backup: null,
            braindrive_models_key: null,
          },
          onboarding: {
            onboarding_required: false,
            active_provider_profile: "openrouter",
            default_provider_profile: "openrouter",
            providers: [],
          },
        }),
        {
          status: 200,
          headers: { "content-type": "application/json" },
        }
      )
    );
    vi.stubGlobal("fetch", fetchMock);

    await updateProviderCredential({
      provider_profile: "openrouter",
      mode: "secret_ref",
      api_key: "sk-test",
      set_active_provider: true,
    });

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/settings/credentials",
      expect.objectContaining({
        method: "PUT",
        headers: expect.any(Object),
      })
    );
  });

  it("imports migration archives through the migration endpoint", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          imported_at: "2026-04-03T00:00:00.000Z",
          schema_version: 1,
          source_format: "migration-v1",
          restored: { memory: true, secrets: true },
          warnings: [],
          settings: {
            default_model: "openai/gpt-4o-mini",
            approval_mode: "ask-on-write",
            active_provider_profile: "openrouter",
            default_provider_profile: "openrouter",
            available_models: ["openai/gpt-4o-mini"],
            provider_profiles: [],
            memory_backup: null,
            braindrive_models_key: null,
          },
        }),
        {
          status: 201,
          headers: { "content-type": "application/json" },
        }
      )
    );
    vi.stubGlobal("fetch", fetchMock);

    await importLibraryArchive(new Blob(["archive"], { type: "application/gzip" }));

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/migration/import?confirm=replace-memory",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({ "Content-Type": "application/gzip" }),
      })
    );
  });

  it("updates memory backup settings through the dedicated endpoint", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          default_model: "openai/gpt-4o-mini",
          approval_mode: "ask-on-write",
          active_provider_profile: "openrouter",
          default_provider_profile: "openrouter",
          available_models: ["openai/gpt-4o-mini"],
          provider_profiles: [],
          braindrive_models_key: null,
          memory_backup: {
            repository_url: "https://github.com/BrainDriveAI/braindrive-memory.git",
            frequency: "manual",
            token_configured: true,
            last_result: "never",
            last_error: null,
          },
        }),
        {
          status: 200,
          headers: { "content-type": "application/json" },
        }
      )
    );
    vi.stubGlobal("fetch", fetchMock);

    await updateMemoryBackupSettings({
      repository_url: "https://github.com/BrainDriveAI/braindrive-memory.git",
      frequency: "manual",
      git_token: "ghp_test",
    });

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/settings/memory-backup",
      expect.objectContaining({
        method: "PUT",
        headers: expect.objectContaining({ "Content-Type": "application/json" }),
      })
    );
  });

  it("triggers manual memory backup save", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          result: {
            attempted_at: "2026-04-07T12:00:00.000Z",
            saved_at: "2026-04-07T12:00:01.000Z",
            result: "success",
          },
          settings: {
            default_model: "openai/gpt-4o-mini",
            approval_mode: "ask-on-write",
            active_provider_profile: "openrouter",
            default_provider_profile: "openrouter",
            available_models: ["openai/gpt-4o-mini"],
            provider_profiles: [],
            braindrive_models_key: null,
            memory_backup: {
              repository_url: "https://github.com/BrainDriveAI/braindrive-memory.git",
              frequency: "manual",
              token_configured: true,
              last_result: "success",
              last_error: null,
              last_save_at: "2026-04-07T12:00:01.000Z",
            },
          },
        }),
        {
          status: 200,
          headers: { "content-type": "application/json" },
        }
      )
    );
    vi.stubGlobal("fetch", fetchMock);

    const payload = await runMemoryBackupNow();
    expect(payload.result.result).toBe("success");
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/settings/memory-backup/save",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({ "Content-Type": "application/json" }),
      })
    );
  });

  it("passes remote conflict replacement choice to manual memory backup save", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          result: {
            attempted_at: "2026-04-07T12:00:00.000Z",
            saved_at: "2026-04-07T12:00:01.000Z",
            result: "success",
          },
          settings: {
            default_model: "openai/gpt-4o-mini",
            approval_mode: "ask-on-write",
            active_provider_profile: "openrouter",
            default_provider_profile: "openrouter",
            available_models: ["openai/gpt-4o-mini"],
            provider_profiles: [],
            braindrive_models_key: null,
            memory_backup: {
              repository_url: "https://github.com/BrainDriveAI/braindrive-memory.git",
              frequency: "manual",
              token_configured: true,
              last_result: "success",
              last_error: null,
            },
          },
        }),
        {
          status: 200,
          headers: { "content-type": "application/json" },
        }
      )
    );
    vi.stubGlobal("fetch", fetchMock);

    await runMemoryBackupNow({ on_remote_conflict: "replace_remote" });

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/settings/memory-backup/save",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ on_remote_conflict: "replace_remote" }),
      })
    );
  });

  it("triggers memory backup restore", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          result: {
            attempted_at: "2026-04-07T12:10:00.000Z",
            restored_at: "2026-04-07T12:10:03.000Z",
            commit: "abc123def456",
            source_branch: "braindrive-memory-backup",
            warnings: [],
          },
          settings: {
            default_model: "openai/gpt-4o-mini",
            approval_mode: "ask-on-write",
            active_provider_profile: "openrouter",
            default_provider_profile: "openrouter",
            available_models: ["openai/gpt-4o-mini"],
            provider_profiles: [],
            braindrive_models_key: null,
            memory_backup: {
              repository_url: "https://github.com/BrainDriveAI/braindrive-memory.git",
              frequency: "manual",
              token_configured: true,
              last_result: "success",
              last_error: null,
            },
          },
        }),
        {
          status: 200,
          headers: { "content-type": "application/json" },
        }
      )
    );
    vi.stubGlobal("fetch", fetchMock);

    const payload = await restoreMemoryBackup({ target_commit: "abc123def456" });
    expect(payload.result.commit).toBe("abc123def456");
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/settings/memory-backup/restore",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({ "Content-Type": "application/json" }),
      })
    );
  });
});
