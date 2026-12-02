import { isRootAgentProjectId } from "@/lib/rootAgent";

const YOUR_AGENT_SUGGESTIONS = [
  "I want to get my finances in order",
  "I'm thinking about changing careers",
  "My fitness has slipped and I want a plan",
  "Help me think through a tough conversation"
];

const EXPERT_INTROS = new Map<string, readonly [string, string]>([
  ["finance", ["Let's get your finances organized", "We'll spend about 5 minutes figuring out where you are and where you want to be. Then we'll build a spec and action plan together."]],
  ["fitness", ["Let's build a plan for your health", "We'll spend about 5 minutes talking through your situation and goals. Then we'll put together a spec and action plan."]],
  ["career", ["Let's map out your career", "We'll spend about 5 minutes on what's happening and what you're aiming for. Then we'll build a strategy together."]],
  ["relationships", ["Let's invest in the people who matter", "We'll spend about 5 minutes on what's on your mind. Then we'll put together a plan to make progress."]],
  ["start a business", ["Let's find a business idea worth testing", "We'll talk through what you want to build and the time and money you have. Then we'll pick a first step with the people it's for."]],
] as const);

type EmptyStateProps = {
  projectId?: string | null;
  projectName?: string | null;
  onSuggestionClick?: (suggestion: string) => void;
};

export default function EmptyState({ projectId, projectName, onSuggestionClick }: EmptyStateProps) {
  const isYourAgent = isRootAgentProjectId(projectId);
  const expertName = projectName?.trim().toLowerCase() ?? projectId;
  const intro = EXPERT_INTROS.get(expertName ?? "");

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

      <h2 className="text-center font-heading text-lg font-medium text-bd-text-heading">
        {isYourAgent ? "Welcome to BrainDrive" : intro?.[0] ?? "What would you like to work on?"}
      </h2>

      <p className="mt-2 max-w-[400px] text-center text-sm text-bd-text-muted">
        {isYourAgent
          ? "Pick something on your mind right now — a goal, a problem, a decision — and let's make progress on it in the next five minutes."
          : intro?.[1] ?? "Tell me what's on your mind and I'll help you make progress."}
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
        <button type="button" onClick={() => onSuggestionClick?.("Let's get started")}
          className="mt-8 rounded-xl bg-bd-amber px-6 py-3 text-sm font-medium text-bd-bg-primary transition-colors hover:bg-bd-amber-hover">
          Let's get started
        </button>
      )}
    </div>
  );
}
