import { Check, Sparkles } from "lucide-react";

const capabilities = [
  "Follow your instructions: what it's for, how it works with you, how it talks",
  "Work from files you give it, like a price list, your notes or a checklist",
  "Learn how you like a task done and do it that way every time",
  "Use what's already in your BrainDrive.",
];

function focusHeading(heading: HTMLHeadingElement | null) {
  heading?.focus({ preventScroll: true });
}

export default function ExpertCreateIntro({ entry, onOpenSettings }: {
  entry: "create" | "typed";
  onOpenSettings?: () => void;
}) {
  return (
    <section aria-label="Create an Expert" className="space-y-4 rounded-xl border border-bd-border bg-bd-bg-secondary p-4 sm:p-6">
      <div className="flex items-start gap-3">
        <span className="grid size-10 shrink-0 place-items-center rounded-lg bg-bd-bg-tertiary text-bd-amber">
          <Sparkles size={19} strokeWidth={1.5} aria-hidden="true" />
        </span>
        <div className="space-y-1">
          <p className="text-xs font-medium text-bd-text-secondary">From BrainDrive</p>
          <h1 tabIndex={-1} ref={entry === "create" ? focusHeading : undefined}
            className="font-heading text-xl font-semibold text-bd-text-heading sm:text-2xl">
            Create an Expert
          </h1>
        </div>
      </div>
      <div className="space-y-3 text-sm leading-relaxed text-bd-text-primary">
        <p>{entry === "typed"
          ? "Got it. Here's what an Expert can do today:"
          : "Let's create your Expert. Here's what an Expert can do today:"}</p>
        <ul className="grid gap-x-5 gap-y-2 sm:grid-cols-2">
          {capabilities.map((capability) => (
            <li key={capability} className="flex items-start gap-2">
              <Check size={15} aria-hidden="true" className="mt-1 shrink-0 text-bd-amber" />
              <span>{capability}</span>
            </li>
          ))}
        </ul>
        <div className="border-t border-bd-border pt-3 text-bd-text-secondary">
          <p>Coming later: looking things up on the web, connecting to your other apps, and working on its own.</p>
          <a href="https://community.braindrive.ai" target="_blank" rel="noreferrer"
            className="inline-flex items-center rounded-sm py-1 text-bd-amber underline underline-offset-4 focus-visible:outline focus-visible:outline-2 focus-visible:outline-bd-amber">
            BrainDrive community forum
          </a>
        </div>
      </div>
      {entry === "create" ? (
        <div className="space-y-1 rounded-lg bg-bd-bg-tertiary p-3 sm:p-4">
          <p className="font-heading text-base font-semibold text-bd-text-heading">What would you like it to help with?</p>
          <p className="text-sm leading-relaxed text-bd-text-secondary">For example, “Help me turn my meeting notes into a short list of next steps.”</p>
        </div>
      ) : null}
      {onOpenSettings ? (
        <div className="space-y-2 border-t border-bd-border pt-3 text-sm text-bd-text-primary">
          <p>Set up a model in BrainDrive Settings to continue the interview.</p>
          <button type="button" onClick={onOpenSettings}
            className="min-h-11 rounded-lg border border-bd-border px-4 py-2 text-sm hover:bg-bd-bg-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-bd-amber">
            Open Settings
          </button>
        </div>
      ) : null}
    </section>
  );
}
