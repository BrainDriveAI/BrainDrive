import { ArrowLeft, ArrowRight, Check, Sparkles } from "lucide-react";
import { lazy, Suspense, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";

import type { ExpertCreationContext } from "@/api/expert-adapter";
import { GatewayError, type PendingApproval } from "@/api/types";
import { ChatTurn } from "@/components/chat/ChatTurn";
import { DraftComposer } from "@/components/chat/ComposerDock";
import MarkdownContent from "@/components/markdown/MarkdownContent";
import type { Message } from "@/types/ui";
import ExpertDraftEditor from "./ExpertDraftEditor";
import { editableExpertDraft, ExpertDraftReviewContent, parseExpertDraftReview, parseLegacyExpertDraft } from "./ExpertDraftReview";

export type ExpertCreationOptions = {
  firstRun?: boolean;
  takeInitialRequest?: () => string | undefined;
  onBack: () => void;
  onOpenSettings?: () => void;
  pageId?: string;
  onEditedDraftSaved?: () => void;
  onDraftDirtyChange?: (dirty: boolean) => void;
};

type ExpertCreationFormProps = ExpertCreationOptions & {
  messages: Message[];
  restoring: boolean;
  working: boolean;
  recovery?: ReactNode;
  review?: PendingApproval;
  onSend: (message: string, context: ExpertCreationContext) => boolean;
  onDecide: (requestId: string, decision: "approved" | "denied") => Promise<void>;
};

const focus = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-bd-amber";
const secondary = `inline-flex min-h-11 items-center justify-center rounded-lg border border-bd-border px-4 text-sm font-medium text-bd-text-primary hover:bg-bd-bg-hover disabled:opacity-50 ${focus}`;
const primary = `inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-bd-amber px-4 text-sm font-semibold text-bd-bg-primary hover:bg-bd-amber-hover disabled:opacity-50 ${focus}`;
const actions = "sticky bottom-0 z-10 flex flex-wrap items-center gap-2 border-t border-bd-border bg-bd-bg-secondary py-3";
const phases = ["Describe", "Shape", "Review"];
const draftRequest = "Please draft my Expert now.";
const preparingNextStep = "BrainDrive is preparing the next step";

const FirstRunCompose = import.meta.env.DEV
  ? lazy(async () => ({ default: (await import("@/components/onboarding/FirstConversation")).Compose }))
  : null;

function focusHeading(heading: HTMLHeadingElement | null) {
  heading?.focus();
}

function WaitingDots() {
  const [count, setCount] = useState(1);

  useEffect(() => {
    const timer = window.setInterval(() => setCount((current) => current % 5 + 1), 400);
    return () => window.clearInterval(timer);
  }, []);

  return <span aria-hidden="true" className="inline-block w-[5ch] whitespace-nowrap font-mono">{".".repeat(count)}</span>;
}

export default function ExpertCreationForm({
  firstRun, messages, restoring, working, recovery, review, onSend, onDecide, onBack, onOpenSettings, pageId, onEditedDraftSaved, onDraftDirtyChange,
}: ExpertCreationFormProps) {
  const inputId = useId();
  const [answer, setAnswer] = useState<string | null>(null);
  const [detailedForm, setDetailedForm] = useState(false);
  const [editingReview, setEditingReview] = useState<PendingApproval>();
  const [source, setSource] = useState<{ name: string; text: string } | null>(null);
  const [sourceError, setSourceError] = useState("");
  const [readingSource, setReadingSource] = useState(false);
  const activeReview = review ?? editingReview;
  const structuredDraft = activeReview ? parseExpertDraftReview(activeReview.summary) : null;
  const legacyDraft = activeReview && !structuredDraft ? parseLegacyExpertDraft(activeReview.summary) : null;
  const draft = structuredDraft ?? (legacyDraft ? {
    name: legacyDraft.name, instructions_path: "", files: [], findings: [], editable: legacyDraft,
  } : null);
  const blocked = draft?.findings.some((finding) => finding.severity === "block");
  const editProposal = draft && pageId && onEditedDraftSaved && onDraftDirtyChange ? editableExpertDraft(draft) : null;
  const [revising, setRevising] = useState(false);
  const [decision, setDecision] = useState<"approved" | "denied" | null>(null);
  const [decisionError, setDecisionError] = useState(false);
  const [workingLabel, setWorkingLabel] = useState(preparingNextStep);
  // Switching workspaces unmounts the interview. Protect an unsent answer
  // and any selected source with the same guard as edits to a reviewed draft.
  const unsent = firstRun && !activeReview && Boolean(answer?.trim() || source || readingSource);
  useEffect(() => {
    if (!unsent || !onDraftDirtyChange) return;
    onDraftDirtyChange(true);
    return () => onDraftDirtyChange(false);
  }, [unsent, onDraftDirtyChange]);

  const recentMessages = [...messages].reverse();
  const lastAnswer = recentMessages.find((message) => message.role === "user");
  const lastReply = recentMessages.find((message) => message.role === "assistant");
  const latestTurnStart = lastAnswer ? messages.lastIndexOf(lastAnswer) : -1;
  const started = Boolean(lastAnswer);
  // Interview text can stream. A draft stays in preparation until its review is ready.
  const hasReply = Boolean(lastReply?.content.trim() && messages.lastIndexOf(lastReply) > latestTurnStart);
  const showReply = started && !restoring && !revising && !activeReview && !recovery
    && hasReply && (!working || workingLabel === preparingNextStep);
  const waitingForReply = restoring || (working && !revising);
  const currentContextNotices = messages.slice(latestTurnStart + 1).filter((message) =>
    message.role === "notice" && message.presentation === "context-notice");
  const previousMessages = messages.filter((message, index) => {
    if (message.role === "notice") return message.presentation === "context-notice" && index < latestTurnStart;
    return (!showReply || message.id !== lastReply?.id) && (!recovery || message.id !== lastAnswer?.id);
  });
  const saveFailed = messages.slice(latestTurnStart + 1).some((message) =>
    message.role === "notice" && message.content === "BrainDrive couldn’t save this Expert.");
  const editingRequest = started && !hasReply && !revising;
  const input = answer ?? (editingRequest && !saveFailed ? lastAnswer?.content ?? "" : "");
  const describing = !lastReply;
  const canDraft = started && !revising && (!editingRequest || saveFailed);
  const phase = activeReview || revising ? 2 : started ? 1 : 0;
  const busy = working || restoring || readingSource || decision !== null;

  function send(message: string, label: string, action: ExpertCreationContext["action"] = "continue") {
    const submitted = source ? `${message}\n\nSource I chose for this draft: ${source.name}\n\n${source.text}` : message;
    const context: ExpertCreationContext = {
      stage: revising ? "review" : describing ? "describe" : "shape",
      action,
      available_actions: revising ? ["revise", "add_source"] : canDraft ? ["continue", "draft", "add_source"] : ["continue", "add_source"],
    };
    if (busy || !onSend(submitted, context)) return;
    setWorkingLabel(label);
    setAnswer(null);
    setSource(null);
    setSourceError("");
    setRevising(false);
  }

  function submitAnswer(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = input.trim();
    if (!text) return;
    if (revising) {
      send(`Please revise my Expert draft with this feedback and show me the updated draft.\n\n${text}`, "Preparing your revised draft", "revise");
    } else {
      send(text, preparingNextStep);
    }
  }

  function requestDraft() {
    const text = input.trim();
    send(text ? `${draftRequest} Please include this detail.\n\n${text}` : draftRequest, "Preparing your Expert draft", "draft");
  }

  async function approveProposal() {
    if (!review) throw new Error("BrainDrive couldn’t find this draft approval.");
    await onDecide(review.requestId, "approved");
    setWorkingLabel("Saving your Expert");
  }

  async function withdrawProposal() {
    if (!review) return;
    try {
      await onDecide(review.requestId, "denied");
    } catch (error) {
      // The owner can still review and save their own text after the AI's approval expires.
      if (!(error instanceof GatewayError && [404, 409].includes(error.status))) throw error;
    }
  }

  async function requestChanges() {
    await withdrawProposal();
    setEditingReview(undefined);
    setRevising(true);
  }

  async function decide(action: "approved" | "denied") {
    if (decision || (action === "approved" && blocked)) return;
    setDecision(action);
    setDecisionError(false);
    try {
      if (action === "approved") await approveProposal();
      else await requestChanges();
    } catch {
      setDecisionError(true);
    } finally {
      setDecision(null);
    }
  }

  const chatAnswer = firstRun && started && !onOpenSettings && !detailedForm && !revising
    && !activeReview && !recovery && !restoring;
  const currentStep = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (!chatAnswer) return;
    // Allow the bottom input to take its space before revealing the next question.
    const frame = requestAnimationFrame(() => currentStep.current?.scrollIntoView?.({ block: "start" }));
    return () => cancelAnimationFrame(frame);
  }, [chatAnswer, lastAnswer?.id, lastReply?.id, waitingForReply]);

  const fieldLabel = revising ? "What would you like to change?"
    : editingRequest ? "Your request" : started ? "Your answer" : "What should this Expert help you do?";

  const backToSetup = !started && !restoring ? (
    <button type="button" onClick={onBack}
      className={`inline-flex min-h-11 items-center gap-2 rounded-md pr-2 text-sm text-bd-text-secondary hover:text-bd-text-primary ${focus}`}>
      <ArrowLeft size={16} aria-hidden="true" /> Back to setup
    </button>
  ) : null;

  // The first request uses the same introduction as the setup screen.
  if (FirstRunCompose && firstRun && !detailedForm && !messages.length && !busy && !recovery && !activeReview &&
      !revising && !onOpenSettings) {
    return (
      <section aria-label="Create an Expert" className="mx-auto w-full max-w-[550px] space-y-4 text-[17px] leading-[1.43] text-bd-text-primary">
        {backToSetup}
        <p className="text-sm">Send uses your configured model. Provider charges may apply.</p>
        <Suspense fallback={<p role="status">Loading Expert creation…</p>}>
          <FirstRunCompose page="expert" draft={input} onDraftChange={setAnswer}
            onSend={(text) => send(text.trim(), preparingNextStep)} />
        </Suspense>
        <button type="button" onClick={() => setDetailedForm(true)}
          className={`min-h-11 text-sm text-bd-text-secondary underline underline-offset-4 ${focus}`}>
          Use detailed form and add sources
        </button>
      </section>
    );
  }

  return (
    <section aria-label="Create an Expert" className={chatAnswer ? "space-y-4"
      : "space-y-5 rounded-2xl border border-bd-border bg-bd-bg-secondary p-5 sm:space-y-6 sm:p-8"}>
      {backToSetup}
      {chatAnswer ? previousMessages.map((message) => message.role === "notice"
        ? <p key={message.id} className="text-xs text-bd-text-secondary">{message.content}</p>
        : <ChatTurn key={message.id} message={message} />
      ) : (
        <>
          <div className="flex items-start gap-4">
            <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-bd-amber/10 text-bd-amber">
              <Sparkles size={21} strokeWidth={1.5} aria-hidden="true" />
            </span>
            <div className="space-y-1">
              <h1 tabIndex={-1} ref={focusHeading} className="font-heading text-2xl font-semibold text-bd-text-heading sm:text-3xl">
                Create an Expert
              </h1>
              {!started && !restoring ? <div className="max-w-lg space-y-1 text-sm leading-relaxed text-bd-text-secondary">
                <p>Describe what you want help with. You can review and edit your Expert before saving.</p>
                <p>Instructions guide how your Expert helps. Skills are optional.</p>
              </div> : null}
            </div>
          </div>
          <ol aria-label="Expert creation progress" className="grid grid-cols-3 gap-2 text-sm">
            {phases.map((label, index) => (
              <li key={label} aria-current={index === phase ? "step" : undefined}
                className={`flex flex-wrap items-center gap-1.5 rounded-lg border px-2 py-2 sm:px-3 ${index === phase
                  ? "border-bd-amber/50 bg-bd-amber/10 font-semibold text-bd-text-heading"
                  : "border-bd-border text-bd-text-secondary"}`}>
                {index < phase ? <Check size={14} aria-hidden="true" className="text-bd-amber" /> : null}
                {label}
              </li>
            ))}
          </ol>
        </>
      )}
      {currentContextNotices.map((notice) => (
        <p key={notice.id} role="status" className="text-xs leading-relaxed text-bd-text-secondary">{notice.content}</p>
      ))}
      {recovery ? (
        <div className="space-y-3">
          {recovery}
          {lastAnswer ? (
            <div className="rounded-xl border border-bd-border p-4 text-sm">
              <h2 className="font-semibold text-bd-text-heading">Your request</h2>
              <p className="mt-2 whitespace-pre-wrap break-words text-bd-text-secondary">{lastAnswer.content}</p>
            </div>
          ) : null}
        </div>
      ) : null}
      {activeReview ? (
        <section key={activeReview.requestId} aria-label="Review Expert draft" className="space-y-4">
          <header className="space-y-1">
            <h2 ref={focusHeading} tabIndex={-1} className="font-heading text-lg font-semibold text-bd-text-heading">Review your draft</h2>
            <p className="text-sm leading-relaxed text-bd-text-secondary">{editProposal
              ? "Edit the instructions below, or select Request changes to have BrainDrive revise the draft."
              : "If you’d like an editable draft, choose Request changes and ask BrainDrive for a new draft."}</p>
          </header>
          {editProposal && draft && pageId && onEditedDraftSaved && onDraftDirtyChange ? <ExpertDraftEditor
            pageId={pageId} initial={editProposal} proposal={draft} requiresCheck={Boolean(legacyDraft)}
            onApproveProposal={approveProposal} onWithdrawProposal={async () => {
              setEditingReview(activeReview);
              await withdrawProposal();
            }} onRequestChanges={requestChanges}
            onSaved={onEditedDraftSaved} onDirtyChange={(dirty) => {
              setEditingReview(dirty ? activeReview : undefined);
              onDraftDirtyChange(dirty);
            }} /> : <>
            {draft ? <ExpertDraftReviewContent review={draft} /> : <div role="region" aria-label="Expert draft"
              className="whitespace-pre-wrap break-words rounded-xl border border-bd-border bg-bd-bg-primary p-4 text-sm leading-relaxed text-bd-text-primary">
              {activeReview.summary}
            </div>}
            <div className="flex flex-wrap items-center gap-2 border-t border-bd-border pt-3">
              <button type="button" className={primary} disabled={decision !== null || blocked} onClick={() => void decide("approved")}>
                {decision === "approved" ? "Saving…" : "Save Expert"}
              </button>
              <button type="button" className={secondary} disabled={decision !== null} onClick={() => void decide("denied")}>Request changes</button>
            </div>
            {decisionError ? <p role="alert" className="text-sm text-red-400">BrainDrive couldn’t record your choice. Try again.</p> : null}
          </>}
        </section>
      ) : recovery ? null : waitingForReply && !showReply ? (
        <p role="status" className="rounded-xl border border-bd-border bg-bd-bg-primary p-4 text-sm text-bd-text-secondary">
          {restoring ? "Loading your answers" : workingLabel}<WaitingDots />
        </p>
      ) : (
        <form ref={currentStep} onSubmit={submitAnswer} className="space-y-4">
          {showReply && lastReply?.role === "assistant" && chatAnswer ? (
            <ChatTurn message={lastReply} />
          ) : showReply && lastReply ? (
            <div className="rounded-xl border border-bd-border bg-bd-bg-primary p-4">
              <h2 key={lastReply.id} ref={focusHeading} tabIndex={-1} className="mb-2 text-sm font-semibold text-bd-text-heading">
                From BrainDrive
              </h2>
              <div className="prose-bd break-words text-sm leading-relaxed text-bd-text-primary">
                <MarkdownContent content={lastReply.content} />
              </div>
            </div>
          ) : null}
          {!waitingForReply ? <>
            {revising ? <h2 ref={focusHeading} tabIndex={-1} className="font-heading text-lg font-semibold text-bd-text-heading">
              Revise the draft
            </h2> : null}
            {revising && working ? <p role="status" className="text-sm text-bd-text-secondary">Opening the draft for changes<WaitingDots /></p> : null}
            {saveFailed ? (
              <p role="alert" className="text-sm text-red-400">BrainDrive couldn’t save this Expert. Draft it again to retry.</p>
            ) : null}
            <div className="space-y-2">
              {chatAnswer ? (
                <DraftComposer disabled={busy} onSend={(text) => send(text, preparingNextStep)}
                  draft={{ value: input, onChange: setAnswer, label: fieldLabel, actionLabel: "Continue" }} />
              ) : (
                <>
                  <label htmlFor={inputId} className="block text-sm font-semibold text-bd-text-heading">{fieldLabel}</label>
                  <textarea id={inputId} rows={started ? 3 : 4} required value={input}
                    onChange={(event) => setAnswer(event.target.value)}
                    placeholder={revising ? "For example, include a due date for each action."
                      : started ? undefined : "For example, turn my meeting notes into a short list of next steps."}
                    className={`block w-full resize-y rounded-xl border border-bd-border bg-bd-bg-primary px-4 py-3 text-base leading-relaxed text-bd-text-primary placeholder:text-bd-text-muted ${focus}`} />
                </>
              )}
              {canDraft && hasReply && !onOpenSettings ? (
                <p className="text-sm text-bd-text-secondary">Answer to refine your Expert, or draft it with what you’ve shared.</p>
              ) : null}
            </div>
            <div className="space-y-2 text-sm">
              {source ? <div className="flex flex-wrap items-center gap-2 rounded-lg border border-bd-border p-2">
                <span className="break-all">Selected source {source.name}</span>
                <button type="button" className={secondary} disabled={busy} onClick={() => setSource(null)}>Remove source</button>
              </div> : <label className={`relative ${secondary} cursor-pointer`}>
                Add a source
                <input type="file" aria-label="Add a source" accept=".md,.txt,.csv,text/plain,text/markdown,text/csv"
                  className="absolute inset-0 cursor-pointer opacity-0" disabled={busy} onChange={(event) => {
                    const file = event.target.files?.[0];
                    event.target.value = "";
                    if (!file) return;
                    setSourceError("");
                    if (file.size > 16_000 || !/\.(?:md|txt|csv)$/iu.test(file.name)) {
                      setSourceError("Choose a Markdown, text, or CSV file no larger than 16 KB.");
                      return;
                    }
                    setReadingSource(true);
                    void file.text().then((text) => {
                      if (!text.trim() || text.includes("\0")) setSourceError("Choose a readable file with some text.");
                      else setSource({ name: file.name, text });
                    }).catch(() => setSourceError("BrainDrive couldn’t read this source.")).finally(() => setReadingSource(false));
                  }} />
              </label>}
              {sourceError ? <p role="alert" className="text-red-400">{sourceError}</p> : null}
            </div>
            <div className={chatAnswer ? "flex flex-wrap gap-2" : actions}>
              {onOpenSettings ? (
                <>
                  <button type="button" onClick={onOpenSettings} className={secondary}>Open Settings</button>
                  <p className="text-sm text-bd-text-secondary">Set up a model to continue.</p>
                </>
              ) : (
                <>
                  {!chatAnswer && (
                    <button type="submit" disabled={busy || !input.trim()} className={primary}>
                      {revising ? "Update draft" : describing ? "Continue with BrainDrive" : "Continue"}
                      <ArrowRight size={16} aria-hidden="true" />
                    </button>
                  )}
                  {canDraft ? (
                    <button type="button" disabled={busy} className={secondary} onClick={requestDraft}>Draft Expert</button>
                  ) : null}
                </>
              )}
            </div>
          </> : null}
        </form>
      )}
      {!chatAnswer && previousMessages.length > 0 ? (
        <details className="rounded-lg border border-bd-border px-3 py-2 text-sm text-bd-text-secondary">
          <summary className={`cursor-pointer rounded-sm py-1 ${focus}`}>Previous answers</summary>
          <ol className="mt-2 space-y-3 border-t border-bd-border py-2">
            {previousMessages.map((message) => (
              <li key={message.id}>
                {message.role === "notice" ? null : (
                  <p className="font-semibold text-bd-text-heading">{message.role === "user" ? "You" : "BrainDrive"}</p>
                )}
                <p className="whitespace-pre-wrap break-words">{message.content}</p>
              </li>
            ))}
          </ol>
        </details>
      ) : null}
    </section>
  );
}
