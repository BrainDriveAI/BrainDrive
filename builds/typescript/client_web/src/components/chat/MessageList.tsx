import { Fragment, useCallback, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ArrowDown } from "lucide-react";

import type { Message, PageWorkSave } from "@/types/ui";
import MarkdownContent from "@/components/markdown/MarkdownContent";
import { ExpertReviewCard, ExpertSavedNotice } from "@/components/experts/ExpertPage";
import TypingIndicator from "./TypingIndicator";

export type ConversationScrollPosition = { top: number; atBottom: boolean };

type MessageListProps = {
  messages: Message[];
  isTyping?: boolean;
  typingStatus?: string;
  activePageName?: string | null;
  showJumpButton?: boolean;
  conversationScroll?: {
    id: string;
    positions: Map<string, ConversationScrollPosition>;
    ready: boolean;
    streaming: boolean;
  };
  onOpenExpertSettings?: () => void;
  openingQuestion?: string;
  revealExpertSave?: () => boolean;
  children?: ReactNode;
};

type SavedWorkGroup = { id: string; turnId: string; saves: PageWorkSave[] };

function ExpertOpening({ question }: { question: string }) {
  return (
    <article aria-label="Expert opening question" className="py-4">
      <p className="whitespace-pre-wrap break-words text-[15px] leading-7 text-bd-text-primary">{question}</p>
    </article>
  );
}

function groupPageWorkSaves(messages: Message[]): (Message | SavedWorkGroup)[] {
  const items: (Message | SavedWorkGroup)[] = [];
  for (const message of messages) {
    if (message.role !== "notice" || !message.pageWork) {
      items.push(message);
      continue;
    }
    const save = message.pageWork;
    const previous = items.at(-1);
    if (previous && "saves" in previous && previous.turnId === save.turnId) {
      previous.saves.push(save);
    } else {
      items.push({ id: message.id, turnId: save.turnId, saves: [save] });
    }
  }
  return items;
}

const pageFileOrder = ["Your Goals", "Your Plan", "Your Journal"];

function SavedPageWork({ saves, activePageName }: { saves: PageWorkSave[]; activePageName?: string | null }) {
  const details = new Map<string, { order: number; changes: string[] }>();
  for (const save of saves) {
    for (const file of save.files) {
      const label = save.page && save.page !== activePageName ? `${file.title} (${save.page})` : file.title;
      const existing = details.get(label);
      if (existing) existing.changes.push(file.detail);
      else details.set(label, { order: pageFileOrder.indexOf(file.title), changes: [file.detail] });
    }
  }
  const files = [...details].sort((a, b) => a[1].order - b[1].order);

  return (
    <details aria-label="Saved page changes" className="rounded-md border border-bd-border/70 bg-bd-bg-secondary/50 text-sm">
      <summary className="cursor-pointer break-words px-3 py-2 text-bd-text-secondary hover:text-bd-text-primary">
        <span>Saved: {files.map(([label]) => label).join(", ")}</span>
      </summary>
      <div className="space-y-3 border-t border-bd-border/70 px-3 py-3">
        <p className="text-xs font-medium text-bd-text-muted">From BrainDrive</p>
        {files.map(([label, { changes }]) => (
          <section aria-label={label} key={label} className="space-y-1.5 break-words">
            <p className="font-medium text-bd-text-heading">{label}</p>
            {changes.map((change, index) => (
              <div key={index} className="text-bd-text-secondary"><MarkdownContent content={change} /></div>
            ))}
          </section>
        ))}
      </div>
    </details>
  );
}

export default function MessageList({
  messages,
  isTyping = false,
  typingStatus,
  activePageName,
  showJumpButton = true,
  conversationScroll,
  onOpenExpertSettings,
  openingQuestion,
  revealExpertSave,
  children
}: MessageListProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const expertSavedRef = useRef<HTMLElement>(null);
  const [showJumpToBottom, setShowJumpToBottom] = useState(false);
  const isNearBottomRef = useRef(true);
  const prevMessageCountRef = useRef(0);
  const hasRenderedMessagesRef = useRef(false);
  const restoredConversationRef = useRef<string | null>(null);
  const { id: scrollConversationId, positions, ready, streaming } = conversationScroll ?? {};
  const expertSave = messages.filter((message) => message.role === "notice" && message.presentation === "expert-saved").at(-1);
  const expertSaveId = expertSave?.id;
  const hasOpening = Boolean(openingQuestion || messages.some((message) => message.role === "user" && message.openingQuestion));

  const updateScrollIndicators = useCallback((container: HTMLDivElement) => {
    const distanceFromBottom = container.scrollHeight - container.scrollTop - container.clientHeight;
    isNearBottomRef.current = distanceFromBottom < 150;
    setShowJumpToBottom(distanceFromBottom > 150);
  }, []);

  useLayoutEffect(() => {
    const container = scrollRef.current;
    if (!container) return;

    function rememberPosition() {
      if (!container || !positions || !scrollConversationId || restoredConversationRef.current !== scrollConversationId) return;
      positions.set(scrollConversationId, {
        top: Math.max(0, container.scrollTop),
        atBottom: container.scrollHeight - container.scrollTop - container.clientHeight <= 2,
      });
    }

    function handleScroll() {
      if (!container) return;
      updateScrollIndicators(container);
      rememberPosition();
    }

    container.addEventListener("scroll", handleScroll);
    return () => {
      rememberPosition();
      container.removeEventListener("scroll", handleScroll);
    };
  }, [positions, scrollConversationId, updateScrollIndicators]);

  // Keep assistant replies anchored so users can read from the start as content streams in.
  // User messages still scroll down to reveal the submitted prompt and response area.
  useLayoutEffect(() => {
    const container = scrollRef.current;
    if (!container) return;
    const messageCount = messages.length;
    if (scrollConversationId && (!ready || messageCount === 0)) return;

    const shouldRestore = Boolean(scrollConversationId && restoredConversationRef.current !== scrollConversationId);
    const lastMessage = messages[messageCount - 1];
    const shouldScrollForNewUserMessage =
      hasRenderedMessagesRef.current &&
      messageCount > prevMessageCountRef.current &&
      lastMessage?.role === "user" &&
      isNearBottomRef.current;

    const savedNotice = expertSavedRef.current;
    if (savedNotice && revealExpertSave?.()) {
      // A confirmed creation suddenly replaces the builder with the full chat history.
      savedNotice.scrollIntoView({ block: "start" });
      updateScrollIndicators(container);
    } else if (shouldRestore && scrollConversationId) {
      // Assigning an ID to a draft already on screen should keep its current viewport.
      const draftAlreadyVisible = restoredConversationRef.current === null && prevMessageCountRef.current > 0;
      if (!draftAlreadyVisible) {
        const position = positions?.get(scrollConversationId);
        if (position && (!position.atBottom || streaming)) {
          container.scrollTop = position.top;
        } else if (!streaming) {
          container.scrollTop = container.scrollHeight;
        }
      }
      updateScrollIndicators(container);
    } else if (shouldScrollForNewUserMessage) {
      bottomRef.current?.scrollIntoView({ behavior: "smooth" });
    }

    restoredConversationRef.current = scrollConversationId ?? null;
    hasRenderedMessagesRef.current = true;
    prevMessageCountRef.current = messageCount;
  }, [messages, scrollConversationId, positions, ready, streaming, revealExpertSave, updateScrollIndicators]);

  function scrollToBottom() {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
    setShowJumpToBottom(false);
  }

  return (
    <div
      ref={scrollRef}
      className="relative overflow-y-auto overscroll-contain px-4 pb-[calc(var(--mobile-composer-height,0px)+1.5rem)] pt-6 sm:px-6 md:pb-6"
      style={{
        height: '100%',
        WebkitOverflowScrolling: "touch",
        touchAction: "pan-y",
        overflowY: 'auto',
        paddingLeft: "max(1rem, var(--safe-area-left))",
        paddingRight: "max(1rem, var(--safe-area-right))"
      }}
    >
      <div className="mx-auto flex w-full max-w-[780px] flex-col gap-4">
        {groupPageWorkSaves(messages).map((message) => {
          if ("saves" in message) {
            return <SavedPageWork key={message.id} saves={message.saves} activePageName={activePageName} />;
          }
          if (message.role === "notice") {
            if (message.presentation === "context-notice") {
              return <p key={message.id} role="status" className="text-xs leading-relaxed text-bd-text-secondary">{message.content}</p>;
            }
            if (message.presentation === "expert-saved" && onOpenExpertSettings) {
              return <ExpertSavedNotice key={message.id} onOpenSettings={onOpenExpertSettings}
                showReplyHint={!hasOpening}
                ref={message.id === expertSaveId ? expertSavedRef : undefined} />;
            }
            if (message.presentation) {
              return <ExpertReviewCard key={message.id} label={message.label ?? "From BrainDrive"} tone="plain">
                <p role="status" className="whitespace-pre-wrap break-words">{message.content}</p>
              </ExpertReviewCard>;
            }
            return <section key={message.id} aria-label={message.label ?? "Saved page change"} className="rounded-lg border border-bd-border p-4 text-sm">
              <p className="font-heading text-bd-text-heading">From BrainDrive</p>
              {message.label === "Saved Expert skill"
                ? <pre role="status" className="whitespace-pre-wrap break-words">{message.content}</pre>
                : <p role="status" className="break-words">{message.content}</p>}
            </section>;
          }
          if (message.role === "assistant") {
            return (
              <article key={message.id} className="py-4">
                <div className="prose-bd max-w-full text-[15px] leading-7 text-bd-text-primary">
                  <MarkdownContent content={message.content} preserveLineBreaks />
                </div>
              </article>
            );
          }

          return (
            <Fragment key={message.id}>
              {message.openingQuestion && <ExpertOpening question={message.openingQuestion} />}
              <article className="py-4">
                <div className="flex justify-end">
                  <div className="ml-auto w-fit max-w-[80%] rounded-[24px] bg-bd-bg-tertiary px-5 py-4 text-right">
                    <div className="whitespace-pre-wrap text-[15px] leading-7 text-bd-text-primary">
                      {message.content}
                    </div>
                  </div>
                </div>
              </article>
            </Fragment>
          );
        })}

        {openingQuestion && <ExpertOpening question={openingQuestion} />}
        {isTyping && <TypingIndicator statusText={typingStatus} />}

        {children}

        <div ref={bottomRef} />
      </div>

      {showJumpButton && showJumpToBottom && (
        <button
          type="button"
          aria-label="Jump to bottom"
          onClick={scrollToBottom}
          className="absolute bottom-[calc(var(--mobile-composer-height,0px)+1rem)] left-1/2 z-10 flex h-8 w-8 -translate-x-1/2 items-center justify-center rounded-full border border-bd-border bg-bd-bg-secondary shadow-lg transition-all duration-200 hover:bg-bd-bg-tertiary md:bottom-4"
        >
          <ArrowDown size={16} strokeWidth={1.5} className="text-bd-text-secondary" />
        </button>
      )}
    </div>
  );
}
