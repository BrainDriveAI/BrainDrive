import { useState } from "react";
import { isRootAgentProjectId } from "@/lib/rootAgent";
import type { ExpertWelcome } from "@/types/ui";

const YOUR_AGENT_SUGGESTIONS = [
  "I want to get my finances in order",
  "I'm thinking about changing careers",
  "My fitness has slipped and I want a plan",
  "Help me think through a tough conversation"
];

type EmptyStateProps = {
  projectId?: string | null;
  expertWelcome?: ExpertWelcome;
  onSuggestionClick?: (suggestion: string) => void;
  onStartInterview?: () => void;
};

export default function EmptyState({ projectId, expertWelcome, onSuggestionClick, onStartInterview }: EmptyStateProps) {
  const [interviewStarted, setInterviewStarted] = useState(false);
  const isYourAgent = isRootAgentProjectId(projectId);
  const openingQuestion = expertWelcome?.opening_question;

  function start() {
    if (!openingQuestion) {
      onSuggestionClick?.("Let's get started");
      return;
    }
    setInterviewStarted(true);
    onStartInterview?.();
  }

  if (interviewStarted && openingQuestion && !isYourAgent) {
    return (
      <div className="h-full overflow-y-auto px-4 pb-[calc(var(--mobile-composer-height,0px)+1.5rem)] pt-6 sm:px-6 md:pb-6">
        <p className="mx-auto w-full max-w-[780px] break-words py-4 text-[15px] leading-7 text-bd-text-primary">
          {openingQuestion}
        </p>
      </div>
    );
  }

  return (
    <div
      className="flex flex-col items-center justify-center overflow-y-auto px-6 pb-[calc(var(--mobile-composer-height,0px)+4rem)] md:pb-16"
      style={{ height: '100%', WebkitOverflowScrolling: "touch", touchAction: "pan-y" }}
    >
      <img
        src="/braindrive-logo.svg"
        alt="BrainDrive"
        className="mb-6 h-10 w-auto opacity-40"
      />

      <h2 className="max-w-full break-words text-center font-heading text-lg font-medium text-bd-text-heading">
        {isYourAgent ? "Welcome to BrainDrive" : expertWelcome?.title ?? "What would you like to work on?"}
      </h2>

      <p className="mt-2 w-full max-w-[400px] break-words text-center text-sm text-bd-text-muted">
        {isYourAgent
          ? "Pick something on your mind right now — a goal, a problem, a decision — and let's make progress on it in the next five minutes."
          : expertWelcome?.description ?? "Tell me what's on your mind and I'll help you make progress."}
      </p>

      {isYourAgent ? (
        <div className="mt-8 flex flex-wrap justify-center gap-2">
          {YOUR_AGENT_SUGGESTIONS.map((suggestion) => (
            <button
              key={suggestion}
              type="button"
              onClick={() => onSuggestionClick?.(suggestion)}
              className="rounded-xl border border-bd-border bg-bd-bg-secondary px-4 py-2.5 text-sm text-bd-text-secondary transition-all duration-200 hover:border-bd-amber/40 hover:bg-bd-bg-tertiary"
            >
              {suggestion}
            </button>
          ))}
        </div>
      ) : (
        <>
          {openingQuestion && (
            <p className="mt-6 max-w-[400px] break-words text-center text-base font-medium text-bd-text-primary">
              {openingQuestion}
            </p>
          )}
          {(!openingQuestion || onStartInterview) && (
            <button type="button" onClick={start}
              className="mt-8 rounded-xl bg-bd-amber px-6 py-3 text-sm font-medium text-bd-bg-primary transition-colors hover:bg-bd-amber-hover">
              Let's get started
            </button>
          )}
        </>
      )}
    </div>
  );
}
