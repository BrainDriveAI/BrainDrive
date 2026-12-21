import { act, renderHook, waitFor } from "@testing-library/react";

import type { ChatEvent } from "./types";
import { resetGatewayChatRuntime, useGatewayChat } from "./useGatewayChat";

const sendMessageMock = vi.fn<
  (
    conversationId: string | null,
    content: string,
    options?: {
      signal?: AbortSignal;
      metadata?: Record<string, unknown>;
      onContextWarning?: (warning: {
        estimated_tokens: number;
        budget_tokens: number;
        ratio: number;
        threshold: number;
        managed: boolean;
        message: string;
      }) => void;
    }
  ) => AsyncIterable<ChatEvent>
>();

const submitApprovalDecisionMock = vi.fn<
  (requestId: string, decision: "approved" | "denied") => Promise<{ request_id: string; decision: "approved" | "denied" }>
>();
const listSkillsMock = vi.fn<
  () => Promise<
    Array<{
      id: string;
      name: string;
      description: string;
      scope: "global";
      version: number;
      status: "active" | "archived";
      tags: string[];
      updated_at: string;
    }>
  >
>();
const getConversationSkillsMock = vi.fn<(conversationId: string) => Promise<string[]>>();
const updateConversationSkillsMock = vi.fn<
  (conversationId: string, skillIds: string[], source?: "ui" | "slash" | "nl" | "api") => Promise<string[]>
>();
const getProjectSkillsMock = vi.fn<(projectId: string) => Promise<string[]>>();
const updateProjectSkillsMock = vi.fn<
  (projectId: string, skillIds: string[], source?: "ui" | "slash" | "nl" | "api") => Promise<string[]>
>();

vi.mock("./gateway-adapter", () => ({
  sendMessage: (
    conversationId: string | null,
    content: string,
    options?: {
      signal?: AbortSignal;
      metadata?: Record<string, unknown>;
      onContextWarning?: (warning: {
        estimated_tokens: number;
        budget_tokens: number;
        ratio: number;
        threshold: number;
        managed: boolean;
        message: string;
      }) => void;
    }
  ) => sendMessageMock(conversationId, content, options),
  submitApprovalDecision: (requestId: string, decision: "approved" | "denied") =>
    submitApprovalDecisionMock(requestId, decision),
  listSkills: () => listSkillsMock(),
  getConversationSkills: (conversationId: string) => getConversationSkillsMock(conversationId),
  updateConversationSkills: (
    conversationId: string,
    skillIds: string[],
    source?: "ui" | "slash" | "nl" | "api"
  ) => updateConversationSkillsMock(conversationId, skillIds, source),
  getProjectSkills: (projectId: string) => getProjectSkillsMock(projectId),
  updateProjectSkills: (projectId: string, skillIds: string[], source?: "ui" | "slash" | "nl" | "api") =>
    updateProjectSkillsMock(projectId, skillIds, source),
}));

async function* streamEvents(events: ChatEvent[]): AsyncIterable<ChatEvent> {
  for (const event of events) {
    await Promise.resolve();
    yield event;
  }
}

describe("useGatewayChat", () => {
  beforeEach(() => {
    sendMessageMock.mockReset();
    submitApprovalDecisionMock.mockReset();
    listSkillsMock.mockReset();
    getConversationSkillsMock.mockReset();
    updateConversationSkillsMock.mockReset();
    getProjectSkillsMock.mockReset();
    updateProjectSkillsMock.mockReset();
    submitApprovalDecisionMock.mockResolvedValue({
      request_id: "apr-default",
      decision: "approved",
    });
  });

  it("appends user and assistant messages while streaming", async () => {
    sendMessageMock.mockImplementation(() =>
      streamEvents([
        { type: "text-delta", delta: "Hello" },
        { type: "text-delta", delta: " world" },
        {
          type: "done",
          finish_reason: "stop",
          conversation_id: "conv-1"
        }
      ])
    );

    const { result } = renderHook(() => useGatewayChat());

    act(() => {
      result.current.append("Hi");
    });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(result.current.conversationId).toBe("conv-1");
    expect(result.current.error).toBeNull();
    expect(result.current.messages).toEqual([
      { id: "message-1", role: "user", content: "Hi" },
      { id: "message-2", role: "assistant", content: "Hello world" }
    ]);
  });

  it("can replay a message without echoing a duplicate user message", async () => {
    sendMessageMock.mockImplementation(() =>
      streamEvents([
        { type: "text-delta", delta: "Retried" },
        {
          type: "done",
          finish_reason: "stop",
          conversation_id: "conv-1"
        }
      ])
    );

    const { result } = renderHook(() => useGatewayChat());

    act(() => {
      result.current.append("Retry this", {
        metadata: {
          retry_of_message_id: "message-1",
          retry_reason: "provider_error",
        },
        echoUserMessage: false,
      });
    });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(sendMessageMock).toHaveBeenCalledWith(
      null,
      "Retry this",
      expect.objectContaining({
        metadata: {
          retry_of_message_id: "message-1",
          retry_reason: "provider_error",
        },
      })
    );
    expect(result.current.messages).toEqual([
      { id: "message-2", role: "assistant", content: "Retried" }
    ]);
  });

  it("handles a stream that only emits done", async () => {
    sendMessageMock.mockImplementation(() =>
      streamEvents([
        {
          type: "done",
          finish_reason: "stop",
          conversation_id: "conv-2"
        }
      ])
    );

    const { result } = renderHook(() => useGatewayChat());

    act(() => {
      result.current.append("Hello");
    });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(result.current.conversationId).toBe("conv-2");
    expect(result.current.messages).toEqual([
      { id: "message-1", role: "user", content: "Hello" }
    ]);
    expect(result.current.error).toBeNull();
  });

  it("surfaces gateway error events", async () => {
    sendMessageMock.mockImplementation(() =>
      streamEvents([
        {
          type: "error",
          code: "provider_error",
          message: "Provider unavailable"
        }
      ])
    );

    const { result } = renderHook(() => useGatewayChat());

    act(() => {
      result.current.append("Hello");
    });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(result.current.error?.message).toBe("Provider unavailable");
    expect(result.current.errorCode).toBe("provider_error");
    expect(result.current.messages).toEqual([
      { id: "message-1", role: "user", content: "Hello" },
      {
        id: "message-2",
        role: "assistant",
        content: "The request did not complete, and I could not confirm that the requested work was saved. Recovery action: retry the save request and wait for confirmation before continuing.",
      },
    ]);
  });

  it("adds an honest recovery response when the stream fails after a confirmed save", async () => {
    sendMessageMock.mockImplementation(() =>
      (async function* failingStream() {
        yield {
          type: "tool-call",
          id: "save-call",
          name: "memory_write",
          input: { path: "current-conversation/owner-context.md" },
        } as ChatEvent;
        yield {
          type: "tool-result",
          id: "save-call",
          status: "ok",
          output: { path: "current-conversation/owner-context.md" },
        } as ChatEvent;
        throw new TypeError("Failed to fetch");
      })()
    );

    const { result } = renderHook(() => useGatewayChat());

    act(() => {
      result.current.append("Save this and continue after the next request fails.");
    });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(result.current.messages).toEqual([
      { id: "message-1", role: "user", content: "Save this and continue after the next request fails." },
      {
        id: "message-2",
        role: "assistant",
        content: "The requested preparation was saved successfully. The follow-up request did not complete, so I cannot confirm any changes from that failed request. Recovery action: retry the failed request or continue from the saved work.",
      },
    ]);
    expect(result.current.error?.message).toBe("Failed to fetch");
  });

  it("carries confirmed saved work into a later failed request", async () => {
    sendMessageMock
      .mockImplementationOnce(() =>
        streamEvents([
          {
            type: "tool-call",
            id: "save-call",
            name: "memory_write",
            input: { path: "current-conversation/owner-context.md" },
          },
          {
            type: "tool-result",
            id: "save-call",
            status: "ok",
            output: { path: "current-conversation/owner-context.md" },
          },
          { type: "done", finish_reason: "stop", conversation_id: "conv-1" },
        ])
      )
      .mockImplementationOnce(() =>
        (async function* failedFollowUp() {
          throw new TypeError("Failed to fetch");
        })()
      );

    const { result } = renderHook(() => useGatewayChat());

    act(() => {
      result.current.append("Save the owner context.");
    });
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    act(() => {
      result.current.append("Continue after the next request fails.");
    });
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    expect(result.current.messages.at(-1)).toEqual({
      id: "message-4",
      role: "assistant",
      content: "The requested preparation was saved successfully. The follow-up request did not complete, so I cannot confirm any changes from that failed request. Recovery action: retry the failed request or continue from the saved work.",
    });
  });

  it("stores context overflow error code for overflow-specific UI actions", async () => {
    sendMessageMock.mockImplementation(() =>
      streamEvents([
        {
          type: "error",
          code: "context_overflow",
          message: "This session has gotten long. Start a new conversation to continue - all your work is saved.",
        },
      ])
    );

    const { result } = renderHook(() => useGatewayChat());

    act(() => {
      result.current.append("Hello");
    });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(result.current.errorCode).toBe("context_overflow");
  });

  it("keeps text on either side of a page-work receipt in stream order", async () => {
    sendMessageMock.mockImplementation(() => streamEvents([
      { type: "text-delta", delta: "Before the save." },
      { type: "tool-call", id: "journal-write", name: "memory_append_page_journal", input: {} },
      { type: "tool-result", id: "journal-write", status: "ok",
        output: { page_change: { page: "Finance", document: "Your Journal", change: "Saved a check-in." } } },
      { type: "text-delta", delta: "After the save." },
      { type: "done", finish_reason: "stop", conversation_id: "save-chat" },
    ]));
    const { result } = renderHook(() => useGatewayChat());
    act(() => result.current.append("Save a check-in."));

    await waitFor(() => expect(result.current.messages.map(({ role, content }) => [role, content])).toEqual([
      ["user", "Save a check-in."],
      ["assistant", "Before the save."],
      ["notice", "Saved a check-in."],
      ["assistant", "After the save."],
    ]));
  });

  it.each([true, false])("shows legacy context headers inline only when managed (%s)", async (managed) => {
    sendMessageMock.mockImplementation((_conversationId, _content, options) =>
      (async function* contextWarningStream() {
        options?.onContextWarning?.({
          estimated_tokens: 90_000,
          budget_tokens: 100_000,
          ratio: 0.9,
          threshold: 0.8,
          managed,
          message: "This session is getting long. Earlier turns were compacted so you can keep chatting.",
        });
        yield {
          type: "done",
          finish_reason: "stop",
          conversation_id: "conv-warning",
        } as ChatEvent;
      })()
    );

    const { result } = renderHook(() => useGatewayChat());

    act(() => {
      result.current.append("Hello");
    });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(result.current.messages.map(({ role }) => role)).toEqual(managed ? ["user", "notice"] : ["user"]);
  });

  it("pins the first notice of each kind to its turn, including after a conversation switch", async () => {
    const summarized = {
      type: "context_notice", action: "summarized", omitted_turn_count: 1, message: "Earlier turns summarized.",
    } satisfies ChatEvent;
    const omitted = {
      type: "context_notice", action: "omitted", omitted_turn_count: 3, message: "Earlier turns omitted.",
    } satisfies ChatEvent;
    const delta = { type: "text-delta", delta: "A reply." } satisfies ChatEvent;
    const done = { type: "done", finish_reason: "stop" } satisfies ChatEvent;
    sendMessageMock.mockImplementationOnce(() => streamEvents([summarized, delta, done]))
      .mockImplementationOnce(() => streamEvents([{ ...summarized, omitted_turn_count: 2 }, delta, done]))
      .mockImplementationOnce(() => streamEvents([delta, omitted, done]))
      .mockImplementationOnce(() => streamEvents([omitted, delta, done]));

    const { result, rerender } = renderHook(
      ({ id }) => useGatewayChat({ conversationId: id }), { initialProps: { id: "inline-context-finance" } }
    );
    async function send(content: string) {
      act(() => result.current.append(content));
      await waitFor(() => expect(result.current.isLoading).toBe(false));
    }

    await send("First turn");
    await send("Second turn");
    rerender({ id: "inline-context-career" });
    expect(result.current.messages).toHaveLength(0);
    rerender({ id: "inline-context-finance" });
    await send("Third turn");
    await send("Fourth turn");

    expect(result.current.messages.map(({ content }) => content)).toEqual([
      "First turn", "BrainDrive summarized earlier messages for this reply. Your full chat is still here.", "A reply.",
      "Second turn", "A reply.",
      "Third turn", "Some earlier messages are outside the AI’s current context. Your full chat is still here.", "A reply.",
      "Fourth turn", "A reply.",
    ]);
  });

  it("presents each approval request without sending an automatic decision", async () => {
    sendMessageMock.mockImplementation(() =>
      streamEvents([
        {
          type: "approval-request",
          request_id: "apr-1",
          tool_name: "memory_write",
          summary: "Write documents/plan.md",
        },
        {
          type: "approval-result",
          request_id: "apr-1",
          decision: "approved",
        },
        {
          type: "done",
          finish_reason: "stop",
          conversation_id: "conv-3",
        },
      ])
    );
    submitApprovalDecisionMock.mockResolvedValue({
      request_id: "apr-1",
      decision: "approved",
    });

    const { result } = renderHook(() => useGatewayChat());

    act(() => {
      result.current.append("Please save this.");
    });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(submitApprovalDecisionMock).not.toHaveBeenCalled();
    expect(result.current.pendingApprovals).toEqual([]);
    expect(result.current.activity.some((item) => item.type === "approval-request")).toBe(true);
    expect(result.current.activity.some((item) => item.type === "approval-result")).toBe(true);
  });

  it("dismisses a pending review when the owner stops the current turn", async () => {
    sendMessageMock.mockImplementation(() => streamEvents([{
      type: "approval-request",
      request_id: "pending-work",
      tool_name: "memory_write",
      summary: "Save a fixture note.",
    }]));
    const { result } = renderHook(() => useGatewayChat());
    act(() => result.current.append("Save the note."));
    await waitFor(() => expect(result.current.pendingApprovals).toHaveLength(1));
    act(() => result.current.stop());
    expect(result.current.pendingApprovals).toEqual([]);
    expect(submitApprovalDecisionMock).not.toHaveBeenCalled();
  });

  it("shows a host outcome when the Expert instruction change is declined", async () => {
    sendMessageMock.mockImplementation(() => streamEvents([
      { type: "approval-request", request_id: "change-review", tool_name: "expert_change_instructions", summary: "Review this exact edit." },
      { type: "approval-result", request_id: "change-review", decision: "denied" },
      { type: "done", finish_reason: "stop", conversation_id: "expert-chat" },
    ]));
    const { result } = renderHook(() => useGatewayChat({ projectId: "fixture-page" }));
    act(() => result.current.append("Update the instructions."));

    await waitFor(() => expect(result.current.messages).toContainEqual(expect.objectContaining({
      role: "notice", label: "Expert review outcome", content: "The instructions change was declined.",
    })));
    expect(result.current.pendingApprovals).toEqual([]);
  });

  it("places a confirmed instructions change in the current turn", async () => {
    sendMessageMock.mockImplementation(() => streamEvents([
      { type: "tool-call", id: "edit", name: "expert_change_instructions", input: {} },
      { type: "tool-result", id: "edit", status: "ok", output: { page_id: "fixture-page", updated: "Keep the first step brief." } },
      { type: "text-delta", delta: "We can use that next time." },
      { type: "done", finish_reason: "stop", conversation_id: "expert-chat" },
    ]));
    const { result } = renderHook(() => useGatewayChat({ projectId: "fixture-page" }));
    act(() => result.current.append("Update the instructions."));

    await waitFor(() => expect(result.current.messages.map(({ role, content }) => [role, content])).toEqual([
      ["user", "Update the instructions."],
      ["notice", "Updated: Keep the first step brief."],
      ["assistant", "We can use that next time."],
    ]));
  });

  it("waits for the owner's decision before saving an Expert draft", async () => {
    sendMessageMock.mockImplementation(() => streamEvents([{
      type: "approval-request",
      request_id: "expert-preview",
      tool_name: "expert_save_draft",
      summary: "Read the exact draft before saving.",
    }]));
    const { result } = renderHook(() => useGatewayChat());
    act(() => result.current.append("Write my Expert now."));
    await waitFor(() => expect(result.current.pendingApprovals).toHaveLength(1));
    expect(submitApprovalDecisionMock).not.toHaveBeenCalled();
    await act(() => result.current.resolveApproval("expert-preview", "denied"));
    expect(submitApprovalDecisionMock).toHaveBeenCalledWith("expert-preview", "denied");
  });

  it("keeps the save review visible when the draft gets its saved conversation ID", async () => {
    let finishTurn!: () => void;
    const ownerResponded = new Promise<void>((resolve) => { finishTurn = resolve; });
    sendMessageMock.mockImplementation(async function* () {
      yield { type: "approval-request", request_id: "draft-review", conversation_id: "created-chat",
        tool_name: "expert_save_draft", summary: "Review this Expert." };
      await ownerResponded;
      yield { type: "text-delta", delta: "The draft is ready.", conversation_id: "created-chat" };
      yield { type: "done", conversation_id: "created-chat", finish_reason: "stop" };
    });
    const { result, rerender } = renderHook<ReturnType<typeof useGatewayChat>, { conversationId: string | null }>(
      ({ conversationId }) =>
        useGatewayChat({ conversationId, draftKey: "create-page", projectId: "create-page" }),
      { initialProps: { conversationId: null } },
    );

    act(() => result.current.append("Write my Expert now."));
    await waitFor(() => expect(result.current.pendingApprovals).toHaveLength(1));
    rerender({ conversationId: "created-chat" });

    expect(result.current.isLoading).toBe(true);
    expect(result.current.pendingApprovals[0]?.requestId).toBe("draft-review");
    expect(submitApprovalDecisionMock).not.toHaveBeenCalled();
    await act(() => result.current.resolveApproval("draft-review", "approved"));
    expect(submitApprovalDecisionMock).toHaveBeenCalledWith("draft-review", "approved");

    finishTurn();
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.messages.map((message) => message.content)).toEqual([
      "Write my Expert now.", "The draft is ready.",
    ]);
  });

  it.each([
    ["ok", "expert-page", true],
    ["denied", "expert-page", false],
    ["ok", "different-page", false],
  ] as const)("uses the confirmed Expert save result (%s, %s)", async (status, resultPage, confirmed) => {
    let finishTurn!: () => void;
    const pendingFinish = new Promise<void>((resolve) => { finishTurn = resolve; });
    sendMessageMock.mockImplementation(async function* () {
      yield { type: "tool-call", id: "draft-save", name: "expert_save_draft", input: {} } as const;
      yield { type: "tool-result", id: "draft-save", status, output: { saved: true, page_id: resultPage } } as const;
      await pendingFinish;
      yield { type: "text-delta", delta: "Your Expert draft is ready for review." } as const;
      yield { type: "done", conversation_id: "expert-chat", finish_reason: "stop" } as const;
    });
    const onExpertDraftSaved = vi.fn();
    const { result } = renderHook(() => useGatewayChat({ projectId: "expert-page", onExpertDraftSaved }));
    act(() => result.current.append("Draft my Expert."));
    if (confirmed) {
      await waitFor(() => expect(onExpertDraftSaved).toHaveBeenCalledWith("expert-page"));
      expect(result.current.isLoading).toBe(true);
      expect(result.current.messages.map(({ role, content }) => [role, content])).toEqual([
        ["user", "Draft my Expert."],
        ["notice", "Your Expert is saved."],
      ]);
    }
    finishTurn();
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(onExpertDraftSaved).toHaveBeenCalledTimes(confirmed ? 1 : 0);
    expect(result.current.messages.some((message) => message.role === "assistant")).toBe(!confirmed);
  });

  it("handles /skills slash command without invoking message streaming", async () => {
    listSkillsMock.mockResolvedValue([
      {
        id: "plan",
        name: "Plan",
        description: "Planning helper",
        scope: "global",
        version: 1,
        status: "active",
        tags: [],
        updated_at: "2026-03-24T00:00:00.000Z",
      },
    ]);

    const { result } = renderHook(() => useGatewayChat({ conversationId: "conv-1" }));

    act(() => {
      result.current.append("/skills");
    });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(sendMessageMock).not.toHaveBeenCalled();
    expect(result.current.messages).toEqual([
      { id: "message-1", role: "user", content: "/skills", localCommand: true },
      {
        id: "message-2",
        role: "assistant",
        content: "Available skills:\n- plan: Plan",
      },
    ]);
  });

  it("maps /skill use to conversation skill bindings", async () => {
    getConversationSkillsMock.mockResolvedValue(["interview"]);
    updateConversationSkillsMock.mockResolvedValue(["interview", "plan"]);

    const { result } = renderHook(() => useGatewayChat({ conversationId: "conv-1" }));

    act(() => {
      result.current.append("/skill use plan");
    });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(updateConversationSkillsMock).toHaveBeenCalledWith(
      "conv-1",
      ["interview", "plan"],
      "slash"
    );
    expect(sendMessageMock).not.toHaveBeenCalled();
    expect(result.current.messages[1]?.content).toBe("Conversation skills updated:\n- interview\n- plan");
  });

  it("maps /project-skill use to project skill bindings", async () => {
    getProjectSkillsMock.mockResolvedValue([]);
    updateProjectSkillsMock.mockResolvedValue(["plan"]);

    const { result } = renderHook(() => useGatewayChat({ projectId: "project-1" }));

    act(() => {
      result.current.append("/project-skill use plan");
    });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(updateProjectSkillsMock).toHaveBeenCalledWith("project-1", ["plan"], "slash");
    expect(sendMessageMock).not.toHaveBeenCalled();
    expect(result.current.messages[1]?.content).toBe("Project skills updated:\n- plan");
  });

  it("clears transient chat runtime state when an explicit runtime reset is requested", async () => {
    sendMessageMock.mockImplementation(() =>
      streamEvents([
        {
          type: "error",
          code: "provider_error",
          message: "Provider credentials were rejected",
        },
      ])
    );

    const { result } = renderHook(() => useGatewayChat());

    act(() => {
      result.current.append("hello");
    });

    await waitFor(() => {
      expect(result.current.error?.message).toBe("Provider credentials were rejected");
    });

    act(() => {
      resetGatewayChatRuntime();
    });

    expect(result.current.error).toBeNull();
    expect(result.current.isLoading).toBe(false);
    expect(result.current.pendingApprovals).toEqual([]);
    expect(result.current.activity).toEqual([]);
  });
});
