import { useEffect, useLayoutEffect, useRef, useState } from "react";

import type { Message } from "@/types/ui";

import {
  getConversationSkills,
  getProjectSkills,
  listSkills,
  sendMessage,
  submitApprovalDecision,
  updateConversationSkills,
  updateProjectSkills,
} from "./gateway-adapter";
import { ChatTurnError, type ActivityEvent, type ApprovalDecision, type ContextNoticeEvent, type PendingApproval } from "./types";
import { expertSkillNotice, pageWorkNotice } from "./page-work-notice";

const EMPTY_MESSAGES: Message[] = [];
const EMPTY_ACTIVITY: ActivityEvent[] = [];
const EMPTY_APPROVALS: PendingApproval[] = [];
const MAX_ACTIVITY_EVENTS = 30;
const GATEWAY_CHAT_RUNTIME_RESET_EVENT = "braindrive:gateway-chat-runtime-reset";
const contextNoticeContent: Record<ContextNoticeEvent["action"], string> = {
  summarized: "BrainDrive summarized earlier messages for this reply. Your full chat is still here.",
  omitted: "Some earlier messages are outside the AI’s current context. Your full chat is still here.",
};

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

function toError(error: unknown): Error {
  if (error instanceof Error) {
    return error;
  }

  return new Error(String(error));
}

type ConversationState = {
  messages: Message[];
  isLoading: boolean;
  error: Error | null;
  errorCode: string | null;
  toolStatus: string | null;
  pendingApprovals: PendingApproval[];
  activity: ActivityEvent[];
  conversationId: string | null;
  abortController: AbortController | null;
  requestToken: number;
  messageCounter: number;
  activityCounter: number;
};

// Background conversation states â€” persists across hook re-renders
const backgroundStates = new Map<string, ConversationState>();

// Active background streams â€” update their cached state as events arrive
const backgroundStreams = new Map<string, { cacheKey: string }>();

export function resetGatewayChatRuntime(): void {
  for (const state of backgroundStates.values()) {
    state.abortController?.abort();
  }

  backgroundStates.clear();
  backgroundStreams.clear();

  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(GATEWAY_CHAT_RUNTIME_RESET_EVENT));
  }
}

type UseGatewayChatOptions = {
  conversationId?: string | null;
  projectId?: string | null;
  initialMessages?: Message[];
  draftKey?: string | null;
  onExpertDraftSaved?: (pageId: string) => void;
};

type AppendOptions = {
  metadata?: Record<string, unknown>;
  openingQuestion?: string;
  retryFailureId?: string;
  echoUserMessage?: boolean;
};

export function useGatewayChat(options: UseGatewayChatOptions = {}): {
  messages: Message[];
  isLoading: boolean;
  error: Error | null;
  errorCode: string | null;
  conversationId: string | null;
  toolStatus: string | null;
  pendingApprovals: PendingApproval[];
  activity: ActivityEvent[];
  append: (content: string, options?: AppendOptions) => void;
  resolveApproval: (requestId: string, decision: ApprovalDecision) => Promise<void>;
  stop: (expectedProjectId?: string) => void;
  startNewConversation: () => void;
} {
  const externalConversationId = options.conversationId ?? null;
  const externalProjectId = options.projectId ?? null;
  const externalMessages = options.initialMessages ?? EMPTY_MESSAGES;
  const draftKey = options.draftKey ?? null;
  const onExpertDraftSaved = options.onExpertDraftSaved;

  // Use a project-scoped key for draft chats so separate projects do not share the same draft.
  const draftCacheKey = draftKey ? `__draft__:${draftKey}` : "__draft__";
  const cacheKey = externalConversationId ?? draftCacheKey;

  // Check if there's a background state for this conversation
  const cached = backgroundStates.get(cacheKey);

  const [messages, setMessages] = useState<Message[]>(cached?.messages ?? externalMessages);
  const [isLoading, setIsLoading] = useState(cached?.isLoading ?? false);
  const [error, setError] = useState<Error | null>(cached?.error ?? null);
  const [errorCode, setErrorCode] = useState<string | null>(cached?.errorCode ?? null);
  const [conversationId, setConversationId] = useState<string | null>(
    cached?.conversationId ?? externalConversationId
  );
  const [toolStatus, setToolStatus] = useState<string | null>(cached?.toolStatus ?? null);
  const [pendingApprovals, setPendingApprovals] = useState<PendingApproval[]>(
    cached?.pendingApprovals ?? EMPTY_APPROVALS
  );
  const [activity, setActivity] = useState<ActivityEvent[]>(cached?.activity ?? EMPTY_ACTIVITY);

  const abortControllerRef = useRef<AbortController | null>(cached?.abortController ?? null);
  const requestTokenRef = useRef(cached?.requestToken ?? 0);
  const messageCounterRef = useRef(cached?.messageCounter ?? 0);
  const activityCounterRef = useRef(cached?.activityCounter ?? 0);
  const conversationIdRef = useRef<string | null>(cached?.conversationId ?? externalConversationId);
  const projectIdRef = useRef<string | null>(externalProjectId);
  const cacheKeyRef = useRef(cacheKey);
  const confirmedOwnerWorkRef = useRef(false);

  useEffect(() => {
    projectIdRef.current = externalProjectId;
  }, [externalProjectId]);

  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }

    function handleRuntimeReset() {
      requestTokenRef.current += 1;
      abortControllerRef.current?.abort();
      abortControllerRef.current = null;

      setIsLoading(false);
      setError(null);
      setErrorCode(null);
      setToolStatus(null);
      setPendingApprovals([]);
      setActivity([]);
    }

    window.addEventListener(GATEWAY_CHAT_RUNTIME_RESET_EVENT, handleRuntimeReset);
    return () => {
      window.removeEventListener(GATEWAY_CHAT_RUNTIME_RESET_EVENT, handleRuntimeReset);
    };
  }, []);

  // Save the outgoing conversation and restore the incoming one before paint.
  useLayoutEffect(() => {
    const prevKey = cacheKeyRef.current;

    // Once the project list discovers this draft's saved ID, keep its live turn
    // and any approval on screen. Only a different conversation needs a reset.
    if (prevKey === draftCacheKey && externalConversationId && externalConversationId === conversationIdRef.current) {
      const stream = backgroundStreams.get(prevKey);
      if (stream) {
        backgroundStreams.delete(prevKey);
        stream.cacheKey = cacheKey;
        backgroundStreams.set(cacheKey, stream);
      }
      cacheKeyRef.current = cacheKey;
      return;
    }

    // Save current state to background cache (stream keeps running)
    if (prevKey !== cacheKey) {
      backgroundStates.set(prevKey, {
        messages: messages,
        isLoading,
        error,
        errorCode,
        toolStatus,
        pendingApprovals,
        activity,
        conversationId,
        abortController: abortControllerRef.current,
        requestToken: requestTokenRef.current,
        messageCounter: messageCounterRef.current,
        activityCounter: activityCounterRef.current,
      });
    }

    cacheKeyRef.current = cacheKey;
    confirmedOwnerWorkRef.current = false;

    // Restore from cache if available, otherwise use external props
    const restored = backgroundStates.get(cacheKey);
    if (restored) {
      setMessages(restored.messages);
      setIsLoading(restored.isLoading);
      setError(restored.error);
      setErrorCode(restored.errorCode);
      setToolStatus(restored.toolStatus);
      setPendingApprovals(restored.pendingApprovals);
      setActivity(restored.activity);
      setConversationId(restored.conversationId);
      abortControllerRef.current = restored.abortController;
      requestTokenRef.current = restored.requestToken;
      messageCounterRef.current = restored.messageCounter;
      activityCounterRef.current = restored.activityCounter;
      conversationIdRef.current = restored.conversationId;
      backgroundStates.delete(cacheKey);
    } else {
      // Start empty when switching conversations; externalMessages can be stale
      // from the previous project's history that has not cleared yet. A later
      // effect repopulates the correct history once async fetch completes.
      setMessages(EMPTY_MESSAGES);
      setIsLoading(false);
      setError(null);
      setErrorCode(null);
      setToolStatus(null);
      setPendingApprovals([]);
      setActivity([]);
      setConversationId(externalConversationId);
      abortControllerRef.current = null;
      requestTokenRef.current = 0;
      messageCounterRef.current = 0;
      activityCounterRef.current = 0;
      conversationIdRef.current = externalConversationId;
    }
  }, [cacheKey]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (
      externalConversationId !== null &&
      !isLoading &&
      messages.length === 0 &&
      externalMessages.length > 0
    ) {
      setMessages(externalMessages);
    }
  }, [externalConversationId, externalMessages, isLoading, messages.length]);

  function nextMessageId(): string {
    messageCounterRef.current += 1;
    return `message-${messageCounterRef.current}`;
  }

  function nextActivityId(): string {
    activityCounterRef.current += 1;
    return `activity-${activityCounterRef.current}`;
  }

  function updateConversationId(nextConversationId: string | undefined) {
    if (!nextConversationId) {
      return;
    }

    conversationIdRef.current = nextConversationId;
    setConversationId(nextConversationId);
  }

  function stop(expectedProjectId?: string) {
    if (expectedProjectId !== undefined && projectIdRef.current !== expectedProjectId) return;
    requestTokenRef.current += 1;
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    setIsLoading(false);
    setPendingApprovals([]);
    setToolStatus(null);
  }

  function startNewConversation() {
    requestTokenRef.current += 1;
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    backgroundStreams.delete(cacheKeyRef.current);
    backgroundStates.delete(cacheKeyRef.current);

    setMessages(EMPTY_MESSAGES);
    setIsLoading(false);
    setError(null);
    setErrorCode(null);
    setToolStatus(null);
    setPendingApprovals([]);
    setActivity([]);
    setConversationId(null);

    conversationIdRef.current = null;
    confirmedOwnerWorkRef.current = false;
    messageCounterRef.current = 0;
    activityCounterRef.current = 0;
  }

  async function resolveApproval(requestId: string, decision: ApprovalDecision): Promise<void> {
    // Capture the tool name before removing the approval so we can show
    // a user-friendly status ("Writing to your library...") instead of "Approval approved"
    const approvalToolName = pendingApprovals.find((a) => a.requestId === requestId)?.toolName;
    await submitApprovalDecision(requestId, decision);
    setPendingApprovals((current) => current.filter((approval) => approval.requestId !== requestId));
    setToolStatus(decision === "approved" && approvalToolName ? approvalToolName : null);
  }

  function append(content: string, options?: AppendOptions) {
    const trimmed = options?.retryFailureId ? content : content.trim();
    if (trimmed === "") {
      return;
    }

    const echoUserMessage = options?.echoUserMessage ?? true;
    const slashCommand = options?.retryFailureId ? null : parseSlashSkillCommand(trimmed);
    if (slashCommand) {
      const userMessage: Message = {
        id: nextMessageId(),
        role: "user",
        content: trimmed,
        localCommand: true,
      };

      setError(null);
      setErrorCode(null);
      setIsLoading(true);
      setToolStatus("Running slash command...");
      if (echoUserMessage) {
        setMessages((current) => [...current, userMessage]);
      }

      void (async () => {
        try {
          const responseText = await executeSlashSkillCommand(
            slashCommand,
            conversationIdRef.current,
            projectIdRef.current
          );
          const assistantMessage: Message = {
            id: nextMessageId(),
            role: "assistant",
            content: responseText,
          };
          setMessages((current) => [...current, assistantMessage]);
          setToolStatus(null);
        } catch (error) {
          setError(toError(error));
          setErrorCode(null);
          setToolStatus(null);
        } finally {
          setIsLoading(false);
        }
      })();

      return;
    }

    requestTokenRef.current += 1;
    const requestToken = requestTokenRef.current;
    const stream = { cacheKey: cacheKeyRef.current };
    const requestProjectId = projectIdRef.current;

    abortControllerRef.current?.abort();

    const controller = new AbortController();
    abortControllerRef.current = controller;

    const userMessage: Message = {
      id: nextMessageId(),
      role: "user",
      content: trimmed,
      ...(options?.openingQuestion ? { openingQuestion: options.openingQuestion } : {}),
    };
    let replyMessageId = nextMessageId();

    setError(null);
    setErrorCode(null);
    setIsLoading(true);
    if (echoUserMessage) {
      setMessages((current) => [...current, userMessage]);
    }

    // Track this as a background stream so state updates route correctly
    backgroundStreams.set(stream.cacheKey, stream);

    void (async () => {
      // Helper: update state either directly (if active) or in background cache
      function isActive() {
        return cacheKeyRef.current === stream.cacheKey;
      }

      function updateBackground(updater: (state: ConversationState) => Partial<ConversationState>) {
        const bg = backgroundStates.get(stream.cacheKey);
        if (bg) {
          Object.assign(bg, updater(bg));
        }
      }

      function recordActivity(entry: Omit<ActivityEvent, "id" | "createdAt">) {
        const nextEvent: ActivityEvent = {
          id: nextActivityId(),
          createdAt: new Date().toISOString(),
          ...entry,
        };

        if (isActive()) {
          setActivity((current) => appendActivity(current, nextEvent));
          return;
        }

        updateBackground((bg) => ({
          activity: appendActivity(bg.activity, nextEvent),
        }));
      }

      function addPendingApproval(approval: PendingApproval) {
        if (isActive()) {
          setPendingApprovals((current) => {
            if (current.some((entry) => entry.requestId === approval.requestId)) {
              return current;
            }
            return [...current, approval];
          });
          return;
        }

        updateBackground((bg) => {
          if (bg.pendingApprovals.some((entry) => entry.requestId === approval.requestId)) {
            return {};
          }
          return {
            pendingApprovals: [...bg.pendingApprovals, approval],
          };
        });
      }

      function removePendingApproval(requestId: string) {
        if (isActive()) {
          setPendingApprovals((current) =>
            current.filter((approval) => approval.requestId !== requestId)
          );
          return;
        }

        updateBackground((bg) => ({
          pendingApprovals: bg.pendingApprovals.filter(
            (approval) => approval.requestId !== requestId
          ),
        }));
      }

      const pendingToolCalls = new Map<string, string>();
      const approvalTools = new Map<string, string>();

      function appendMessage(message: Message) {
        if (isActive()) setMessages((current) => [...current, message]);
        else updateBackground((background) => ({ messages: [...background.messages, message] }));
      }

      function appendNotice(
        id: string,
        content: string,
        label?: string,
        presentation?: "expert-saved" | "review",
      ) {
        appendMessage({ id, role: "notice", content, label, ...(presentation ? { presentation } : {}) });
      }

      function addContextNotice(action: ContextNoticeEvent["action"] | "legacy", content: string) {
        const id = `context-notice-${action}`;
        const notice: Message = { id, content, role: "notice", presentation: "context-notice" };
        function placeNotice(current: Message[]) {
          if (current.some((message) => message.role === "notice" && message.presentation === "context-notice"
            && (message.id === id || action === "legacy"))) return current;

          const turn = echoUserMessage ? userMessage : current.filter((message) => message.role === "user").at(-1);
          const turnIndex = current.findIndex((message) => message.id === turn?.id);
          // Continuation events can arrive after part of the reply. Keep the notice with its prompt.
          const afterNotices = current.findIndex((message, index) => index > turnIndex &&
            (message.role !== "notice" || message.presentation !== "context-notice"));
          const index = turnIndex === -1 || afterNotices === -1 ? current.length : afterNotices;
          return [...current.slice(0, index), notice, ...current.slice(index)];
        }

        if (isActive()) setMessages(placeNotice);
        else updateBackground((bg) => ({ messages: placeNotice(bg.messages) }));
      }

      let assistantResponseStarted = false;
      let confirmedSavedWork = false;
      let confirmedExpertSave = false;
      let legacyContextNotice: string | undefined;

      function appendFailureRecoveryMessage() {
        const assistantMessageId = replyMessageId;
        const recoveryMessage: Message = {
          id: assistantMessageId,
          role: "assistant",
          content: buildFailureRecoveryMessage(confirmedSavedWork || confirmedOwnerWorkRef.current),
        };

        if (isActive()) {
          setMessages((current) => {
            const existing = current.find((message) => message.id === assistantMessageId);
            if (existing) {
              return current.map((message) =>
                message.id === assistantMessageId ? { ...message, content: recoveryMessage.content } : message
              );
            }
            return [...current, recoveryMessage];
          });
          return;
        }

        updateBackground((bg) => {
          const existing = bg.messages.find((message) => message.id === assistantMessageId);
          if (existing) {
            return {
              messages: bg.messages.map((message) =>
                message.id === assistantMessageId ? { ...message, content: recoveryMessage.content } : message
              ),
            };
          }
          return { messages: [...bg.messages, recoveryMessage] };
        });
      }

      try {
        for await (const event of sendMessage(conversationIdRef.current, trimmed, {
          signal: controller.signal,
          metadata: options?.metadata,
          ...(options?.retryFailureId ? { retryFailureId: options.retryFailureId } : {}),
          onContextWarning: (warning) => {
            if (warning.managed) legacyContextNotice = warning.message;
          },
        })) {
          if (requestToken !== requestTokenRef.current && isActive()) {
            return;
          }

          // Check if this stream's conversation was backgrounded
          if (backgroundStreams.get(stream.cacheKey) !== stream) {
            return; // superseded by a newer request
          }

          if (event.conversation_id) {
            if (isActive()) {
              updateConversationId(event.conversation_id);
            } else {
              updateBackground(() => ({ conversationId: event.conversation_id! }));
            }
          }

          switch (event.type) {
            case "context_notice":
              legacyContextNotice = undefined;
              addContextNotice(event.action, contextNoticeContent[event.action]);
              break;
            case "text-delta": {
              const assistantMessageId = replyMessageId;
              if (event.delta.trim().length > 0) {
                assistantResponseStarted = true;
              }
              // The save receipt is the visible conclusion of the creation turn.
              if (confirmedExpertSave) break;
              if (isActive()) {
                setToolStatus(null);
                setMessages((current) => {
                  const assistantIndex = current.findIndex(
                    (message) => message.id === assistantMessageId
                  );

                  if (assistantIndex === -1) {
                    return [
                      ...current,
                      {
                        id: assistantMessageId,
                        role: "assistant",
                        content: event.delta
                      }
                    ];
                  }

                  return current.map((message) =>
                    message.id === assistantMessageId
                      ? { ...message, content: `${message.content}${event.delta}` }
                      : message
                  );
                });
              } else {
                updateBackground((bg) => {
                  const existing = bg.messages.find((m) => m.id === assistantMessageId);
                  if (!existing) {
                    return {
                      toolStatus: null,
                      messages: [...bg.messages, { id: assistantMessageId, role: "assistant" as const, content: event.delta }]
                    };
                  }
                  return {
                    toolStatus: null,
                    messages: bg.messages.map((m) =>
                      m.id === assistantMessageId
                        ? { ...m, content: `${m.content}${event.delta}` }
                        : m
                    )
                  };
                });
              }
              break;
            }
            case "done":
              if (legacyContextNotice) addContextNotice("legacy", legacyContextNotice);
              if (isActive()) {
                setToolStatus(null);
                setError(null);
                setErrorCode(null);
                updateConversationId(event.conversation_id);
              } else {
                updateBackground(() => ({
                  toolStatus: null,
                  isLoading: false,
                  error: null,
                  errorCode: null,
                  conversationId: event.conversation_id ?? null,
                }));
              }
              return;
            case "error": {
              const turnError = event.failure ? new ChatTurnError(event.failure) : new Error(event.message);
              if (!assistantResponseStarted && !event.failure) {
                appendFailureRecoveryMessage();
              }
              if (isActive()) {
                setToolStatus(null);
                setError(turnError);
                setErrorCode(event.code);
              } else {
                updateBackground(() => ({
                  toolStatus: null,
                  isLoading: false,
                  error: turnError,
                  errorCode: event.code,
                }));
              }
              return;
            }
            case "tool-call":
              pendingToolCalls.set(event.id, event.name);
              if (isActive()) {
                setToolStatus(event.name ?? null);
              } else {
                updateBackground(() => ({ toolStatus: event.name ?? null }));
              }
              recordActivity({
                type: "tool-call",
                message: `Requested ${humanizeToolName(event.name)}`,
              });
              break;
            case "tool-result": {
              const toolName = pendingToolCalls.get(event.id);
              const { output } = event;
              const note = pageWorkNotice(toolName, event.status, output);
              if (note) {
                const id = `saved-${userMessage.id}-${event.id}`;
                appendMessage({
                  id, role: "notice", content: note.content,
                  ...(note.save ? { pageWork: { ...note.save, turnId: userMessage.id } } : {}),
                });
                // A later text segment belongs after this receipt, as it does in saved history.
                replyMessageId = `assistant-after-${id}`;
              }
              const skill = expertSkillNotice(toolName, event.status, output);
              if (skill) appendNotice(`saved-${event.id}`, skill, "Saved Expert skill");
              if (event.status === "error" && (toolName === "expert_change_instructions"
                  || (toolName === "expert_save_draft" && !confirmedExpertSave))) {
                appendNotice(`failed-${event.id}`, toolName === "expert_change_instructions"
                  ? "BrainDrive couldn’t save the change to this Expert’s instructions."
                  : "BrainDrive couldn’t save this Expert.", "Expert review outcome");
              }
              const confirmedPage = event.status === "ok" && requestProjectId !== null
                && typeof output === "object" && output !== null
                && "page_id" in output && output.page_id === requestProjectId;
              const savedExpert = confirmedPage && toolName === "expert_save_draft"
                && "saved" in output && output.saved === true;
              if (savedExpert && !confirmedExpertSave) {
                confirmedExpertSave = true;
                appendNotice(`expert-saved-${event.id}`, "Your Expert is saved.", undefined, "expert-saved");
                onExpertDraftSaved?.(requestProjectId);
              }
              const changedInstructions = confirmedPage && toolName === "expert_change_instructions"
                && "updated" in output && typeof output.updated === "string";
              if (changedInstructions) {
                appendNotice(`expert-updated-${event.id}`, `Updated: ${output.updated}`, "Change this Expert’s instructions", "review");
              }
              if (savedExpert || changedInstructions || note || skill || (event.status === "ok" &&
                  (toolName === "memory_write" || toolName === "memory_edit" || toolName === "memory_restore"))) {
                confirmedSavedWork = true;
                confirmedOwnerWorkRef.current = true;
              }
              recordActivity({
                type: "tool-result",
                message: `${humanizeToolName(toolName ?? event.id)}: ${event.status}`,
                status: event.status,
              });
              break;
            }
            case "approval-request": {
              approvalTools.set(event.request_id, event.tool_name);
              addPendingApproval({
                requestId: event.request_id,
                toolName: event.tool_name,
                summary: event.summary,
                createdAt: event.created_at ?? new Date().toISOString(),
              });
              recordActivity({
                type: "approval-request",
                message: `Review ${humanizeToolName(event.tool_name)}`,
              });
              if (isActive()) {
                setToolStatus(event.tool_name);
              } else {
                updateBackground(() => ({ toolStatus: event.tool_name }));
              }
              break;
            }
            case "approval-result": {
              removePendingApproval(event.request_id);
              const toolName = approvalTools.get(event.request_id);
              approvalTools.delete(event.request_id);
              recordActivity({
                type: "approval-result",
                message: `Approval ${event.decision}`,
                status: event.decision,
              });
              if (event.decision !== "approved") {
                if (toolName === "expert_change_instructions" || toolName === "expert_save_draft") {
                  const subject = toolName === "expert_change_instructions" ? "The instructions change" : "The Expert draft";
                  const outcome = event.decision === "denied" ? "was declined" : event.decision === "expired" ? "review expired" : "review was cancelled";
                  appendNotice(`approval-${event.request_id}`, `${subject} ${outcome}.`, "Expert review outcome");
                }
                if (isActive()) setToolStatus(null);
                else updateBackground(() => ({ toolStatus: null }));
              }
              break;
            }
          }
        }
      } catch (caughtError) {
        if (isAbortError(caughtError)) {
          return;
        }
        if (!isActive()) {
          updateBackground(() => ({
            isLoading: false,
            error: toError(caughtError),
            errorCode: null,
          }));
          return;
        }
        if (requestToken !== requestTokenRef.current) {
          return;
        }

        if (!assistantResponseStarted && (confirmedSavedWork || confirmedOwnerWorkRef.current)) {
          appendFailureRecoveryMessage();
        }
        setError(toError(caughtError));
        setErrorCode(null);
      } finally {
        if (backgroundStreams.get(stream.cacheKey) === stream) {
          backgroundStreams.delete(stream.cacheKey);
        }
        if (isActive() && requestToken === requestTokenRef.current) {
          if (abortControllerRef.current === controller) {
            abortControllerRef.current = null;
          }

          setIsLoading(false);
        }
      }
    })();
  }

  return {
    messages,
    isLoading,
    error,
    errorCode,
    conversationId,
    toolStatus,
    pendingApprovals,
    activity,
    append,
    resolveApproval,
    stop,
    startNewConversation
  };
}

function buildFailureRecoveryMessage(confirmedSavedWork: boolean): string {
  if (confirmedSavedWork) {
    return "The requested preparation was saved successfully. The follow-up request did not complete, so I cannot confirm any changes from that failed request. Recovery action: retry the failed request or continue from the saved work.";
  }

  return "The request did not complete, and I could not confirm that the requested work was saved. Recovery action: retry the save request and wait for confirmation before continuing.";
}

function appendActivity(current: ActivityEvent[], next: ActivityEvent): ActivityEvent[] {
  const withNext = [...current, next];
  if (withNext.length <= MAX_ACTIVITY_EVENTS) {
    return withNext;
  }
  return withNext.slice(withNext.length - MAX_ACTIVITY_EVENTS);
}

function humanizeToolName(toolName: string): string {
  return toolName.replace(/_/g, " ");
}

type SlashSkillCommand =
  | { type: "list-skills" }
  | { type: "conversation-list" }
  | { type: "conversation-add"; skillId: string }
  | { type: "conversation-remove"; skillId: string }
  | { type: "project-list" }
  | { type: "project-add"; skillId: string }
  | { type: "project-remove"; skillId: string };

function parseSlashSkillCommand(input: string): SlashSkillCommand | null {
  const value = input.trim();
  if (!value.startsWith("/")) {
    return null;
  }

  if (value === "/skills") {
    return { type: "list-skills" };
  }

  const tokens = value.split(/\s+/);
  const command = (tokens[0] ?? "").toLowerCase();
  const action = (tokens[1] ?? "").toLowerCase();
  const skillId = (tokens[2] ?? "").trim().toLowerCase();

  if (command === "/skill") {
    if (action === "list") {
      return { type: "conversation-list" };
    }
    if ((action === "use" || action === "add" || action === "activate") && skillId) {
      return { type: "conversation-add", skillId };
    }
    if ((action === "remove" || action === "deactivate") && skillId) {
      return { type: "conversation-remove", skillId };
    }
    return null;
  }

  if (command === "/project-skill") {
    if (action === "list") {
      return { type: "project-list" };
    }
    if ((action === "use" || action === "add" || action === "activate") && skillId) {
      return { type: "project-add", skillId };
    }
    if ((action === "remove" || action === "deactivate") && skillId) {
      return { type: "project-remove", skillId };
    }
    return null;
  }

  return null;
}

async function executeSlashSkillCommand(
  command: SlashSkillCommand,
  conversationId: string | null,
  projectId: string | null
): Promise<string> {
  switch (command.type) {
    case "list-skills": {
      const skills = await listSkills();
      if (skills.length === 0) {
        return "No skills are available yet.";
      }
      return `Available skills:\n${skills.map((skill) => `- ${skill.id}: ${skill.name}`).join("\n")}`;
    }
    case "conversation-list": {
      if (!conversationId) {
        return "No active conversation yet. Start a conversation first, then run /skill list.";
      }
      const skillIds = await getConversationSkills(conversationId);
      if (skillIds.length === 0) {
        return "No skills are active for this conversation.";
      }
      return `Conversation skills:\n${skillIds.map((skillId) => `- ${skillId}`).join("\n")}`;
    }
    case "conversation-add": {
      if (!conversationId) {
        return "No active conversation yet. Start a conversation first, then run /skill use <skill-id>.";
      }
      const current = await getConversationSkills(conversationId);
      const next = dedupeStrings([...current, command.skillId]);
      const updated = await updateConversationSkills(conversationId, next, "slash");
      return `Conversation skills updated:\n${updated.map((skillId) => `- ${skillId}`).join("\n")}`;
    }
    case "conversation-remove": {
      if (!conversationId) {
        return "No active conversation yet. Start a conversation first, then run /skill remove <skill-id>.";
      }
      const current = await getConversationSkills(conversationId);
      const next = current.filter((skillId) => skillId !== command.skillId);
      const updated = await updateConversationSkills(conversationId, next, "slash");
      if (updated.length === 0) {
        return "Conversation skills cleared.";
      }
      return `Conversation skills updated:\n${updated.map((skillId) => `- ${skillId}`).join("\n")}`;
    }
    case "project-list": {
      if (!projectId) {
        return "No active project selected. Select a project first, then run /project-skill list.";
      }
      const skillIds = await getProjectSkills(projectId);
      if (skillIds.length === 0) {
        return "No default skills are set for this project.";
      }
      return `Project skills:\n${skillIds.map((skillId) => `- ${skillId}`).join("\n")}`;
    }
    case "project-add": {
      if (!projectId) {
        return "No active project selected. Select a project first, then run /project-skill use <skill-id>.";
      }
      const current = await getProjectSkills(projectId);
      const next = dedupeStrings([...current, command.skillId]);
      const updated = await updateProjectSkills(projectId, next, "slash");
      return `Project skills updated:\n${updated.map((skillId) => `- ${skillId}`).join("\n")}`;
    }
    case "project-remove": {
      if (!projectId) {
        return "No active project selected. Select a project first, then run /project-skill remove <skill-id>.";
      }
      const current = await getProjectSkills(projectId);
      const next = current.filter((skillId) => skillId !== command.skillId);
      const updated = await updateProjectSkills(projectId, next, "slash");
      if (updated.length === 0) {
        return "Project skills cleared.";
      }
      return `Project skills updated:\n${updated.map((skillId) => `- ${skillId}`).join("\n")}`;
    }
  }
}

function dedupeStrings(values: string[]): string[] {
  const seen = new Set<string>();
  const deduped: string[] = [];
  for (const value of values) {
    if (!value || seen.has(value)) {
      continue;
    }
    seen.add(value);
    deduped.push(value);
  }
  return deduped;
}

