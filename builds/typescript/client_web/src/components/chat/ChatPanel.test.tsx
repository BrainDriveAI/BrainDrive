import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import * as gatewayApi from "@/api/gateway-adapter";
import { ChatTurnError, type PendingApproval } from "@/api/types";
import type { Message } from "@/types/ui";

import ChatPanel from "./ChatPanel";

const useGatewayChatMock = vi.fn();

vi.mock("@/api/useGatewayChat", () => ({
  useGatewayChat: (...args: unknown[]) => useGatewayChatMock(...args),
}));

function makeHookState(overrides: Partial<{
  messages: Message[];
  isLoading: boolean;
  error: Error | null;
  errorCode: string | null;
  conversationId: string | null;
  toolStatus: string | null;
  pendingApprovals: PendingApproval[];
}> = {}) {
  return {
    messages: overrides.messages ?? [],
    isLoading: overrides.isLoading ?? false,
    error: overrides.error ?? null,
    errorCode: overrides.errorCode ?? null,
    conversationId: overrides.conversationId ?? null,
    toolStatus: overrides.toolStatus ?? null,
    pendingApprovals: overrides.pendingApprovals ?? [],
    activity: [],
    append: vi.fn(),
    resolveApproval: vi.fn(async () => undefined),
    stop: vi.fn(),
    startNewConversation: vi.fn(),
  };
}

describe("ChatPanel typing indicator behavior", () => {
  beforeEach(() => {
    useGatewayChatMock.mockReset();
  });

  it("delivers a local first-run request only once and only to its new Expert page", () => {
    const chat = makeHookState();
    useGatewayChatMock.mockReturnValue(chat);
    const takeInitialRequest = vi.fn<() => string | undefined>().mockReturnValueOnce("Make dinner");
    const creation = { pageId: "new-expert", firstRun: true, takeInitialRequest, onBack: vi.fn() };
    const props = { activeConversationId: null, activeProjectId: "new-expert", expertCreation: creation };
    const { rerender } = render(<ChatPanel {...props} activeProjectId="your-agent" />);
    expect(takeInitialRequest).not.toHaveBeenCalled();
    rerender(<ChatPanel {...props} expertCreation={{ ...creation, onOpenSettings: vi.fn() }} />);
    expect(takeInitialRequest).not.toHaveBeenCalled();
    rerender(<ChatPanel {...props} />);
    rerender(<ChatPanel {...props} />);
    expect(chat.append).toHaveBeenCalledExactlyOnceWith("Make dinner", {
      metadata: { expert_creation: { stage: "describe", action: "continue", available_actions: ["continue", "add_source"] } },
    });
  });

  it("dispatches an explicitly queued Agent request once only in its own conversation", () => {
    const chat = makeHookState();
    useGatewayChatMock.mockReturnValue(chat);
    const takeAgentRequest = vi.fn().mockReturnValueOnce("Plan a picnic");
    const onInitialAccepted = vi.fn();
    const props = { activeConversationId: null, activeProjectId: "your-agent", takeAgentRequest, onInitialAccepted };
    const { rerender } = render(<ChatPanel {...props} activeProjectId="other" />);
    expect(takeAgentRequest).not.toHaveBeenCalled();
    rerender(<ChatPanel {...props} contentOverride={<p>Connecting…</p>} />);
    expect(takeAgentRequest).not.toHaveBeenCalled();
    rerender(<ChatPanel {...props} />);
    rerender(<ChatPanel {...props} />);
    expect(chat.append).toHaveBeenCalledExactlyOnceWith("Plan a picnic", { metadata: undefined });
    expect(onInitialAccepted).toHaveBeenCalledOnce();
  });

  it("does not append a composer message when the host requires model setup", async () => {
    const user = userEvent.setup();
    const chat = makeHookState();
    const onSendMessage = vi.fn(() => false);
    useGatewayChatMock.mockReturnValue(chat);
    render(<ChatPanel activeConversationId={null} onSendMessage={onSendMessage} />);

    const composer = screen.getAllByPlaceholderText("Message your BrainDrive...")[0];
    await user.type(composer, "Help me plan a neighborhood cleanup.{enter}");

    expect(onSendMessage).toHaveBeenCalledOnce();
    expect(chat.append).not.toHaveBeenCalled();
    expect(composer).toHaveValue("");
  });

  it("authorizes one named skill from a typed request and passes pasted or quoted requests as ordinary chat", async () => {
    const user = userEvent.setup();
    const chat = makeHookState();
    const pageId = "c299d93d-10d0-4001-9d53-04331d45551d";
    const metadata = { project: pageId };
    const request = "Please remember how I sort my notes. Save a new skill called note-sort in this Expert: sort by date.";
    useGatewayChatMock.mockReturnValue(chat);
    render(<ChatPanel activeConversationId={null} activeProjectId={pageId} messageMetadata={metadata} canSaveExpertSkill />);
    const composer = screen.getAllByPlaceholderText("Message your BrainDrive...")[0];

    await user.type(composer, request + "{enter}");
    expect(chat.append).toHaveBeenNthCalledWith(1, request, {
      metadata: { ...metadata, expert_skill_action: { page_id: pageId, name: "note-sort" } },
    });

    await user.click(composer);
    await user.paste(request);
    await user.keyboard("{enter}");
    expect(chat.append).toHaveBeenNthCalledWith(2, request, { metadata });

    const quoted = `Summarize this example: "${request}"`;
    await user.type(composer, quoted + "{enter}");
    expect(chat.append).toHaveBeenNthCalledWith(3, quoted, { metadata });

    await user.type(composer, "Save that as a skill.{enter}");
    expect(chat.append).toHaveBeenNthCalledWith(4, "Save that as a skill.", {
      metadata: { ...metadata, expert_skill_action: { page_id: pageId } },
    });
  });

  it("uses the host's model check when starting an Expert chat", async () => {
    const user = userEvent.setup();
    const chat = makeHookState();
    const onSendMessage = vi.fn<() => boolean>().mockReturnValueOnce(false).mockReturnValue(true);
    const metadata = { project: "expert-page" };
    useGatewayChatMock.mockReturnValue(chat);
    render(<ChatPanel activeConversationId={null} activeProjectId={metadata.project} isEmpty
      messageMetadata={metadata} onSendMessage={onSendMessage} />);

    expect(chat.append).not.toHaveBeenCalled();
    const start = screen.getByRole("button", { name: "Let's get started" });
    await user.click(start);
    expect(onSendMessage).toHaveBeenCalledOnce();
    expect(chat.append).not.toHaveBeenCalled();
    await user.click(start);
    expect(chat.append).toHaveBeenCalledExactlyOnceWith("Let's get started", { metadata });
  });

  it("shows typing indicator before first assistant delta", () => {
    useGatewayChatMock.mockReturnValue(
      makeHookState({
        isLoading: true,
        messages: [{ id: "u-1", role: "user", content: "Tell me a joke" }],
      })
    );

    render(<ChatPanel activeConversationId={null} isEmpty={false} />);

    expect(screen.getByText("Thinking...")).toBeInTheDocument();
  });

  it("keeps typing indicator visible while assistant text is still streaming", () => {
    useGatewayChatMock.mockReturnValue(
      makeHookState({
        isLoading: true,
        messages: [
          { id: "u-1", role: "user", content: "Tell me a joke" },
          { id: "a-1", role: "assistant", content: "Why did the..." },
        ],
      })
    );

    render(<ChatPanel activeConversationId={null} isEmpty={false} />);

    expect(screen.getByText("Thinking...")).toBeInTheDocument();
  });

  it("shows the context disclosure inline as a status", () => {
    const message = "BrainDrive summarized earlier messages for this reply. Your full chat is still here.";
    useGatewayChatMock.mockReturnValue(makeHookState({
      messages: [
        { id: "user-turn", role: "user", content: "Continue with the plan." },
        { id: "context-summarized", role: "notice", presentation: "context-notice", content: message },
        { id: "assistant-turn", role: "assistant", content: "Here's the next step." },
      ],
    }));
    render(<ChatPanel activeConversationId={null} isEmpty={false} />);
    const notice = screen.getByText(message);
    expect(notice).toHaveAttribute("role", "status");
    expect(notice.previousElementSibling).toHaveTextContent("Continue with the plan.");
    expect(notice.nextElementSibling).toHaveTextContent("Here's the next step.");
    expect(screen.queryByRole("button", { name: "Start New Conversation" })).not.toBeInTheDocument();
  });

  it("does not expose fresh conversation actions for overflow errors", () => {
    useGatewayChatMock.mockReturnValue(
      makeHookState({
        messages: [{ id: "u-1", role: "user", content: "Continue from this prompt" }],
        error: new Error("This session has gotten long."),
        errorCode: "context_overflow",
      })
    );

    render(<ChatPanel activeConversationId={null} isEmpty={false} />);

    expect(screen.queryByRole("button", { name: "Start New Conversation" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Continue in New Conversation" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Open Settings" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Try Again" })).not.toBeInTheDocument();
  });

  it("offers model selection to recover from an unknown context limit", () => {
    const onOpenSettings = vi.fn();
    useGatewayChatMock.mockReturnValue(makeHookState({
      error: new Error("BrainDrive could not determine a safe context size for the selected model. Choose a model with a known limit or configure its limit, then try again."),
      errorCode: "context_limit_unknown",
    }));

    render(<ChatPanel activeConversationId={null} isEmpty={false} onOpenSettings={onOpenSettings} />);

    expect(screen.getByText(/Choose another model in AI Models and try again/u)).toBeInTheDocument();
    expect(screen.queryByText(/configure its limit/u)).not.toBeInTheDocument();
    expect(screen.queryByText(/connection was interrupted/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Open AI Models" }));
    expect(onOpenSettings).toHaveBeenCalledOnce();
  });

  it("shows the builder's failed first request in the question area and retries it once", async () => {
    const user = userEvent.setup();
    const original = "Help me grow herbs on a balcony.";
    const message = "BrainDrive could not determine a safe context size for the selected model.";
    const onOpenSettings = vi.fn();
    const state = makeHookState({
      conversationId: "builder-chat",
      messages: [{ id: "user-1", role: "user", content: original }],
      error: new ChatTurnError({
        id: "builder-1", user_message_id: "user-1", code: "context_limit_unknown", message, retryable: true,
      }),
    });
    useGatewayChatMock.mockReturnValue(state);
    render(<ChatPanel activeConversationId={null} activeProjectId="expert-draft"
      expertCreation={{ onBack: vi.fn() }} onOpenSettings={onOpenSettings} />);

    const builder = within(screen.getByRole("region", { name: "Create an Expert" }));
    expect(builder.getByText(/Choose another model in AI Models and try again/u)).toHaveFocus();
    expect(builder.queryByRole("textbox", { name: "Your answer" })).not.toBeInTheDocument();
    expect(builder.getByText(original)).toBeVisible();
    await user.click(builder.getByRole("button", { name: "Open AI Models" }));
    expect(onOpenSettings).toHaveBeenCalledOnce();
    await user.click(builder.getByRole("button", { name: "Try Again" }));
    expect(state.append).toHaveBeenCalledExactlyOnceWith(original, {
      metadata: undefined, retryFailureId: "builder-1", echoUserMessage: false,
    });
  });

  it("lets the owner edit the submitted request after dismissing an error with no reply", async () => {
    const user = userEvent.setup();
    const original = "Help me grow herbs on a balcony.";
    const state = makeHookState({
      conversationId: "builder-chat",
      messages: [{ id: "user-1", role: "user", content: original }],
      error: new ChatTurnError({
        id: "builder-1", user_message_id: "user-1", code: "context_limit_unknown",
        message: "The context size is unknown.", retryable: true,
      }),
    });
    useGatewayChatMock.mockReturnValue(state);
    render(<ChatPanel activeConversationId={null} activeProjectId="expert-draft" expertCreation={{ onBack: vi.fn() }} />);

    await user.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByRole("textbox", { name: "Your answer" })).not.toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Your request" })).toHaveValue(original);
    expect(screen.queryByRole("button", { name: "Draft Expert" })).not.toBeInTheDocument();
    expect(state.append).not.toHaveBeenCalled();
  });

  it("distinguishes an unreachable provider from the unknown-context error", () => {
    useGatewayChatMock.mockReturnValue(makeHookState({
      error: new ChatTurnError({
        id: "failure-1", user_message_id: "user-1", code: "provider_error", reason: "provider_unreachable",
        message: "BrainDrive could not reach the provider.", retryable: true,
      }),
      errorCode: "provider_error",
    }));

    render(<ChatPanel activeConversationId={null} isEmpty={false} onOpenSettings={vi.fn()} />);

    expect(screen.getByText(/couldn't reach the selected provider/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open Settings" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Open AI Models" })).not.toBeInTheDocument();
  });

  it("treats provider timeout messages as provider errors regardless of casing", () => {
    const onOpenSettings = vi.fn();
    const hookState = makeHookState({
      messages: [{ id: "u-1", role: "user", content: "Please build my finance plan." }],
      error: new ChatTurnError({
        id: "failure-1", user_message_id: "original-1", retryable: true, code: "provider_error",
        message: "Provider did not respond in time.\nWhat to check:\n1. Retry the request.",
      }),
      errorCode: "provider_error",
      conversationId: "conversation-1",
    });
    useGatewayChatMock.mockReturnValue(hookState);

    render(<ChatPanel activeConversationId={null} isEmpty={false} onOpenSettings={onOpenSettings} />);

    expect(screen.getByText(/The model connection was interrupted/)).toBeInTheDocument();
    expect(screen.queryByText(/Provider did not respond in time/)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open Settings" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Try Again" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Try Again" }));

    expect(hookState.append).toHaveBeenCalledWith("Please build my finance plan.", {
      metadata: undefined,
      retryFailureId: "failure-1",
      echoUserMessage: false,
    });
  });

  it("restores an unsaved plan and retries the original request after reopening the chat", async () => {
    const user = userEvent.setup();
    const content = "Save the walking plan.";
    const messages: Message[] = [
      { id: "user-1", role: "user", content },
      { id: "assistant-1", role: "assistant", content: "I am drafting your plan." },
    ];
    const hookState = makeHookState({ messages, conversationId: "fitness-chat" });
    useGatewayChatMock.mockReturnValue(hookState);
    const getConversation = vi.spyOn(gatewayApi, "getConversation").mockResolvedValueOnce({
      id: "fitness-chat", title: null, created_at: "", updated_at: "",
      messages: messages.map(({ id, role, content }) => ({ id, role: role as "user" | "assistant", content })),
      turn_failures: [{
        id: "save-failure", user_message_id: "user-1", code: "tool_error", reason: "page_save",
        message: "The plan changes are still unsaved.", retryable: true,
        page_save: { draft: "Walk 20 minutes on Tuesday." },
      }],
    });
    try {
      render(<ChatPanel activeConversationId="fitness-chat" isEmpty={false} />);

      expect(await screen.findByText("The plan changes are still unsaved.")).toBeInTheDocument();
      await user.click(screen.getByText("View unsaved draft edits"));
      expect(screen.getByText("Walk 20 minutes on Tuesday.")).toBeVisible();
      await user.click(screen.getByRole("button", { name: "Retry save" }));
      expect(hookState.append).toHaveBeenCalledWith(content, {
        metadata: undefined, retryFailureId: "save-failure", echoUserMessage: false,
      });
    } finally {
      getConversation.mockRestore();
    }
  });

  it("does not offer a fresh conversation action for normal existing history", () => {
    const hookState = makeHookState({
      messages: [
        { id: "u-1", role: "user", content: "I want to work on career planning." },
        { id: "a-1", role: "assistant", content: "Let's start with your current role." },
      ],
    });
    useGatewayChatMock.mockReturnValue(hookState);

    render(
      <ChatPanel
        activeConversationId="conversation-1"
        isEmpty={false}
      />
    );

    expect(screen.queryByRole("button", { name: "Start New Conversation" })).not.toBeInTheDocument();
    expect(hookState.startNewConversation).not.toHaveBeenCalled();
  });

  it("keeps the save confirmation visible and hides only outdated creation approvals", () => {
    useGatewayChatMock.mockReturnValue(makeHookState({
      messages: [{ id: "saved", role: "notice", content: "Your Expert is saved.", presentation: "expert-saved" }],
      pendingApprovals: [
        { requestId: "old-draft", toolName: "expert_save_draft", summary: "An outdated proposal", createdAt: "" },
        { requestId: "other-action", toolName: "memory_write", summary: "Write a separate note", createdAt: "" },
      ],
    }));

    render(<ChatPanel activeConversationId={null} activeProjectId="expert-page" expertPageSaved
      onOpenExpertSettings={() => {}} />);

    expect(screen.getAllByRole("heading", { name: "Your Expert is saved." })).toHaveLength(1);
    expect(screen.queryByRole("heading", { name: "Save this Expert?" })).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Approve this action?" })).toBeInTheDocument();
  });

  it.each([
    { name: "Renamed Workshop", heading: "Make a paper craft", welcome: { title: "Make a paper craft", description: "Start with the paper you have." } },
    { name: "Finance", heading: "What would you like to work on?", welcome: undefined },
  ])("starts the $name chat with its package welcome or the standard greeting", ({ name, heading, welcome }) => {
    const hookState = makeHookState();
    useGatewayChatMock.mockReturnValue(hookState);

    render(<ChatPanel activeConversationId={null} activeProjectId="expert-page" activeProjectName={name} expertWelcome={welcome} isEmpty />);

    expect(screen.getByRole("heading", { name: heading })).toBeInTheDocument();
    if (welcome) expect(screen.getByText(welcome.description)).toBeInTheDocument();
    expect(screen.getAllByPlaceholderText("Message your BrainDrive...").length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: "Let's get started" }));
    expect(hookState.append).toHaveBeenCalledWith("Let's get started", { metadata: undefined });
  });

  it("does not expose retired document upload controls", () => {
    const hookState = makeHookState();
    useGatewayChatMock.mockReturnValue(hookState);

    const { container } = render(
      <ChatPanel
        activeConversationId={null}
        activeProjectId="finance"
        isEmpty={false}
      />
    );

    expect(container.querySelector('input[type="file"]')).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Attach file" })).not.toBeInTheDocument();
    expect(screen.queryByText(/Drop file here/)).not.toBeInTheDocument();
  });

  it.each([true, false])("sends the owner's real answer with an authored welcome (clicked Start: %s)", (clickStart) => {
    const hookState = makeHookState();
    useGatewayChatMock.mockReturnValue(hookState);
    const metadata = { project: "expert-page" };
    const onSendMessage = vi.fn();
    render(<ChatPanel activeConversationId={null} activeProjectId="expert-page" isEmpty onSendMessage={onSendMessage}
      messageMetadata={metadata} expertWelcome={{
        title: "Welcome to Finance",
        description: "Start with a goal.",
        opening_question: "What would you most like your money to make possible?",
      }} />);

    expect(screen.queryByRole("article", { name: "Expert opening question" })).not.toBeInTheDocument();
    const start = screen.getByRole("button", { name: "Let's get started" });
    const composer = screen.getAllByPlaceholderText("Message your BrainDrive...")[0];
    if (clickStart) {
      fireEvent.click(start);
      expect(composer).toHaveFocus();
      expect(start).not.toBeInTheDocument();
      expect(screen.getByRole("article", { name: "Expert opening question" })).toHaveTextContent("What would you most like your money to make possible?");
    }
    expect(onSendMessage).not.toHaveBeenCalled();
    expect(hookState.append).not.toHaveBeenCalled();
    fireEvent.change(composer, { target: { value: "I want to build an emergency fund." } });
    fireEvent.keyDown(composer, { key: "Enter" });
    expect(onSendMessage).toHaveBeenCalledOnce();
    expect(hookState.append).toHaveBeenCalledExactlyOnceWith("I want to build an emergency fund.", clickStart
      ? { metadata: { ...metadata, expert_opening: true }, openingQuestion: "What would you most like your money to make possible?" }
      : { metadata });
  });

  it("shows only the Your Agent title in the current place header", () => {
    useGatewayChatMock.mockReturnValue(makeHookState());

    render(<ChatPanel activeConversationId={null} activeProjectId="your-agent" isEmpty />);

    expect(screen.getByLabelText("Current place")).toHaveTextContent(/^Your Agent$/);
  });

  it("shows the current page and sends the same interface context with a message", async () => {
    const user = userEvent.setup();
    const hookState = makeHookState();
    useGatewayChatMock.mockReturnValue(hookState);

    render(
      <ChatPanel
        activeConversationId={null}
        activeProjectId="finance"
        activeProjectName="Finance"
        isEmpty={false}
        messageMetadata={{
          client: "web",
          project: "finance",
          interface_context: {
            location: "page",
            screen: "conversation",
            page: { id: "finance", name: "Your Finance" },
          },
        }}
      />
    );

    expect(screen.getByLabelText("Current place")).toHaveTextContent(
      "Your Finance"
    );

    await user.type(screen.getAllByPlaceholderText("Message your BrainDrive...")[0]!, "Keep me oriented.");
    await user.click(screen.getAllByRole("button", { name: "Send message" })[0]!);

    expect(hookState.append).toHaveBeenCalledWith("Keep me oriented.", {
      metadata: {
        client: "web",
        project: "finance",
        interface_context: {
          location: "page",
          screen: "conversation",
          page: { id: "finance", name: "Your Finance" },
        },
      },
    });
  });

  it("ignores dropped files and sends only typed chat text", async () => {
    const user = userEvent.setup();
    const hookState = makeHookState();
    useGatewayChatMock.mockReturnValue(hookState);

    const { container } = render(
      <ChatPanel
        activeConversationId={null}
        activeProjectId="finance"
        isEmpty={false}
      />
    );

    fireEvent.drop(container.firstElementChild ?? document.body, {
      dataTransfer: {
        files: [new File(["Date,Amount"], "statement.csv", { type: "text/csv" })],
      },
    });
    expect(screen.queryByText(/statement.csv/)).not.toBeInTheDocument();

    await user.type(screen.getAllByPlaceholderText("Message your BrainDrive...")[0]!, "Use ordinary chat.");
    await user.click(screen.getAllByRole("button", { name: "Send message" })[0]!);

    expect(hookState.append).not.toHaveBeenCalledWith(
      expect.stringContaining("statement.csv"),
      expect.any(Object)
    );
    expect(hookState.append).toHaveBeenCalledWith("Use ordinary chat.", expect.any(Object));
  });
});
