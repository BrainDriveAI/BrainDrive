import { useEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent, type ReactNode } from "react";
import { ExpertDraftReviewContent, ExpertFindings, parseExpertDraftReview } from "@/components/experts/ExpertDraftReview";
import type { ExpertCreationContext, ExpertFinding } from "@/api/expert-adapter";
import { createPortal } from "react-dom";

import { getConversation, type ConversationDetail } from "@/api/gateway-adapter";
import { storedExpertSkillNotice, storedPageWorkNotice } from "@/api/page-work-notice";
import { ChatTurnError, type ChatTurnFailure, type ConversationReview } from "@/api/types";
import { useGatewayChat } from "@/api/useGatewayChat";
import ExpertCreationForm, { type ExpertCreationOptions } from "@/components/experts/ExpertCreateIntro";
import { isRootAgentProjectId } from "@/lib/rootAgent";
import { expertSkillAction } from "@/lib/expert-skill-command";
import { projectDisplayLabel } from "@/components/layout/sidebar-labels";
import type { ExpertDraftSave, ExpertWelcome, Message } from "@/types/ui";

import Composer from "./Composer";
import ConnectionBanner from "./ConnectionBanner";
import EmptyState from "./EmptyState";
import ErrorMessage from "./ErrorMessage";
import MessageList, { type ConversationScrollPosition } from "./MessageList";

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

function formatToolStatus(toolName: string): string {
  if (toolName.startsWith("Approval")) {
    return toolName;
  }
  return TOOL_STATUS_LABELS[toolName] ?? `Using ${toolName.replace(/_/g, " ")}...`;
}

type ChatPanelProps = {
  takeAgentRequest?: () => string | undefined;
  onInitialAccepted?: () => void;
  activeConversationId: string | null;
  activeProjectId?: string | null;
  activeProjectName?: string | null;
  expertWelcome?: ExpertWelcome;
  expertDraftSave?: ExpertDraftSave;
  draftKey?: string | null;
  isEmpty?: boolean;
  onConversationComplete?: (conversationId: string) => void;
  onExpertDraftSaved?: (pageId: string) => void;
  messageMetadata?: Record<string, unknown>;
  contentOverride?: ReactNode;
  showCurrentPlace?: boolean;
  showComposer?: boolean;
  emptyContent?: ReactNode;
  expertCreation?: ExpertCreationOptions;
  hostContent?: ReactNode;
  expertPageSaved?: boolean;
  manualExpertSaved?: boolean;
  onOpenExpertSettings?: () => void;
  onComposerCommand?: (message: string, includesTransferredText: boolean) => boolean;
  onSendMessage?: () => boolean | void;
  onOpenSettings?: () => void;
  canSaveExpertSkill?: boolean;
};

function mapConversationMessages(conversation: ConversationDetail): Message[] {
  const reviews = new Map<number, Message[]>();
  const sortedReviews = [...(conversation.reviews ?? [])].sort((a, b) => a.decided_at.localeCompare(b.decided_at));
  for (const review of sortedReviews) {
    const resultIndex = review.decision === "approved" ? conversation.messages.findIndex((message) =>
      message.role === "tool" && message.id === review.tool_call_id
      && message.timestamp !== undefined && message.timestamp >= review.decided_at) : -1;
    const nextIndex = resultIndex >= 0 ? resultIndex + 1 : conversation.messages.findIndex((message) =>
      message.timestamp !== undefined && message.timestamp > review.decided_at);
    const index = nextIndex >= 0 ? nextIndex : conversation.messages.length;
    const content = savedReviewText(review, conversation.messages[resultIndex]?.content);
    const savedExpert = review.tool_name === "expert_save_draft" && content === "Your Expert is saved.";
    const notice: Message = {
      id: `review-${review.request_id}`,
      role: "notice",
      content,
      label: reviewLabel(review.tool_name),
      presentation: savedExpert ? "expert-saved" : "review",
    };
    const notices = reviews.get(index);
    if (notices) notices.push(notice);
    else reviews.set(index, [notice]);
  }

  let expertSavedThisTurn = false;
  let turnId: string | undefined;
  const messages = conversation.messages.flatMap<Message>((message, index) => {
    const id = `${conversation.id}-${index + 1}`;
    const notices = reviews.get(index) ?? [];
    if (message.role === "user") {
      expertSavedThisTurn = false;
      turnId = id;
      return [...notices, { id, role: message.role, content: message.content,
        ...(message.expert_opening_question ? { openingQuestion: message.expert_opening_question } : {}),
      }];
    }
    if (notices.some((notice) => notice.role === "notice" && notice.presentation === "expert-saved")) {
      expertSavedThisTurn = true;
    }
    if (message.role === "tool") {
      const skill = storedExpertSkillNotice(message.content);
      if (skill) return [...notices, { id, role: "notice", label: "Saved Expert skill", content: skill }];
      const note = storedPageWorkNotice(message.content);
      return note ? [...notices, {
        id, role: "notice", content: note.content,
        ...(note.save ? { pageWork: { ...note.save, turnId: turnId ?? id } } : {}),
      }] : notices;
    }
    if (message.role === "assistant" && !expertSavedThisTurn) {
      return [...notices, { id, role: message.role, content: message.content }];
    }
    return notices;
  });
  return [...messages, ...(reviews.get(conversation.messages.length) ?? [])];
}

function focusReviewHeading(heading: HTMLHeadingElement | null): void {
  heading?.focus();
}

function isOwnerTurn(message: Message): boolean {
  return message.role === "user" && !message.localCommand;
}

function insertExpertSave(messages: Message[], builderTurns: number): Message[] {
  const firstAnswer = messages.filter(isOwnerTurn)[builderTurns];
  const index = firstAnswer ? messages.indexOf(firstAnswer) : messages.length;
  return [
    ...messages.slice(0, index),
    { id: "manual-expert-save", role: "notice", presentation: "expert-saved", content: "Your Expert is saved." },
    ...messages.slice(index),
  ];
}

function reviewLabel(toolName: string): string {
  if (toolName === "expert_save_draft") return "Review Expert draft";
  if (toolName === "expert_change_instructions") return "Change this Expert’s instructions";
  return "Review tool action";
}

function savedReviewText(review: ConversationReview, result: string | undefined): string {
  if (review.decision === "cancelled") return "Review cancelled. No changes were made.";
  if (review.decision === "expired") return "Review expired. No changes were made.";
  if (review.decision === "denied") return "Review declined. No changes were made.";

  if (result !== undefined) {
    try {
      const toolResult = JSON.parse(result);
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
      return { path: parsed.path, current: parsed.current_text, replacement: parsed.replacement_text, full: parsed.instructions,
        findings: "findings" in parsed && Array.isArray(parsed.findings) ? parsed.findings as ExpertFinding[] : [] };
    }
  } catch {
    return null;
  }
  return null;
}

export default function ChatPanel({
  takeAgentRequest, onInitialAccepted,
  activeConversationId,
  activeProjectId,
  activeProjectName,
  expertWelcome,
  expertDraftSave,
  draftKey = null,
  isEmpty = false,
  onConversationComplete,
  onExpertDraftSaved,
  messageMetadata,
  contentOverride,
  showCurrentPlace = true,
  showComposer = true,
  emptyContent,
  expertCreation,
  hostContent,
  expertPageSaved,
  manualExpertSaved,
  onOpenExpertSettings,
  onComposerCommand,
  canSaveExpertSkill,
  onSendMessage,
  onOpenSettings
}: ChatPanelProps) {
  const [interviewPage, setInterviewPage] = useState<string | null>(null);
  const [mobileComposerHeight, setMobileComposerHeight] = useState(0);
  const [connectionStatus, setConnectionStatus] = useState<
    "connected" | "disconnected" | "reconnecting"
  >("connected");
  const [history, setHistory] = useState<ConversationDetail | null>(null);
  const historyMessages = useMemo(
    () => history && history.id === activeConversationId ? mapConversationMessages(history) : undefined,
    [history, activeConversationId],
  );
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [restoredFailure, setRestoredFailure] = useState<ChatTurnFailure | null>(null);
  const [dismissedError, setDismissedError] = useState<string | null>(null);
  const [approvalError, setApprovalError] = useState<string | null>(null);
  const wasLoadingRef = useRef(false);
  const completedConversationIdRef = useRef<string | null>(null);
  const hasUsedToolRef = useRef(false);
  const scrollPositions = useRef(new Map<string, ConversationScrollPosition>());
  const pendingExpertSaveReveals = useRef(new Set<string>());
  const desktopInput = useRef<HTMLTextAreaElement | null>(null);
  const mobileInput = useRef<HTMLTextAreaElement | null>(null);
  const focusedExpertSave = useRef<string | null>(null);

  const {
    messages,
    isLoading,
    error,
    errorCode,
    conversationId,
    toolStatus,
    pendingApprovals,
    resolveApproval,
    append,
    stop,
  } = useGatewayChat({
    conversationId: activeConversationId,
    projectId: activeProjectId ?? null,
    draftKey,
    onExpertDraftSaved: (pageId) => {
      pendingExpertSaveReveals.current.add(pageId);
      onExpertDraftSaved?.(pageId);
    },
    initialMessages: historyMessages
  });

  useEffect(() => {
    let cancelled = false;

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

        setHistory(conversation);
        const last = conversation.messages.at(-1);
        const lastFailure = conversation.turn_failures?.at(-1);
        const latestUser = conversation.messages.filter(({ role }) => role === "user").at(-1);
        if ((lastFailure?.reason === "page_save" && latestUser?.id === lastFailure.user_message_id)
          || (last?.role === "user" && lastFailure?.retryable && lastFailure.user_message_id === last.id)) {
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
    chatError && (turnFailure?.id ?? chatError) !== dismissedError ? chatError : null;
  const turnErrorCode = turnFailure?.code ?? errorCode;
  const isUnknownContextLimit = !historyError && turnErrorCode === "context_limit_unknown";
  const normalizedVisibleChatError = visibleChatError?.toLowerCase() ?? "";
  const isProviderError = visibleChatError != null && (
    turnErrorCode === "provider_error" || !turnErrorCode && (
      normalizedVisibleChatError.includes("credentials") ||
      normalizedVisibleChatError.includes("quota") ||
      normalizedVisibleChatError.includes("credits") ||
      normalizedVisibleChatError.includes("api key") ||
      normalizedVisibleChatError.includes("could not be reached") ||
      normalizedVisibleChatError.includes("provider") ||
      normalizedVisibleChatError.includes("model")
    )
  );
  const lastUserMessage = [...messages].reverse().find((message) => message.role === "user") ?? null;
  const canRetry = Boolean(turnFailure?.retryable && lastUserMessage?.content && conversationId && !isLoading);
  const visibleRecoveryMessage = isUnknownContextLimit
    ? "BrainDrive could not determine a safe context size for the selected model. Choose another model in AI Models and try again."
    : turnFailure?.reason === "insufficient_credits"
    ? "The model provider has no available credits. Add credits or save a funded key in Settings, then try again."
    : turnFailure?.reason === "provider_unreachable"
      ? "BrainDrive couldn't reach the selected provider. Check its server address in AI Models and try again."
      : isProviderError
      ? canRetry
        ? "The model connection was interrupted. Try again, or open BrainDrive settings if this keeps happening."
        : "The model connection was interrupted. Check BrainDrive settings or continue from your conversation."
      : visibleChatError;
  const shouldShowConversation = contentOverride === undefined;
  const expertAlreadySaved = expertPageSaved || manualExpertSaved
    || messages.some((message) => message.role === "notice" && message.presentation === "expert-saved");
  const creation = shouldShowConversation && !expertAlreadySaved ? expertCreation : undefined;
  const draftReview = creation ? pendingApprovals.find((approval) => approval.toolName === "expert_save_draft") : undefined;
  const otherApprovals = pendingApprovals.filter((approval) =>
    approval.toolName !== "expert_save_draft" || (!creation && !expertAlreadySaved));
  const restoringCreation = Boolean(activeConversationId && !lastUserMessage && !historyError && history?.id !== activeConversationId);
  const builderTurns = expertDraftSave?.conversation_id === activeConversationId
    ? expertDraftSave.owner_turns : undefined;
  const restoringDraftHistory = builderTurns !== undefined && messages.length === 0 && !historyError &&
    (history?.id !== activeConversationId || Boolean(historyMessages?.length));
  const showBottomComposer = showComposer && !creation && !restoringDraftHistory;
  const chatMessages = !restoringDraftHistory && (builderTurns !== undefined || manualExpertSaved)
    ? insertExpertSave(messages, builderTurns ?? 0) : messages;
  const savedNotice = chatMessages.filter((message) => message.role === "notice" && message.presentation === "expert-saved").at(-1);
  const awaitingFirstAnswer = savedNotice && !chatMessages.slice(chatMessages.indexOf(savedNotice) + 1).some(isOwnerTurn);
  const showWelcome = isEmpty && messages.length === 0 && !isLoading && !hostContent && !manualExpertSaved && !creation;
  const openingQuestion = awaitingFirstAnswer || (showWelcome && activeProjectId && interviewPage === activeProjectId)
    ? expertWelcome?.opening_question : undefined;
  const shouldRevealSavedExpert = Boolean(expertPageSaved && activeProjectId && pendingExpertSaveReveals.current.has(activeProjectId));
  const savedFocusKey = savedNotice && activeProjectId && (shouldRevealSavedExpert || manualExpertSaved)
    ? `${activeProjectId}:${savedNotice.id}` : null;

  useEffect(() => {
    const composer = desktopInput.current;
    if (savedFocusKey && awaitingFirstAnswer && shouldShowConversation && showBottomComposer &&
        focusedExpertSave.current !== savedFocusKey && composer?.getClientRects().length) {
      focusedExpertSave.current = savedFocusKey;
      composer.focus({ preventScroll: true });
    }
  }, [savedFocusKey, awaitingFirstAnswer, shouldShowConversation, showBottomComposer]);

  function resetErrorPresentation() {
    setHistoryError(null);
    if (visibleChatError) {
      setDismissedError(turnFailure?.id ?? visibleChatError);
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

  function sendMessage(message: string, includesTransferredText = false, creationContext?: ExpertCreationContext): boolean {
    if (onSendMessage?.() === false) return false;
    const action = canSaveExpertSkill && activeProjectId
      ? expertSkillAction(message, activeProjectId, includesTransferredText)
      : undefined;
    const metadata = creationContext ? { ...messageMetadata, expert_creation: creationContext }
      : action ? { ...messageMetadata, expert_skill_action: action } : messageMetadata;
    if (openingQuestion) {
      append(message, { metadata: { ...metadata, expert_opening: true }, openingQuestion });
      setInterviewPage(null);
    } else {
      append(message, { metadata });
    }
    return true;
  }

  // Consume only the explicit request that created this blank page. The chat
  // adapter has switched project context before this effect runs.
  useEffect(() => {
    if (!import.meta.env.DEV || !creation?.firstRun || !creation.takeInitialRequest || creation.onOpenSettings ||
        !activeProjectId || creation.pageId !== activeProjectId || activeConversationId || messages.length ||
        isLoading || chatError || pendingApprovals.length) return;
    const text = creation.takeInitialRequest();
    if (text && sendMessage(text, false, {
      stage: "describe", action: "continue", available_actions: ["continue", "add_source"],
    })) onInitialAccepted?.();
  });

  useEffect(() => {
    if (!import.meta.env.DEV || !takeAgentRequest || !isRootAgentProjectId(activeProjectId) ||
        !shouldShowConversation || isLoading || chatError || historyError || pendingApprovals.length ||
        (activeConversationId && history?.id !== activeConversationId)) return;
    const text = takeAgentRequest();
    if (text && sendMessage(text)) onInitialAccepted?.();
  });

  function focusComposer() {
    const mobile = mobileInput.current;
    const input = mobile?.getClientRects().length ? mobile : desktopInput.current;
    input?.focus({ preventScroll: true });
  }

  const composerProps = {
    onCommand: isLoading ? undefined : onComposerCommand,
    onSend: sendMessage,
    isStreaming: isWaitingForReply,
    onStop: () => stop()
  };

  const mobileComposer = typeof document === "undefined"
    ? null
    : createPortal(
        <div
          className={`pointer-events-none fixed inset-x-0 z-40 md:hidden ${showBottomComposer ? "" : "hidden"}`}
          style={{ bottom: "var(--keyboard-inset)" }}
        >
          <Composer
            {...composerProps}
            inputRef={mobileInput}
            layout="mobile-fixed"
            onHeightChange={setMobileComposerHeight}
          />
        </div>,
        document.body
      );

  const mobileComposerVar = {
    "--mobile-composer-height": `${showBottomComposer ? mobileComposerHeight : 0}px`
  } as CSSProperties;

  const isYourAgent = !activeProjectId || isRootAgentProjectId(activeProjectId);
  const currentPlaceLabel = isYourAgent
    ? "Your Agent"
    : projectDisplayLabel(activeProjectId, activeProjectName ?? activeProjectId);
  const errorMessage = visibleChatError ? (
    <ErrorMessage
      key={turnFailure?.id ?? visibleChatError}
      message={visibleRecoveryMessage ?? visibleChatError}
      focusMessage={Boolean(creation)}
      onOpenSettings={isProviderError ? onOpenSettings : undefined}
      primaryActionLabel={isUnknownContextLimit ? "Open AI Models" : undefined}
      onPrimaryAction={isUnknownContextLimit ? onOpenSettings : undefined}
      onRetry={canRetry ? handleRetryCurrentTurn : undefined}
      retryLabel={turnFailure?.reason === "page_save" ? "Retry save" : undefined}
      onDismiss={() => {
        setHistoryError(null);
        setDismissedError(turnFailure?.id ?? visibleChatError);
      }}
    >
      {turnFailure?.page_save?.draft && (
        <details className="mt-2 text-sm text-bd-text-primary">
          <summary className="cursor-pointer">View unsaved draft edits</summary>
          <p className="mt-2 whitespace-pre-wrap break-words">{turnFailure.page_save.draft}</p>
        </details>
      )}
    </ErrorMessage>
  ) : null;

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
          className="flex shrink-0 items-center border-b border-bd-border/70 bg-bd-bg-chat/80 px-4 py-2.5 sm:px-6"
        >
          <span className="font-heading text-sm text-bd-text-heading">{currentPlaceLabel}</span>
        </div>
      ) : null}

      <div style={{ flex: '1 1 0%', minHeight: 0, position: 'relative' }}>
        <div style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 }}>
          {shouldShowConversation ? (showWelcome && !openingQuestion ? (
            emptyContent ?? <EmptyState
              key={activeProjectId ?? "your-agent"}
              projectId={activeProjectId}
              expertWelcome={expertWelcome}
              onStartInterview={showBottomComposer ? () => {
                setInterviewPage(activeProjectId ?? null);
                focusComposer();
              } : undefined}
              onSuggestionClick={(suggestion) => {
                if (onSendMessage?.() === false) return;
                append(suggestion, { metadata: messageMetadata });
              }}
            />
          ) : (
            <MessageList
              key={activeProjectId ?? "your-agent"}
              messages={creation ? [] : chatMessages}
              isTyping={!creation && showTypingFeedback}
              typingStatus={typingStatus}
              activePageName={activeProjectName}
              showJumpButton={!creation}
              conversationScroll={!creation && activeConversationId ? {
                id: activeConversationId,
                positions: scrollPositions.current,
                ready: conversationId === activeConversationId,
                streaming: isLoading,
              } : undefined}
              onOpenExpertSettings={onOpenExpertSettings}
              openingQuestion={openingQuestion}
              revealExpertSave={shouldRevealSavedExpert && activeProjectId
                ? () => pendingExpertSaveReveals.current.delete(activeProjectId) : undefined}
            >
              {creation ? (
                <ExpertCreationForm key={activeProjectId} {...creation}
                  onEditedDraftSaved={creation.onEditedDraftSaved && (() => {
                    if (creation.pageId) {
                      pendingExpertSaveReveals.current.add(creation.pageId);
                      stop(creation.pageId);
                    }
                    creation.onEditedDraftSaved?.();
                  })}
                  messages={messages} restoring={restoringCreation} working={isLoading} recovery={errorMessage}
                  review={draftReview} onSend={(message, context) => sendMessage(message, false, context)} onDecide={resolveApproval} />
              ) : null}
              {hostContent ? <div className="mx-auto w-full max-w-[780px]">{hostContent}</div> : null}
              {otherApprovals.map((approval) => {
                const draft = approval.toolName === "expert_save_draft";
                const draftDetails = draft ? parseExpertDraftReview(approval.summary) : null;
                const blocked = draftDetails?.findings.some((finding) => finding.severity === "block");
                const instructionChange = approval.toolName === "expert_change_instructions";
                const change = instructionChange ? readInstructionProposal(approval.summary) : null;
                function decide(decision: "approved" | "denied") {
                  setApprovalError(null);
                  void resolveApproval(approval.requestId, decision).catch(() => {
                    setApprovalError("BrainDrive couldn't record your decision. Try again.");
                  });
                }
                return <section key={approval.requestId} aria-label={reviewLabel(approval.toolName)} aria-live="polite"
                  className={`mx-auto w-full max-w-[780px] space-y-3 rounded-xl border bg-bd-bg-secondary p-4 ${draft ? "border-bd-amber/60 sm:p-6" : "border-bd-border"}`}>
                  <h2 className="font-heading text-lg font-semibold text-bd-text-heading" tabIndex={-1} ref={focusReviewHeading}>{draft ? "Save this Expert?" : instructionChange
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
                    <ExpertFindings findings={change.findings} showPath />
                  </> : draftDetails ? <ExpertDraftReviewContent review={draftDetails} /> : draft ? (
                    <div className="space-y-3">
                      <p className="text-sm text-bd-text-secondary">Review the instructions and starting plan for this page.</p>
                      <div role="region" aria-label="Expert draft"
                        className="whitespace-pre-wrap break-words rounded-lg border border-bd-border bg-bd-bg-primary p-3 text-sm leading-relaxed text-bd-text-primary sm:p-4">
                        {approval.summary}
                      </div>
                    </div>
                  ) : <pre className="whitespace-pre-wrap break-words text-sm">{approval.summary}</pre>}
                  <div className="flex flex-wrap gap-3">
                    {(!instructionChange || change) ? <button type="button"
                      className="min-h-11 rounded-md bg-bd-amber px-3 py-2 text-bd-bg-primary"
                      disabled={blocked} onClick={() => decide("approved")}>{draft ? "Save Expert" : instructionChange ? "Change it" : "Approve"}</button> : null}
                    <button type="button" className="min-h-11 rounded-md border border-bd-border px-3 py-2"
                      onClick={() => decide("denied")}>{draft ? "Keep talking" : instructionChange ? "Keep as is" : "Decline"}</button>
                  </div>
                  {approvalError ? <p role="alert">{approvalError}</p> : null}
                </section>;
              })}
              {!creation && errorMessage}
            </MessageList>
          )) : contentOverride}
        </div>
      </div>
      <div className={showBottomComposer ? "hidden md:block" : "hidden"}>
        <Composer {...composerProps} inputRef={desktopInput} />
      </div>
      {mobileComposer}
    </div>
  );
}
