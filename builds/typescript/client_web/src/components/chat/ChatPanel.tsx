import { useEffect, useRef, useState, type CSSProperties, type DragEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { getConversation, type ConversationDetail } from "@/api/gateway-adapter";
import { storedExpertSkillNotice, storedPageWorkNotice } from "@/api/page-work-notice";
import { ChatTurnError, type ChatTurnFailure, type ConversationReview } from "@/api/types";
import { useGatewayChat } from "@/api/useGatewayChat";
import { ExpertReviewCard, ExpertSavedNotice } from "@/components/experts/ExpertPage";
import { isRootAgentProjectId } from "@/lib/rootAgent";
import { expertSkillAction } from "@/lib/expert-skill-command";
import { projectDisplayLabel } from "@/components/layout/sidebar-labels";
import type { Message } from "@/types/ui";

import Composer from "./Composer";
import ConnectionBanner from "./ConnectionBanner";
import EmptyState from "./EmptyState";
import ErrorMessage from "./ErrorMessage";
import MessageList from "./MessageList";

const TOOL_STATUS_LABELS: Record<string, string> = {
  memory_read: "Reading from your library...",
  memory_write: "Writing to your library...",
  memory_list: "Looking through your files...",
  memory_search: "Searching your library...",
  memory_delete: "Updating your library...",
  memory_history: "Checking version history...",
  memory_restore: "Restoring the saved version...",
  memory_export: "Preparing export...",
  auth_whoami: "Checking identity...",
  auth_check: "Checking permissions...",
};

const expertFirstStep = "Show me the first step.";

function formatToolStatus(toolName: string): string {
  if (toolName.startsWith("Approval")) {
    return toolName;
  }
  return TOOL_STATUS_LABELS[toolName] ?? `Using ${toolName.replace(/_/g, " ")}...`;
}

type ChatPanelProps = {
  activeConversationId: string | null;
  activeProjectId?: string | null;
  activeProjectName?: string | null;
  draftKey?: string | null;
  isEmpty?: boolean;
  onConversationComplete?: (conversationId: string) => void;
  onExpertDraftSaved?: (pageId: string) => void;
  onExpertInstructionsChanged?: (pageId: string, wording: string) => void;
  messageMetadata?: Record<string, unknown>;
  contentOverride?: ReactNode;
  showCurrentPlace?: boolean;
  showComposer?: boolean;
  emptyContent?: ReactNode;
  hostContent?: ReactNode;
  liveReviewOutcome?: string;
  onOpenExpertInstructions?: () => void;
  expertInstallIntro?: { needsModelSetup: boolean };
  onComposerCommand?: (message: string, includesTransferredText: boolean) => boolean;
  onSendMessage?: () => boolean | void;
  onOpenSettings?: () => void;
  canSaveExpertSkill?: boolean;
};

function mapConversationMessages(conversation: ConversationDetail): Message[] {
  return conversation.messages.flatMap<Message>((message, index) => {
    const id = `${conversation.id}-${index + 1}`;
    if (message.role === "tool") {
      const skill = storedExpertSkillNotice(message.content);
      if (skill) return [{ id, role: "notice", label: "Saved Expert skill", content: skill }];
      const content = storedPageWorkNotice(message.content);
      return content ? [{ id, role: "notice", content }] : [];
    }
    if (message.role === "user" || message.role === "assistant") {
      return [{ id, role: message.role, content: message.content }];
    }
    return [];
  });
}

function focusReviewHeading(heading: HTMLHeadingElement | null): void {
  heading?.focus();
}

function reviewLabel(toolName: string): string {
  if (toolName === "expert_save_draft") return "Review Expert draft";
  if (toolName === "expert_change_instructions") return "Change this Expert’s instructions";
  return "Review tool action";
}

function savedReviewText(review: ConversationReview, conversation: ConversationDetail): string {
  if (review.decision === "cancelled") return "Review cancelled. No changes were made.";
  if (review.decision === "expired") return "Review expired. No changes were made.";
  if (review.decision === "denied") return "Review declined. No changes were made.";

  const result = conversation.messages.find((message) => message.role === "tool" &&
    message.id === review.tool_call_id && message.timestamp && message.timestamp >= review.decided_at);
  if (result) {
    try {
      const toolResult = JSON.parse(result.content);
      if (toolResult.status === "ok") {
        if (review.tool_name === "expert_save_draft" && toolResult.output?.saved === true) return "Your Expert is saved.";
        if (review.tool_name === "expert_change_instructions" && typeof toolResult.output?.updated === "string") {
          return `Updated: ${toolResult.output.updated}`;
        }
        return "Action completed.";
      }
      return "The approved action could not be completed.";
    } catch {
      // An unreadable tool receipt cannot establish whether the action completed.
    }
  }
  return "Review approved. Completion unconfirmed.";
}

function readInstructionProposal(summary: string) {
  try {
    const parsed: unknown = JSON.parse(summary);
    if (typeof parsed === "object" && parsed !== null
        && "path" in parsed && typeof parsed.path === "string"
        && "current_text" in parsed && typeof parsed.current_text === "string"
        && "replacement_text" in parsed && typeof parsed.replacement_text === "string"
        && "instructions" in parsed && typeof parsed.instructions === "string") {
      return { path: parsed.path, current: parsed.current_text, replacement: parsed.replacement_text, full: parsed.instructions };
    }
  } catch {
    return null;
  }
  return null;
}

export default function ChatPanel({
  activeConversationId,
  activeProjectId,
  activeProjectName,
  draftKey = null,
  isEmpty = false,
  onConversationComplete,
  onExpertDraftSaved,
  onExpertInstructionsChanged,
  messageMetadata,
  contentOverride,
  showCurrentPlace = true,
  showComposer = true,
  emptyContent,
  hostContent,
  liveReviewOutcome,
  onOpenExpertInstructions,
  expertInstallIntro,
  onComposerCommand,
  canSaveExpertSkill,
  onSendMessage,
  onOpenSettings
}: ChatPanelProps) {
  const [mobileComposerHeight, setMobileComposerHeight] = useState(0);
  const [connectionStatus, setConnectionStatus] = useState<
    "connected" | "disconnected" | "reconnecting"
  >("connected");
  const [historyMessages, setHistoryMessages] = useState<Message[]>([]);
  const [history, setHistory] = useState<ConversationDetail | null>(null);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [restoredFailure, setRestoredFailure] = useState<ChatTurnFailure | null>(null);
  const [dismissedError, setDismissedError] = useState<string | null>(null);
  const [approvalError, setApprovalError] = useState<string | null>(null);
  const wasLoadingRef = useRef(false);
  const completedConversationIdRef = useRef<string | null>(null);
  const hasUsedToolRef = useRef(false);

  const {
    messages,
    isLoading,
    error,
    errorCode,
    conversationId,
    toolStatus,
    pendingApprovals,
    resolveApproval,
    contextWindowWarning,
    append,
    stop,
  } = useGatewayChat({
    conversationId: activeConversationId,
    projectId: activeProjectId ?? null,
    draftKey,
    onExpertDraftSaved,
    onExpertInstructionsChanged,
    initialMessages: historyMessages
  });

  useEffect(() => {
    let cancelled = false;

    setHistoryMessages([]);
    setHistory(null);
    setHistoryError(null);
    setRestoredFailure(null);

    if (!activeConversationId) {
      setConnectionStatus("connected");
      return () => {
        cancelled = true;
      };
    }

    void getConversation(activeConversationId)
      .then((conversation) => {
        if (cancelled) {
          return;
        }

        setHistoryMessages(mapConversationMessages(conversation));
        setHistory(conversation);
        const last = conversation.messages.at(-1);
        const lastFailure = conversation.turn_failures?.at(-1);
        if (last?.role === "user" && lastFailure?.retryable && lastFailure.user_message_id === last.id) {
          setRestoredFailure(lastFailure);
        }
        setConnectionStatus("connected");
      })
      .catch((loadError) => {
        if (cancelled) {
          return;
        }

        setHistoryError(loadError instanceof Error ? loadError.message : String(loadError));
        setConnectionStatus("disconnected");
      });

    return () => {
      cancelled = true;
    };
  }, [activeConversationId]);

  useEffect(() => {
    if (error) {
      setConnectionStatus("disconnected");
    } else if (isLoading) {
      setConnectionStatus("connected");
    }
  }, [error, isLoading]);

  useEffect(() => {
    setDismissedError(null);
  }, [error, historyError]);

  useEffect(() => {
    if (wasLoadingRef.current && !isLoading && !error && conversationId) {
      if (completedConversationIdRef.current !== conversationId) {
        completedConversationIdRef.current = conversationId;
        onConversationComplete?.(conversationId);
      }
    }

    if (isLoading) {
      completedConversationIdRef.current = null;
      setRestoredFailure(null);
    }

    wasLoadingRef.current = isLoading;
  }, [conversationId, error, isLoading, onConversationComplete]);

  if (toolStatus) {
    hasUsedToolRef.current = true;
  }
  if (!isLoading) {
    hasUsedToolRef.current = false;
  }

  const lastMessage = messages.length > 0 ? messages[messages.length - 1] : null;
  const hasStartedAssistantReply = isLoading && lastMessage?.role === "assistant";
  const isWaitingForReply = isLoading && !hasStartedAssistantReply;
  const showTypingFeedback = isLoading && pendingApprovals.length === 0;
  const typingStatus = isLoading
    ? toolStatus
      ? formatToolStatus(toolStatus)
      : hasUsedToolRef.current ? "Working..." : "Thinking..."
    : undefined;
  const turnFailure = error instanceof ChatTurnError ? error.failure : !error && !isLoading ? restoredFailure : null;
  const chatError = historyError ?? error?.message ?? turnFailure?.message ?? null;
  const visibleChatError =
    chatError && chatError !== dismissedError ? chatError : null;
  const isContextOverflowError = (turnFailure?.code ?? errorCode) === "context_overflow";
  const normalizedVisibleChatError = visibleChatError?.toLowerCase() ?? "";
  const isProviderError = visibleChatError != null && (
    (turnFailure?.code ?? errorCode) === "provider_error" ||
    normalizedVisibleChatError.includes("credentials") ||
    normalizedVisibleChatError.includes("quota") ||
    normalizedVisibleChatError.includes("credits") ||
    normalizedVisibleChatError.includes("api key") ||
    normalizedVisibleChatError.includes("could not be reached") ||
    normalizedVisibleChatError.includes("provider") ||
    normalizedVisibleChatError.includes("model")
  ) && !isContextOverflowError;
  const lastUserMessage = [...messages].reverse().find((message) => message.role === "user") ?? null;
  const canRetry = Boolean(turnFailure?.retryable && lastUserMessage?.content && conversationId && !isLoading);
  const visibleRecoveryMessage = turnFailure?.reason === "insufficient_credits"
    ? "The model provider has no available credits. Add credits or save a funded key in Settings, then try again."
    : isProviderError
      ? canRetry
        ? "The model connection was interrupted. Try again, or open BrainDrive settings if this keeps happening."
        : "The model connection was interrupted. Check BrainDrive settings or continue from your conversation."
      : visibleChatError;
  const archivedReviews = history?.id === activeConversationId && history?.reviews
    ? history.reviews.map((review) => ({ review, text: savedReviewText(review, history) }))
    : [];
  const liveReviewCopy = liveReviewOutcome
    ? [...archivedReviews].reverse().find(({ text }) => text === liveReviewOutcome)
    : undefined;
  const shouldShowEmptyState = isEmpty && messages.length === 0 && !isLoading && !hostContent;
  const shouldShowConversation = contentOverride === undefined;

  function resetErrorPresentation() {
    setHistoryError(null);
    if (visibleChatError) {
      setDismissedError(visibleChatError);
    }
    setConnectionStatus("connected");
  }

  function handleRetryCurrentTurn() {
    if (!canRetry || !turnFailure || !lastUserMessage) return;
    resetErrorPresentation();
    setRestoredFailure(null);
    append(lastUserMessage.content, {
      metadata: messageMetadata,
      retryFailureId: turnFailure.id,
      echoUserMessage: false,
    });
  }

  function ignoreDroppedFiles(event: DragEvent) {
    const types = event.dataTransfer.types ? Array.from(event.dataTransfer.types) : [];
    if (types.includes("Files") || event.dataTransfer.files.length > 0) {
      event.preventDefault();
    }
  }

  const composerProps = {
    onCommand: isLoading ? undefined : onComposerCommand,
    onSend: (message: string, includesTransferredText: boolean) => {
      if (onSendMessage?.() === false) return;
      const action = canSaveExpertSkill && activeProjectId
        ? expertSkillAction(message, activeProjectId, includesTransferredText)
        : undefined;
      append(message, { metadata: action ? { ...messageMetadata, expert_skill_action: action } : messageMetadata });
    },
    isStreaming: isWaitingForReply,
    onStop: stop
  };

  const mobileComposer = typeof document === "undefined"
    ? null
    : createPortal(
        <div
          className={`pointer-events-none fixed inset-x-0 z-40 md:hidden ${showComposer ? "" : "hidden"}`}
          style={{ bottom: "var(--keyboard-inset)" }}
        >
          <Composer
            {...composerProps}
            layout="mobile-fixed"
            onHeightChange={setMobileComposerHeight}
          />
        </div>,
        document.body
      );

  const mobileComposerVar = {
    "--mobile-composer-height": `${showComposer ? mobileComposerHeight : 0}px`
  } as CSSProperties;

  const isYourAgent = !activeProjectId || isRootAgentProjectId(activeProjectId);
  const currentPlaceLabel = isYourAgent
    ? "Your Agent"
    : projectDisplayLabel(activeProjectId, activeProjectName ?? activeProjectId);

  return (
    <div
      className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-bd-bg-chat"
      style={mobileComposerVar}
      onDragOver={ignoreDroppedFiles}
      onDrop={ignoreDroppedFiles}
    >
      {connectionStatus !== "connected" && !turnFailure && (
        <ConnectionBanner
          status={connectionStatus}
          onRetry={() => setConnectionStatus("connected")}
        />
      )}

      {showCurrentPlace && contentOverride === undefined ? (
        <div
          aria-label="Current place"
          className="flex shrink-0 items-center gap-3 border-b border-bd-border/70 bg-bd-bg-chat/80 px-4 py-2.5 sm:px-6"
        >
          <span className="font-heading text-sm text-bd-text-heading">{currentPlaceLabel}</span>
          {isYourAgent ? (
            <span className="text-xs text-bd-text-muted">Your general conversation with BrainDrive</span>
          ) : null}
        </div>
      ) : null}

      {expertInstallIntro && shouldShowConversation ? (
        <div className="shrink-0 px-4 pt-3 sm:px-6">
          <div className="mx-auto max-w-[780px]">
            <ExpertReviewCard label="From BrainDrive: Expert installed" tone="plain">
              <h2 className="font-heading text-base text-bd-text-heading">Your Expert is installed.</h2>
              <p>You’re working with AI. Its answers can be wrong. It uses your own model setup and costs.</p>
              {expertInstallIntro.needsModelSetup ? <>
                <p>Set up a model in BrainDrive settings to start chatting with this Expert. Your Expert and page files are ready.</p>
                <button type="button" className="min-h-11 rounded-md border border-bd-border px-3 py-2" onClick={onOpenSettings}>
                  Open model settings
                </button>
              </> : !isLoading && lastUserMessage?.content !== expertFirstStep ? (
                <button type="button" className="min-h-11 rounded-md border border-bd-border px-3 py-2" onClick={() => {
                  onSendMessage?.();
                  append(expertFirstStep, { metadata: messageMetadata });
                }}>{expertFirstStep}</button>
              ) : null}
            </ExpertReviewCard>
          </div>
        </div>
      ) : null}

      <div style={{ flex: '1 1 0%', minHeight: 0, position: 'relative' }}>
        <div style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 }}>
          {shouldShowConversation ? (shouldShowEmptyState ? (
            emptyContent ?? <EmptyState
              projectId={activeProjectId}
              projectName={activeProjectName}
              onSuggestionClick={(suggestion) => append(suggestion, { metadata: messageMetadata })}
            />
          ) : (
            <MessageList
              messages={messages}
              isTyping={showTypingFeedback}
              typingStatus={typingStatus}
            >
              {hostContent ? <div className="mx-auto w-full max-w-[780px]">{hostContent}</div> : null}
              {archivedReviews.filter((entry) => entry !== liveReviewCopy).map(({ review, text }) =>
                review.tool_name === "expert_save_draft" && text === "Your Expert is saved." && onOpenExpertInstructions
                  ? <ExpertSavedNotice key={review.request_id} onOpenInstructions={onOpenExpertInstructions} />
                  : <ExpertReviewCard key={review.request_id} label={reviewLabel(review.tool_name)} tone="plain">
                      <p role="status" className="whitespace-pre-wrap break-words">{text}</p>
                    </ExpertReviewCard>
              )}
              {pendingApprovals.map((approval) => {
                const draft = approval.toolName === "expert_save_draft";
                const instructionChange = approval.toolName === "expert_change_instructions";
                const change = instructionChange ? readInstructionProposal(approval.summary) : null;
                function decide(decision: "approved" | "denied") {
                  setApprovalError(null);
                  void resolveApproval(approval.requestId, decision).catch(() => {
                    setApprovalError("BrainDrive couldn't record your decision. Try again.");
                  });
                }
                return <section key={approval.requestId} aria-label={reviewLabel(approval.toolName)} aria-live="polite"
                  className="mx-auto max-w-[780px] space-y-3 rounded-xl border border-bd-border bg-bd-bg-secondary p-4">
                  <h2 className="font-heading" tabIndex={-1} ref={focusReviewHeading}>{draft ? "Save this Expert?" : instructionChange
                    ? "Change this Expert’s instructions?" : "Approve this action?"}</h2>
                  {change ? <>
                    <p className="break-all text-sm text-bd-text-secondary">{change.path}</p>
                    <p className="text-sm font-semibold">Current wording</p>
                    <pre className="max-h-36 overflow-auto whitespace-pre-wrap break-words text-sm">{change.current}</pre>
                    <p className="text-sm font-semibold">Proposed wording</p>
                    <pre className="max-h-36 overflow-auto whitespace-pre-wrap break-words text-sm">{change.replacement || "Remove the passage."}</pre>
                    <details>
                      <summary className="cursor-pointer text-sm">See full instructions</summary>
                      <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-words text-sm">{change.full}</pre>
                    </details>
                  </> : <pre className="whitespace-pre-wrap break-words text-sm">{approval.summary}</pre>}
                  <div className="flex flex-wrap gap-3">
                    {(!instructionChange || change) ? <button type="button"
                      className="min-h-11 rounded-md bg-bd-amber px-3 py-2 text-bd-bg-primary"
                      onClick={() => decide("approved")}>{draft ? "Save Expert" : instructionChange ? "Change it" : "Approve"}</button> : null}
                    <button type="button" className="min-h-11 rounded-md border border-bd-border px-3 py-2"
                      onClick={() => decide("denied")}>{draft ? "Keep talking" : instructionChange ? "Keep as is" : "Decline"}</button>
                  </div>
                  {approvalError ? <p role="alert">{approvalError}</p> : null}
                </section>;
              })}
              {contextWindowWarning && !visibleChatError && (
                <div className="mx-auto w-full max-w-[780px] py-2">
                  <div className="rounded-xl border border-bd-amber/40 bg-bd-amber/10 px-4 py-3 text-sm text-bd-text-primary">
                    <p>
                      {contextWindowWarning.message}{" "}
                      <span className="text-bd-text-secondary">
                        ({Math.round(contextWindowWarning.ratio * 100)}% of current prompt budget)
                      </span>
                    </p>
                  </div>
                </div>
              )}
              {visibleChatError && (
                <ErrorMessage
                  message={visibleRecoveryMessage ?? visibleChatError}
                  onOpenSettings={isProviderError ? onOpenSettings : undefined}
                  onRetry={canRetry ? handleRetryCurrentTurn : undefined}
                  onDismiss={() => {
                    setHistoryError(null);
                    setDismissedError(visibleChatError);
                  }}
                />
              )}
            </MessageList>
          )) : contentOverride}
        </div>
      </div>
      <div className={showComposer ? "hidden md:block" : "hidden"}>
        <Composer {...composerProps} />
      </div>
      {mobileComposer}
    </div>
  );
}
