import { ArrowLeft, ArrowUpRight, ChevronDown, FilePlus, FileText, MessagesSquare, PackageOpen, ShieldCheck, Sparkles, Trash2, TriangleAlert } from "lucide-react";
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode, type Ref } from "react";

import {
  addExpertSkill, createExpert, createExpertWorkFile, downloadExpertExport, getExpertSettings, installExpert,
  readExpertFile, removeExpertSkill, reviewExpertCreation, ExpertReviewError, reviewExpertExport, reviewExpertInstall, reviewExpertInstructionEdit, saveExpertFile,
  type ExpertDraft, type ExpertFinding, type ExpertExportOptions, type ExpertExportReview, type ExpertFile, type ExpertInstallReview,
  type ExpertSettings, type InstallSource,
} from "@/api/expert-adapter";
import { ExpertDraftReviewContent, ExpertFindings } from "./ExpertDraftReview";
import { deleteProject } from "@/api/gateway-adapter";
import { formatFileSavedAt, sidebarFileLabel } from "@/components/layout/sidebar-labels";
import type { Project, ProjectFile } from "@/types/ui";

export type ExpertPageView = "chat" | "files" | "settings";

const shareCommandPrefix = "(?:(?:please|(?:can|could|would) you) )?";
const shareCommandTarget = "(?:this|my) expert";
const shareCommandFormat = " as (?:an? )?(?:(?:agent )?plugin(?: file)?|zip(?: file| archive)?)";
const shareCommand = new RegExp(
  `^${shareCommandPrefix}(?:(?:share|export) ${shareCommandTarget}(?:${shareCommandFormat})?|save ${shareCommandTarget}${shareCommandFormat})(?:,? please)?[.!?]?$`,
  "iu",
);

export function isExpertShareCommand(message: string): boolean {
  // Match complete, direct composer commands. Quoted text and mixed requests belong in chat.
  return shareCommand.test(message.trim().replace(/[ \t]+/gu, " "));
}

const focus = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-bd-amber";
const button = `min-h-11 rounded-lg border border-bd-border px-4 py-2 text-sm hover:bg-bd-bg-hover disabled:opacity-50 ${focus}`;
const primary = `min-h-11 rounded-lg bg-bd-amber px-4 py-2 text-sm font-medium text-bd-bg-primary hover:bg-bd-amber-hover disabled:opacity-50 ${focus}`;
const field = `mt-1 block w-full rounded-lg border border-bd-border bg-bd-bg-primary px-3 py-2 text-sm ${focus}`;
const maxWorkFileLength = 200_000;
const memoryNotice = "Like every Expert, this one can read all of your Memory through Your Agent, and the AI model you chose sees whatever is sent to it. It has no web search or other outside tools. It can add notes, plans and what it learns. It cannot change your preferences, instructions or other Experts without your approval.";

const expertsForumUrl = "https://community.braindrive.ai/c/experts/37";
const expertRequestsUrl = "https://community.braindrive.ai/t/389";

function ExpertsForumLink({ share = false }: { share?: boolean }) {
  // A browser or desktop shell can silently block a new window.
  return <div className="space-y-1">
    <a href={expertsForumUrl} target="_blank" rel="noreferrer"
      className={share ? `inline-flex items-center ${button}` : `inline-flex items-center gap-1 rounded-sm py-1 text-sm text-bd-amber underline underline-offset-4 ${focus}`}>
      {share ? "Share on the forum" : <>Browse the forum <ArrowUpRight size={14} aria-hidden="true" /></>}
    </a>
    <p className="text-sm text-bd-text-secondary">If the forum doesn’t open, copy the address below.</p>
    <p className="select-all break-all text-sm text-bd-text-primary">{expertsForumUrl}</p>
  </div>;
}

function ErrorNotice({ error }: { error: string | null }) {
  return error ? <p role="alert" className="text-sm text-red-400">{error}</p> : null;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : "That action couldn't be completed.";
}

export function ExpertPage({
  page, view, files, loadingFiles, filesError, openFile, onInstalled, onDeleted, onCreate, onBack, onCloseSettingsFile, onDirtyChange, onFilesChanged, onShare,
  startInstall, onInstall, onCancelInstall, setupReply, onManifestSaved,
  writingDraft, onWriteDraft, onCancelDraft, onCreated,
}: {
  page: Project;
  view: ExpertPageView;
  files: ProjectFile[];
  loadingFiles: boolean;
  filesError: boolean;
  openFile: (file: ProjectFile) => void;
  onInstalled: () => void;
  onDeleted: () => void;
  onCreate: () => void;
  onBack: () => void;
  onCloseSettingsFile: (close: () => void) => void;
  onDirtyChange: (dirty: boolean) => void;
  onFilesChanged: () => Promise<ProjectFile[]>;
  onShare: (review: ExpertExportReview) => void;
  startInstall: boolean;
  onInstall: () => void;
  onCancelInstall: () => void;
  setupReply?: ReactNode;
  onManifestSaved: () => void;
  writingDraft: boolean;
  onWriteDraft: () => void;
  onCancelDraft: () => void;
  onCreated: () => void;
}) {
  const blank = page.expertInstanceId === null;
  const title = view === "files" ? "Your Files" : view === "settings" ? "Page Settings" : "New page";
  const pageBack = view === "chat" ? undefined : onBack;
  if (!blank && view !== "files") {
    return <ExpertPageSettings page={page} title={title} onBack={pageBack} onCloseSettingsFile={onCloseSettingsFile}
      onDeleted={onDeleted} onDirtyChange={onDirtyChange} onShare={onShare} onManifestSaved={onManifestSaved} />;
  }

  return (
    <ExpertPageLayout title={title} onBack={pageBack}>
      {view === "files" ? (
        <ExpertFiles page={page} files={files} loading={loadingFiles} failed={filesError} openFile={openFile} onFilesChanged={onFilesChanged} onDirtyChange={onDirtyChange} />
      ) : view === "settings" ? (
        <>
          <p className="text-sm text-bd-text-secondary">What shapes this page.</p>
          <ContentSection title="What this Expert comes with">
            <div className="rounded-lg border border-dashed border-bd-border p-5 text-sm text-bd-text-secondary">
              <p>This page has no Expert yet.</p>
              <div className="mt-3 flex flex-wrap gap-2">
                <button type="button" className={primary} onClick={onCreate}>Create an Expert</button>
                <button type="button" className={button} onClick={onInstall}>Install an Expert</button>
              </div>
            </div>
          </ContentSection>
          <DeletePageSection page={page} onDeleted={onDeleted} />
        </>
      ) : writingDraft ? (
        <ExpertDraftForm pageId={page.id} onSaved={onCreated} onCancel={onCancelDraft} onDirtyChange={onDirtyChange} />
      ) : (
        <>
          <BlankExpertPage pageId={page.id} onInstalled={onInstalled} onCreate={onCreate} onWriteDraft={onWriteDraft} startInstall={startInstall}
            onCancelInstall={onCancelInstall} />
          {setupReply}
        </>
      )}
    </ExpertPageLayout>
  );
}

function ExpertPageLayout({ title, onBack, backLabel = "Back to Your Expert", backDisabled, children }: {
  title: string; onBack?: () => void; backLabel?: string; backDisabled?: boolean; children: ReactNode;
}) {
  return (
    <section aria-label={title} className="flex h-full min-h-0 flex-col bg-bd-bg-chat pb-[var(--mobile-composer-height,0px)] md:pb-0">
      {onBack ? <header className="shrink-0 border-b border-bd-border px-4 py-4 sm:px-8">
        <div className="mx-auto flex max-w-[780px] flex-wrap items-center justify-between gap-2">
          <h1 className="font-heading text-xl text-bd-text-heading">{title}</h1>
          <button type="button" onClick={onBack} disabled={backDisabled}
            className={`flex items-center gap-2 rounded-md p-2 text-sm text-bd-text-secondary hover:bg-bd-bg-hover disabled:opacity-50 ${focus}`}>
            <ArrowLeft size={16} aria-hidden="true" /> {backLabel}
          </button>
        </div>
      </header> : null}
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-6 sm:px-8 sm:py-8">
        <div className="mx-auto max-w-[780px] space-y-7">
          {children}
        </div>
      </div>
    </section>
  );
}

function ContentSection({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return <section aria-label={title}>
    <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
      <h2 className="font-heading text-base text-bd-text-heading">{title}</h2>
      {action}
    </div>
    {children}
  </section>;
}

function DeletePageSection({ page, onDeleted, disabled }: { page: Project; onDeleted: () => void; disabled?: boolean }) {
  const [confirm, setConfirm] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const draft = page.expertInstanceId === null;
  const title = draft ? "Delete draft page" : "Delete page";
  const question = draft ? "Delete this draft page?" : `Delete ${page.name}?`;

  async function confirmDelete() {
    setDeleting(true);
    setError(null);
    try {
      await deleteProject(page.id);
      onDeleted();
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setDeleting(false);
    }
  }

  return <ContentSection title={title}>
    <div className="space-y-3 rounded-lg border border-red-400/40 p-5">
      {confirm ? (
        <div role="alertdialog" aria-label={question} className="space-y-3">
          <p className="font-medium">{question}</p>
          <p className="text-sm text-bd-text-secondary">You’ll return Home. Any files and conversations stay in Your Memory. Page deletion can’t be undone here.</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={button} disabled={disabled || deleting} onClick={() => void confirmDelete()}>Confirm delete page</button>
            <button type="button" className={button} disabled={deleting} onClick={() => {
              setConfirm(false);
              setError(null);
            }}>Keep page</button>
          </div>
        </div>
      ) : (
        <>
          <p className="text-sm leading-relaxed text-bd-text-secondary">
            {draft ? "Remove this draft from the sidebar." : "Remove this page from the sidebar and stop its Expert."}
          </p>
          <button type="button" className={`${button} ${focus} inline-flex items-center gap-2 border-red-400/60 text-red-400`}
            disabled={disabled} onClick={() => setConfirm(true)}>
            <Trash2 size={16} aria-hidden="true" />{title}
          </button>
        </>
      )}
      <ErrorNotice error={error} />
    </div>
  </ContentSection>;
}

type FileRow = {
  path: string;
  label: string;
  description?: string;
  savedAt?: string;
  open: () => void;
};

function FileList({ rows, empty, disabled }: { rows: FileRow[]; empty?: string; disabled?: boolean }) {
  if (rows.length === 0) {
    return empty ? <p className="rounded-lg border border-dashed border-bd-border p-5 text-sm leading-relaxed text-bd-text-secondary">{empty}</p> : null;
  }
  return <ul className="divide-y divide-bd-border rounded-lg border border-bd-border">
    {rows.map((row) => (
      <li key={row.path}>
        <button type="button" onClick={row.open} title={row.path} disabled={disabled}
          aria-label={row.label}
          className={`flex w-full items-center gap-3 rounded-lg px-3 py-4 text-left hover:bg-bd-bg-secondary disabled:opacity-60 ${focus}`}>
          <FileText size={18} className="shrink-0 text-bd-text-secondary" aria-hidden="true" />
          <span className="min-w-0 flex-1">
            <span className="block break-words text-sm text-bd-text-primary">{row.label}</span>
            {row.description ? <span className="mt-1 block break-words text-xs text-bd-text-secondary">{row.description}</span> : null}
            {row.savedAt ? <time dateTime={row.savedAt} className="mt-0.5 block text-xs text-bd-text-secondary">
              Saved {formatFileSavedAt(row.savedAt)}
            </time> : null}
          </span>
          <ArrowUpRight size={16} className="shrink-0 text-bd-text-secondary" aria-hidden="true" />
        </button>
      </li>
    ))}
  </ul>;
}

function ExpertFiles({ page, files, loading, failed, openFile, onFilesChanged, onDirtyChange }: {
  page: Project; files: ProjectFile[]; loading: boolean; failed: boolean; openFile: (file: ProjectFile) => void;
  onFilesChanged: () => Promise<ProjectFile[]>; onDirtyChange: (dirty: boolean) => void;
}) {
  const [addingFile, setAddingFile] = useState(false);
  if (loading) return <p role="status">Loading your files…</p>;
  if (failed) return <p role="alert">Your files couldn’t be loaded. Reopen this page to try again.</p>;

  const goalsConflict = files.some(({ name }) => name === "goals.md") && files.some(({ name }) => name === "spec.md");
  const shortcuts = new Map([
    ["goals.md", "What you want to achieve"],
    ["spec.md", "What you want to achieve"],
    ["plan.md", "Your approach and next steps"],
    ["journal.md", "Notes and progress over time"],
  ]);
  const shortcutFiles = [...shortcuts.keys()].flatMap((name) => files.filter((file) => file.name === name));
  const work = files.filter((file) => !shortcuts.has(file.name) && file.name !== "AGENT.md");
  function fileRow(file: ProjectFile): FileRow {
    const conflictingGoal = goalsConflict && (file.name === "goals.md" || file.name === "spec.md");
    return {
      path: file.path, label: conflictingGoal ? file.name : sidebarFileLabel(file, page.id),
      description: conflictingGoal ? undefined : shortcuts.get(file.name), savedAt: file.last_saved_at,
      open: () => openFile(file),
    };
  }
  return <>
    {shortcutFiles.length ? <section aria-label="Goals, Plan and Journal">
      {goalsConflict ? <p role="alert" className="mb-3 rounded-lg border border-bd-amber/40 p-3 text-sm text-bd-text-primary">
        This page has both goals.md and spec.md. Review both files. BrainDrive will wait to update Your Goals until the duplicate is resolved.
      </p> : null}
      <FileList rows={shortcutFiles.map(fileRow)} />
    </section> : null}
    <ContentSection title="Your work" action={page.expertInstanceId && !addingFile ? (
      <button type="button" onClick={() => setAddingFile(true)} className={`flex items-center gap-2 ${button}`}>
        <FilePlus size={16} aria-hidden="true" />New file
      </button>
    ) : undefined}>
      {addingFile ? <NewWorkFile pageId={page.id} onDirtyChange={onDirtyChange} onClose={() => setAddingFile(false)}
        onSaved={() => { void onFilesChanged().catch(() => {}); }} /> : null}
      <FileList rows={work.map(fileRow)} empty="No outputs saved yet. Briefs, documents, and other work saved for this page will appear here." />
    </ContentSection>
  </>;
}

function NewWorkFile({ pageId, onClose, onSaved, onDirtyChange }: {
  pageId: string; onClose: () => void; onSaved: () => void; onDirtyChange: (dirty: boolean) => void;
}) {
  const [name, setName] = useState("");
  const [text, setText] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function close() {
    onDirtyChange(false);
    onClose();
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const slug = name.normalize("NFKC").trim().toLowerCase().replace(/\.md$/u, "").replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/gu, "");
    if (!slug) {
      setError("Enter a file name that contains a letter or number.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await createExpertWorkFile(pageId, `${slug}.md`, text);
      onSaved();
      close();
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setSaving(false);
    }
  }

  return <form onSubmit={(event) => void save(event)} className="mb-3 space-y-3 rounded-lg border border-bd-border p-4">
    <p className="text-sm text-bd-text-secondary">Text is saved as written. Pasted spreadsheet cells are kept as a table. This file stays in Your Memory when you share the Expert.</p>
    <label className="block text-sm">File name
      <input required maxLength={120} className={field} value={name} onChange={(event) => {
        setName(event.target.value);
        onDirtyChange(Boolean(event.target.value || text));
      }} />
    </label>
    <label className="block text-sm">Paste or type your text
      <textarea required rows={6} maxLength={maxWorkFileLength} value={text} className={field} onChange={(event) => {
        setText(event.target.value);
        onDirtyChange(Boolean(name || event.target.value));
      }} onPaste={(event) => {
        const pasted = event.clipboardData.getData("text/plain");
        if (pasted.length > maxWorkFileLength) return;
        const rows = pasted.replace(/\r\n?/gu, "\n").replace(/\n+$/u, "").split("\n");
        if (rows.length < 2 || !rows.every((row) => row.includes("\t"))) return;
        const cells = rows.map((row) => row.split("\t").map((cell) => cell.trim().replace(/\|/gu, "\\|")));
        const width = cells.reduce((largest, row) => Math.max(largest, row.length), 0);
        if (cells.length * (width * 3 + 4) > maxWorkFileLength) return;
        const table = cells.map((row) => `| ${Array.from({ length: width }, (_, index) => row[index] ?? "").join(" | ")} |`);
        table.splice(1, 0, `|${" --- |".repeat(width)}`);
        const input = event.currentTarget;
        const next = text.slice(0, input.selectionStart) + table.join("\n") + text.slice(input.selectionEnd);
        if (next.length > maxWorkFileLength) return;
        event.preventDefault();
        setText(next);
        onDirtyChange(true);
      }} />
    </label>
    <ErrorNotice error={error} />
    <div className="flex flex-wrap gap-2">
      <button type="submit" className={primary} disabled={saving}>Save file</button>
      <button type="button" className={button} disabled={saving} onClick={close}>Cancel</button>
    </div>
  </form>;
}

function focusDraftHeading(heading: HTMLHeadingElement | null) {
  heading?.focus({ preventScroll: true });
}

// A sidebar install can start without a page. The gateway needs one only at review.
type PageTarget = string | (() => Promise<string>);

export function ExpertDraftForm({ pageId, onSaved, onCancel, onDirtyChange }: {
  pageId: PageTarget;
  onSaved: () => void;
  onCancel: () => void;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const [draft, setDraft] = useState<ExpertDraft>({ name: "", description: "", instructions: "" });
  const [saving, setSaving] = useState(false);
  const [template, setTemplate] = useState<{ name: string; content: string } | null>(null);
  const [reference, setReference] = useState<{ name: string; content: string } | null>(null);
  const [review, setReview] = useState<Awaited<ReturnType<typeof reviewExpertCreation>> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const dirty = Boolean(draft.name || draft.description || draft.instructions || draft.opening_question || template?.name || template?.content || reference?.name || reference?.content);
  const complete = Boolean(draft.name.trim() && draft.description.trim() && draft.instructions.trim());
  const draftField = `${field} max-sm:text-base`;

  const request = {
    ...draft, ...(template ? { templates: [template] } : {}), ...(reference ? { references: [reference] } : {}),
  };
  const blocked = review?.findings.some((finding) => finding.severity === "block");

  function updateDraft(key: "name" | "description" | "instructions" | "opening_question", value: string) {
    const next = { ...draft, [key]: value };
    setDraft(next);
    onDirtyChange(Boolean(next.name || next.description || next.instructions || next.opening_question || template?.content || template?.name || reference?.content || reference?.name));
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!complete || saving) return;
    setSaving(true);
    setError(null);
    try {
      const id = typeof pageId === "string" ? pageId : await pageId();
      if (!review) {
        setReview(await reviewExpertCreation(id, request));
        return;
      }
      if (blocked) return;
      await createExpert(id, request, review.review_token);
      onDirtyChange(false);
      onSaved();
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setSaving(false);
    }
  }

  return (
    <section aria-label="Enter an Expert draft" className="space-y-5 rounded-2xl border border-bd-border bg-bd-bg-secondary p-5 sm:space-y-6 sm:p-8">
      <div className="space-y-2">
        <h1 tabIndex={-1} ref={focusDraftHeading}
          className="font-heading text-2xl font-semibold text-bd-text-heading sm:text-3xl">Enter an Expert draft</h1>
        <p className="text-sm leading-relaxed text-bd-text-secondary">Describe the job, what you’ll give the Expert, and what its reply should include.</p>
      </div>
      <form onSubmit={(event) => void save(event)} className="space-y-5">
        {review ? <ExpertDraftReviewContent review={{ ...review, name: draft.name }} /> : <fieldset disabled={saving} className="min-w-0 space-y-4">
          <label className="block text-sm font-medium text-bd-text-heading">
            Expert name
            <input required maxLength={120} className={draftField} value={draft.name}
              placeholder="Workshop Planner" onChange={(event) => updateDraft("name", event.target.value)} />
          </label>
          <label className="block text-sm font-medium text-bd-text-heading">
            What it helps with
            <input required maxLength={1024} className={draftField} value={draft.description}
              placeholder="Turn workshop notes into a plan." onChange={(event) => updateDraft("description", event.target.value)} />
          </label>
          <label className="block text-sm font-medium text-bd-text-heading">
            Instructions
            <textarea required rows={6} maxLength={240_000} className={`${draftField} resize-y`} value={draft.instructions}
              placeholder="Summarize the decisions, name who owns each action, and flag missing details."
              onChange={(event) => updateDraft("instructions", event.target.value)} />
          </label>
          <label className="block text-sm font-medium text-bd-text-heading">
            First question
            <input maxLength={240} className={draftField} value={draft.opening_question ?? ""}
              placeholder="What would you like help with first?"
              onChange={(event) => updateDraft("opening_question", event.target.value)} />
          </label>
          {template ? <div className="space-y-3 rounded-lg border border-bd-border p-3">
            <label className="block text-sm">Template filename
              <input required maxLength={120} pattern="[a-zA-Z0-9][a-zA-Z0-9._\-]*\.md" className={draftField}
                value={template.name} placeholder="recap.md" onChange={(event) => {
                  setTemplate({ ...template, name: event.target.value }); onDirtyChange(true);
                }} />
            </label>
            <label className="block text-sm">Blank template
              <textarea required rows={5} maxLength={24000} className={draftField}
                value={template.content} placeholder={"# Recap\n\n## Decisions\n\n## Next steps"} onChange={(event) => {
                  setTemplate({ ...template, content: event.target.value }); onDirtyChange(true);
                }} />
            </label>
            <button type="button" className={button} onClick={() => {
              setTemplate(null); onDirtyChange(Boolean(draft.name || draft.description || draft.instructions || draft.opening_question || reference?.content || reference?.name));
            }}>Remove template</button>
          </div> : <button type="button" className={button} onClick={() => setTemplate({ name: "", content: "" })}>Add a blank template</button>}
          {reference ? <div className="space-y-3 rounded-lg border border-bd-border p-3">
            <label className="block text-sm">Reference filename
              <input required maxLength={120} pattern="[a-zA-Z0-9][a-zA-Z0-9._\-]*\.md" className={draftField}
                value={reference.name} placeholder="review-checklist.md" onChange={(event) => {
                  setReference({ ...reference, name: event.target.value }); onDirtyChange(true);
                }} />
            </label>
            <label className="block text-sm">Shareable reference
              <textarea required rows={5} maxLength={24000} className={draftField} value={reference.content}
                placeholder="A rubric, checklist, or other guidance that applies to anyone who uses this Expert."
                onChange={(event) => { setReference({ ...reference, content: event.target.value }); onDirtyChange(true); }} />
            </label>
            <button type="button" className={button} onClick={() => {
              setReference(null); onDirtyChange(Boolean(draft.name || draft.description || draft.instructions || draft.opening_question || template?.content || template?.name));
            }}>Remove reference</button>
          </div> : <button type="button" className={button} onClick={() => setReference({ name: "", content: "" })}>Add a reference</button>}
        </fieldset>}
        <ErrorNotice error={error} />
        <div className="flex flex-wrap gap-2 border-t border-bd-border pt-4">
          <button type="submit" disabled={!complete || saving || blocked} className={primary}>
            {saving ? (review ? "Saving…" : "Checking…") : review ? "Save Expert" : "Review draft"}
          </button>
          {review ? <button type="button" disabled={saving} className={button} onClick={() => {
            setReview(null); setError(null);
          }}>Keep editing</button> : <button type="button" disabled={saving} className={button} onClick={onCancel}>{dirty ? "Discard draft" : "Back to setup"}</button>}
        </div>
      </form>
    </section>
  );
}

function BlankExpertPage({
  pageId, onInstalled, onCreate, onWriteDraft, startInstall, onCancelInstall,
}: {
  pageId: string; onInstalled: () => void; onCreate: () => void; onWriteDraft: () => void; startInstall: boolean; onCancelInstall: () => void;
}) {
  const [mode, setMode] = useState<"choose" | "install">(startInstall ? "install" : "choose");
  if (mode === "choose") {
    return (
      <div className="space-y-5 sm:space-y-6">
        <h1 className="font-heading text-2xl font-semibold text-bd-text-heading sm:text-3xl">Set up your Expert</h1>
        <div className="grid gap-3 sm:gap-4 lg:grid-cols-2">
          <div className="flex flex-col items-start gap-4 rounded-xl border border-bd-border bg-bd-bg-secondary p-4 sm:p-5">
            <div className="flex items-start gap-3">
              <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-bd-bg-tertiary text-bd-amber">
                <Sparkles size={19} strokeWidth={1.5} aria-hidden="true" />
              </span>
              <div className="space-y-1">
                <h2 className="font-heading text-base font-semibold text-bd-text-heading">Start from an idea</h2>
                <p className="text-sm leading-relaxed text-bd-text-primary">Describe a task and build an Expert with BrainDrive’s help.</p>
              </div>
            </div>
            <button type="button" className={`${primary} mt-auto`} onClick={onCreate}>Create an Expert</button>
          </div>
          <div className="flex flex-col items-start gap-4 rounded-xl border border-bd-border bg-bd-bg-secondary p-4 sm:p-5">
            <div className="flex items-start gap-3">
              <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-bd-bg-tertiary text-bd-text-secondary">
                <PackageOpen size={19} strokeWidth={1.5} aria-hidden="true" />
              </span>
              <div className="space-y-1">
                <h2 className="font-heading text-base font-semibold text-bd-text-heading">Use an existing Expert</h2>
                <p className="text-sm leading-relaxed text-bd-text-primary">Upload an Expert ZIP and review what’s inside before you install it.</p>
              </div>
            </div>
            <button type="button" className={`${button} mt-auto`} onClick={() => setMode("install")}>Install an Expert</button>
          </div>
        </div>
        <EnterDraftLink onWriteDraft={onWriteDraft} />
      </div>
    );
  }
  return <ExpertInstaller pageId={pageId} onInstalled={onInstalled}
    onCancelInstall={() => { setMode("choose"); onCancelInstall(); }} />;
}

function EnterDraftLink({ onWriteDraft }: { onWriteDraft: () => void }) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 border-t border-bd-border pt-2 text-sm text-bd-text-secondary">
      <span>Already have instructions?</span>
      <button type="button" onClick={onWriteDraft}
        className={`min-h-11 rounded-md font-medium text-bd-amber underline underline-offset-4 hover:text-bd-amber-hover ${focus}`}>
        Enter a draft
      </button>
    </div>
  );
}

export function ExpertInstaller({ pageId, onInstalled, onCancelInstall, onBusyChange, onWriteDraft }: {
  pageId: PageTarget;
  onInstalled: () => void;
  onCancelInstall: () => void;
  onBusyChange?: (busy: boolean) => void;
  onWriteDraft?: () => void;
}) {
  const fileInput = useRef<HTMLInputElement>(null);
  const elsewherePanelId = useId();
  const source = useRef<InstallSource>("forum");
  const [elsewhere, setElsewhere] = useState(false);
  const [understood, setUnderstood] = useState(false);
  const [review, setReview] = useState<{ id: string; archive: string; result: ExpertInstallReview } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fingerprintCopied, setFingerprintCopied] = useState(false);

  async function perform(action: () => Promise<void>) {
    setError(null);
    setBusy(true);
    onBusyChange?.(true);
    try {
      await action();
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
      onBusyChange?.(false);
    }
  }

  function choosePackage(selectedSource: InstallSource) {
    source.current = selectedSource;
    fileInput.current?.click();
  }

  function selectElsewhere(selected: boolean) {
    setElsewhere(selected);
    setUnderstood(false);
    setError(null);
  }

  async function copyFingerprint(fingerprint: string) {
    try {
      await navigator.clipboard.writeText(fingerprint);
      setFingerprintCopied(true);
    } catch {
      setError("BrainDrive couldn’t copy the fingerprint. Select it and copy it manually.");
    }
  }

  if (!review) {
    return (
      <div className="space-y-5 sm:space-y-6">
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h1 className="font-heading text-2xl font-semibold text-bd-text-heading sm:text-3xl">Install an Expert</h1>
            <button type="button" disabled={busy} onClick={elsewhere ? () => selectElsewhere(false) : onCancelInstall}
              className={`${button} inline-flex shrink-0 items-center gap-2 text-bd-text-secondary`}>
              <ArrowLeft size={16} aria-hidden="true" /> {elsewhere ? "Back to sources" : onWriteDraft ? "Cancel" : "Back to setup"}
            </button>
          </div>
          <p className="text-sm leading-relaxed text-bd-text-primary">
            {elsewhere ? "You’ll review the file before installing it." : "Choose where you got the Expert ZIP. You’ll review the file before installing it."}
          </p>
        </div>

        <div className="space-y-3 sm:space-y-4">
          {!elsewhere ? (
            <div className="flex flex-col items-start gap-4 rounded-xl border border-bd-border bg-bd-bg-secondary p-4 sm:p-5 lg:flex-row lg:items-center lg:justify-between">
              <div className="flex items-start gap-3">
                <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-bd-bg-tertiary text-bd-amber">
                  <MessagesSquare size={19} strokeWidth={1.5} aria-hidden="true" />
                </span>
                <div className="space-y-1">
                  <h2 className="font-heading text-base font-semibold text-bd-text-heading">BrainDrive community forum</h2>
                  <p className="text-sm leading-relaxed text-bd-text-primary">Browse Experts and shared instructions on the BrainDrive forum. Only install plugin files from a source you trust. BrainDrive can’t verify where a file came from.</p>
                  <ExpertsForumLink />
                </div>
              </div>
              <button type="button" className={`${primary} shrink-0`} disabled={busy} onClick={() => choosePackage("forum")}>
                Choose a plugin file
              </button>
            </div>
          ) : null}

          <div className="rounded-xl border border-bd-border bg-bd-bg-secondary">
            <button type="button" aria-expanded={elsewhere} aria-controls={elsewherePanelId}
              aria-labelledby={`${elsewherePanelId}-title`} aria-describedby={`${elsewherePanelId}-description`} disabled={busy}
              className={`flex w-full items-start gap-3 rounded-xl p-4 text-left hover:bg-bd-bg-hover sm:p-5 ${focus}`}
              onClick={() => selectElsewhere(!elsewhere)}>
              <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-bd-bg-tertiary text-bd-text-secondary">
                <PackageOpen size={19} strokeWidth={1.5} aria-hidden="true" />
              </span>
              <span className="flex-1 space-y-1">
                <span id={`${elsewherePanelId}-title`} className="block font-heading text-base font-semibold text-bd-text-heading">Install from somewhere else</span>
                <span id={`${elsewherePanelId}-description`} className="block text-sm leading-relaxed text-bd-text-primary">Upload a ZIP from GitHub, a colleague, or another source.</span>
              </span>
              <ChevronDown size={18} aria-hidden="true" className={`mt-1 shrink-0 text-bd-text-secondary ${elsewhere ? "rotate-180" : ""}`} />
            </button>
            <div id={elsewherePanelId} hidden={!elsewhere} className="space-y-4 border-t border-bd-border p-4 sm:p-5">
              <div className="flex items-start gap-3 rounded-lg border border-bd-amber/40 bg-bd-bg-primary p-3 text-sm leading-relaxed text-bd-text-primary sm:p-4">
                <TriangleAlert size={18} aria-hidden="true" className="mt-0.5 shrink-0 text-bd-amber" />
                <div className="space-y-2">
                  <h2 className="font-heading font-semibold text-bd-amber">Only install files from creators you trust</h2>
                  <p>BrainDrive can’t verify the source of this file or whether it was reviewed.</p>
                  <ul className="list-disc space-y-1 pl-5">
                    <li>An Expert can read all of Your Memory.</li>
                    <li>It can shape what the AI tells you and may try to get you to open a link or share a file.</li>
                  </ul>
                </div>
              </div>
              <label className="flex min-h-11 cursor-pointer items-center gap-3 rounded-lg border border-bd-border px-3 py-2 text-sm text-bd-text-primary">
                <input type="checkbox" className={`size-4 shrink-0 accent-bd-amber ${focus}`} checked={understood}
                  onChange={(event) => setUnderstood(event.target.checked)} />
                <span>I understand. Install at my own risk.</span>
              </label>
              <button type="button" className={primary} disabled={busy || !understood} onClick={() => choosePackage("elsewhere")}>
                Choose a plugin file
              </button>
            </div>
          </div>
        </div>

        {!elsewhere && onWriteDraft && <EnterDraftLink onWriteDraft={onWriteDraft} />}
        <input ref={fileInput} type="file" accept=".zip,application/zip" hidden
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            const selectedSource = source.current;
            if (file && (selectedSource === "forum" || understood)) {
              void perform(async () => {
                const archive = await readExpertFile(file);
                const id = typeof pageId === "string" ? pageId : await pageId();
                setReview({ id, archive, result: await reviewExpertInstall(id, archive, selectedSource) });
              });
            }
          }} />
        <ErrorNotice error={error} />
      </div>
    );
  }

  const result = review?.result;
  return (
    <ExpertReviewCard label={result ? "From BrainDrive: review before installing" : "From BrainDrive"} tone={result ? "review" : "plain"}>
      {result && review ? (
        <>
          <h2 className="font-heading text-lg text-bd-text-heading">Review {result.page_name}</h2>
          <p className="whitespace-pre-wrap break-words">{result.manifest.description?.trim() || "This Expert has no description. Read its instructions below."}</p>
          {result.starting_files?.length ? <p className="text-sm text-bd-text-secondary">
            These templates will start your working files under Your Files. {result.starting_files.map(packageFileLabel).join(", ")}.
          </p> : null}
          <p className="font-semibold text-bd-text-heading">These instructions will guide this page’s Expert.</p>
          <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-md bg-bd-bg-primary p-3 text-xs leading-relaxed">
            {result.files.find((file) => file.path === result.instructions_path)?.content}
          </pre>
          <FactList rows={[
            ["Creator", result.manifest.author?.name ? `The file says it’s by ${result.manifest.author.name}. BrainDrive can’t check this.` : "The file doesn't say who made it."],
            ["License", result.manifest.license ?? "None supplied"],
            ["Skills", result.skills.map((skill) => humanize(skill.name)).join(", ")],
            ["Source", result.source === "forum" ? "You said you got this from the BrainDrive forum. BrainDrive can’t check that." : "Somewhere else. Not reviewed by BrainDrive."],
          ]} />
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span>Fingerprint</span>
            <code className="min-w-0 break-all">{result.sha256}</code>
            <button type="button" className={button} aria-label="Copy fingerprint"
              onClick={() => void copyFingerprint(result.sha256)}>{fingerprintCopied ? "Copied" : "Copy"}</button>
          </div>
          <p>{memoryNotice}</p>
          {result.install_blocked ? (
            <ErrorNotice error="Warning: this file says it’s by BrainDrive, but it isn’t one of the Experts BrainDrive made. Someone may be using BrainDrive’s name. Don’t install it." />
          ) : (
            <p>Installing sets up this page as {result.page_name}. Review the package before continuing.</p>
          )}
          <details className="space-y-2">
            <summary className="cursor-pointer">See every file</summary>
            <ReviewFiles files={result.files} />
          </details>
          <button className={primary} disabled={busy || result.install_blocked} onClick={() => {
            if (result.install_blocked) return;
            void perform(async () => {
              await installExpert(review.id, review.archive, result.source, result.review_token);
              onInstalled();
            });
          }}>Install</button>
        </>
      ) : null}
      <button type="button" className={button} disabled={busy} onClick={onCancelInstall}>Cancel</button>
      <ErrorNotice error={error} />
    </ExpertReviewCard>
  );
}

function ReviewFiles({ files, findings = [] }: { files: ExpertFile[]; findings?: ExpertFinding[] }) {
  return (
    <div className="space-y-1">
      {files.map((file) => <div key={file.path} className="space-y-1">
        <details className="rounded-md border border-bd-border p-2 text-sm">
          <summary className="cursor-pointer break-words">{file.path}</summary>
          <pre className="mt-2 whitespace-pre-wrap break-words">{file.content}</pre>
        </details>
        <ExpertFindings findings={findings.filter((finding) => finding.path === file.path)} showPath />
      </div>)}
    </div>
  );
}

const sourceLabels = {
  included: "Included with BrainDrive",
  owner_created: "Made by you",
  installed: "Installed from a plugin file",
};

function humanize(name: string): string {
  return name.replace(/[-_]+/gu, " ").replace(/^./u, (first) => first.toUpperCase());
}

function packageFileLabel(path: string): string {
  const fileName = path.split("/").at(-1) ?? path;
  if (fileName === "goals.md" || fileName === "spec.md") return "Goals template";
  if (fileName === "plan.md") return "Plan template";
  if (fileName === "journal.md") return "Journal template";
  return humanize(fileName.replace(/\.md$/iu, ""));
}

function FactList({ rows, label }: { rows: [string, string][]; label?: string }) {
  return <dl aria-label={label} className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm">
    {rows.map(([key, value]) => (
      <div key={key} className="contents">
        <dt className="text-bd-text-secondary">{key}</dt>
        <dd className="break-words text-bd-text-primary">{value}</dd>
      </div>
    ))}
  </dl>;
}

export function ExpertReviewCard({ label, children, tone = "review", ref }: {
  label: string; children: ReactNode; tone?: "plain" | "review"; ref?: Ref<HTMLElement>;
}) {
  return <section ref={ref} aria-label={label} className={`space-y-3 rounded-xl border bg-bd-bg-secondary p-4 text-sm leading-relaxed ${tone === "review" ? "border-bd-amber/60" : "border-bd-border"}`}>
    <p className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-bd-amber">
      <ShieldCheck size={14} aria-hidden="true" />{label}
    </p>
    {children}
  </section>;
}

export function ExpertSavedNotice({ onOpenSettings, showReplyHint, ref }: {
  onOpenSettings: () => void; showReplyHint: boolean; ref?: Ref<HTMLElement>;
}) {
  return <ExpertReviewCard label="From BrainDrive" tone="plain" ref={ref}>
    <h2 className="font-heading text-base text-bd-text-heading">Your Expert is saved.</h2>
    {showReplyHint && <p>Send a message to try it out, or open Expert Settings to make changes.</p>}
    <button type="button" className={button} onClick={onOpenSettings}>Open Expert Settings</button>
  </ExpertReviewCard>;
}

function ExpertPageSettings({ page, title, onBack, onCloseSettingsFile, onDeleted, onDirtyChange, onShare, onManifestSaved }: {
  title: string; onBack?: () => void; onCloseSettingsFile: (close: () => void) => void;
  page: Project; onDeleted: () => void; onDirtyChange: (dirty: boolean) => void; onShare: (review: ExpertExportReview) => void;
  onManifestSaved: () => void;
}) {
  const [expert, setExpert] = useState<ExpertSettings | null>(null);
  const [activeFile, setActiveFile] = useState<ExpertFile | null>(null);
  const [draftContent, setDraftContent] = useState("");
  const [newSkill, setNewSkill] = useState<ExpertDraft | null>(null);
  const [removeSkillConfirm, setRemoveSkillConfirm] = useState(false);
  const [instructionReview, setInstructionReview] = useState<{ file: ExpertFile; token: string; findings?: ExpertFinding[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [findings, setFindings] = useState<ExpertFinding[]>([]);
  const canConfirmPersonal = findings.length > 0 && findings.every((finding) => finding.severity === "review");
  const displayedPage = useRef<string | null>(null);

  useEffect(() => {
    displayedPage.current = page.id;
    let current = true;
    void getExpertSettings(page.id).then((result) => {
      if (current) {
        setExpert(result);
      }
    }).catch((failure) => {
      if (current) {
        setError(errorText(failure));
      }
    });
    return () => {
      current = false;
      displayedPage.current = null;
    };
  }, [page.id]);

  async function perform(action: () => Promise<void>) {
    setError(null);
    setFindings([]);
    setBusy(true);
    try {
      await action();
    } catch (failure) {
      if (failure instanceof ExpertReviewError) setFindings(failure.findings);
      else setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }

  function renderSettings(content: ReactNode) {
    const back = activeFile && onBack ? () => onCloseSettingsFile(closeEditor) : onBack;
    return <ExpertPageLayout title={title} onBack={back}
      backLabel={activeFile ? "Back to Page Settings" : undefined} backDisabled={Boolean(activeFile && busy)}>
      {content}
    </ExpertPageLayout>;
  }

  if (!expert) {
    return renderSettings(error ? <ErrorNotice error={error} /> : <p role="status">Loading the Expert…</p>);
  }
  const creator = expert.record.acquisition_source === "owner_created" ? "made by you" :
    `by ${expert.manifest.author?.name ?? "unknown"}`;
  function describeFile(file: ExpertFile, label = packageFileLabel(file.path), description?: string): FileRow {
    return {
      path: file.path, label, description,
      open: () => {
        setError(null);
        setActiveFile(file);
        setDraftContent(file.content);
      },
    };
  }

  function closeEditor() {
    setFindings([]);
    onDirtyChange(false);
    setActiveFile(null);
    setNewSkill(null);
    setRemoveSkillConfirm(false);
    setError(null);
    setInstructionReview(null);
  }

  if (newSkill) {
    function changeDraft(next: ExpertDraft) {
      setFindings([]);
      setNewSkill(next);
      onDirtyChange(Boolean(next.name || next.description || next.instructions));
    }

    return renderSettings(<form className="space-y-4" onSubmit={(event) => {
      event.preventDefault();
      void perform(async () => {
        const file = await addExpertSkill(page.id, newSkill, expert.package_revision, canConfirmPersonal);
        setExpert(await getExpertSettings(page.id));
        setNewSkill(null);
        setActiveFile(file);
        setDraftContent(file.content);
        onDirtyChange(false);
      });
    }}>
      <h2 className="font-heading text-lg text-bd-text-heading">Add skill</h2>
      <label className="block text-sm">Skill name
        <input required maxLength={120} className={field} value={newSkill.name} disabled={busy}
          onChange={(event) => changeDraft({ ...newSkill, name: event.target.value })} />
      </label>
      <label className="block text-sm">Description
        <input required maxLength={1024} className={field} value={newSkill.description} disabled={busy}
          onChange={(event) => changeDraft({ ...newSkill, description: event.target.value })} />
      </label>
      <label className="block text-sm">Skill instructions
        <textarea required maxLength={240_000} rows={12} className={`${field} font-mono`} value={newSkill.instructions} disabled={busy}
          onChange={(event) => changeDraft({ ...newSkill, instructions: event.target.value })} />
      </label>
      <div className="flex flex-wrap gap-2">
        <button type="submit" className={primary} disabled={busy}>{canConfirmPersonal ? "Keep details and save skill" : "Save skill"}</button>
        <button type="button" className={button} disabled={busy} onClick={closeEditor}>Cancel edit</button>
      </div>
      <ExpertFindings findings={findings} showPath />
      <ErrorNotice error={error} />
    </form>);
  }

  if (activeFile) {
    const isInstructions = activeFile.path === expert.instructions_path;
    const skill = expert.skills.find((entry) => entry.path === activeFile.path);
    const label = isInstructions ? "Instructions" : skill ? humanize(skill.name) : packageFileLabel(activeFile.path);
    const draft = { path: activeFile.path, content: draftContent };
    const beginInstructionReview = () => void perform(async () => {
      const review = await reviewExpertInstructionEdit(page.id, draft, expert.instructions_revision);
      setInstructionReview({ file: draft, token: review.review_token, findings: review.findings });
    });
    const save = () => void perform(async () => {
      await saveExpertFile(page.id, instructionReview?.file ?? draft, instructionReview?.token, canConfirmPersonal);
      if (draft.path === "plugin.json") onManifestSaved();
      closeEditor();
      setExpert(await getExpertSettings(page.id));
    });
    return renderSettings(<div className="space-y-4">
      <h2 className="font-heading text-lg text-bd-text-heading">{label}</h2>
      <label className="block text-sm">
        <span className="sr-only">Edit {label}</span>
        <textarea rows={12} className={`${field} font-mono`} value={draftContent} disabled={busy || instructionReview !== null || removeSkillConfirm}
          onChange={(event) => {
            setFindings([]);
            setDraftContent(event.target.value);
            onDirtyChange(activeFile.content !== event.target.value);
          }} />
      </label>
      {removeSkillConfirm && skill ? <section role="alertdialog" aria-label="Remove this skill?" className="space-y-3 rounded-lg border border-bd-border p-4">
        <h3 className="font-heading text-base text-bd-text-heading">Remove {label}?</h3>
        <p>These files will be removed from the Expert. Earlier versions remain in Memory history.</p>
        <ul className="list-disc space-y-1 pl-5 text-sm">
          {expert.files.filter((file) => file.path.startsWith(`skills/${skill.name}/`)).map((file) => <li key={file.path}>{file.path}</li>)}
        </ul>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={primary} disabled={busy} onClick={() => void perform(async () => {
            await removeExpertSkill(page.id, skill.name, expert.package_revision);
            closeEditor();
            setExpert(await getExpertSettings(page.id));
          })}>Confirm removal</button>
          <button type="button" className={button} disabled={busy} onClick={() => setRemoveSkillConfirm(false)}>Keep skill</button>
        </div>
      </section> : instructionReview ? <ExpertReviewCard label="From BrainDrive: change this Expert’s instructions">
        <h3 className="font-heading text-base text-bd-text-heading">Change this Expert’s instructions?</h3>
        <p className="break-all text-bd-text-secondary">{activeFile.path}</p>
        <details>
          <summary className="cursor-pointer">Current instructions</summary>
          <pre className="mt-2 whitespace-pre-wrap break-words rounded-md bg-bd-bg-primary p-3 text-xs">{activeFile.content}</pre>
        </details>
        <p className="font-semibold">Proposed instructions</p>
        <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-md bg-bd-bg-primary p-3 text-xs">{instructionReview.file.content}</pre>
        <ExpertFindings findings={instructionReview.findings ?? []} showPath />
        <div className="flex flex-wrap gap-2">
          <button type="button" className={primary} disabled={busy} onClick={save}>Change it</button>
          <button type="button" className={button} disabled={busy} onClick={() => { setInstructionReview(null); setError(null); }}>Keep editing</button>
        </div>
      </ExpertReviewCard> : <div className="flex flex-wrap gap-2">
        <button type="button" className={primary} disabled={busy || activeFile.content === draftContent}
          onClick={isInstructions ? beginInstructionReview : save}>{canConfirmPersonal ? "Keep details and save changes" : "Save changes"}</button>
        <button type="button" className={button} disabled={busy} onClick={closeEditor}>Cancel edit</button>
        {!isInstructions && skill ? <button type="button" className={button} disabled={busy || activeFile.content !== draftContent}
          onClick={() => setRemoveSkillConfirm(true)}>Remove skill</button> : null}
      </div>}
      <ExpertFindings findings={findings} showPath />
      <ErrorNotice error={error} />
      {error && isInstructions ? <button type="button" className={button} disabled={busy}
        onClick={() => void perform(async () => {
          const current = await getExpertSettings(page.id);
          const instructions = current.files.find((file) => file.path === current.instructions_path);
          if (!instructions) throw new Error("Instructions are unavailable.");
          setExpert(current);
          setActiveFile(instructions);
          setDraftContent(instructions.content);
          setInstructionReview(null);
          onDirtyChange(false);
        })}>Discard draft and reload instructions</button> : null}
    </div>);
  }

  const instruction = expert.files.find((file) => file.path === expert.instructions_path);
  const skillFiles = new Map(expert.skills.map((skill) => [skill.path, skill]));
  const skills = expert.files.filter((file) => file.path !== expert.instructions_path && skillFiles.has(file.path));
  const templates = expert.files.filter((file) => file.path.split("/")[2] === "assets");
  const references = expert.files.filter((file) => file.path.startsWith("references/") || file.path.split("/")[2] === "references");
  const visiblePaths = new Set([expert.instructions_path, ...[...skills, ...templates, ...references].map((file) => file.path)]);
  const supporting = expert.files.filter((file) => !visiblePaths.has(file.path));
  const origin = sourceLabels[expert.record.acquisition_source];
  const about: [string, string][] = [["Origin", origin], ["Creator", creator]];
  if (expert.manifest.license) about.push(["License", expert.manifest.license]);
  if (expert.record.acquisition_source === "installed") {
    about.push(["Version", expert.record.installed_version_label], ["Installed", new Date(expert.record.installed_at).toLocaleDateString()]);
  }
  about.push(["Skills", skills.length ? skills.map((file) => humanize(skillFiles.get(file.path)!.name)).join(", ") : "None. It works from its instructions."]);
  return renderSettings(
    <div className="space-y-7">
      <p className="text-sm text-bd-text-secondary">What shapes this page.</p>
      {expert.journal_status && expert.journal_status !== "ok" && (
        <div role="status" className="rounded-lg border border-bd-amber/40 p-4 text-sm">
          <p className="font-heading">Your Journal needs attention</p>
          <p>Your Agent skips this page when summarizing until the journal is repaired. Ask Your Expert to check the journal.</p>
        </div>
      )}
      <section aria-label="About this Expert" className="rounded-lg border border-bd-border p-4">
        <FactList rows={about} />
      </section>
      <ContentSection title={`What ${page.name} comes with`} action={<button type="button" className={button} disabled={busy} onClick={() => {
        setError(null);
        setNewSkill({ name: "", description: "", instructions: "" });
      }}>Add skill</button>}>
        <div className="space-y-3">
          <FileList rows={instruction ? [describeFile(instruction, "Instructions", "How this Expert works with you")] : []}
            empty="Instructions are unavailable." disabled={busy} />
          <FileList rows={[
            ...skills.map((file) => {
              const skill = skillFiles.get(file.path)!;
              return describeFile(file, humanize(skill.name), skill.description);
            }),
            ...references.map((file) => describeFile(file, undefined, "Reference file")),
          ]} disabled={busy} />
          <FileList rows={templates.map((file) => describeFile(file, undefined, "Template"))} disabled={busy} empty="No templates saved yet." />
          <p className="text-xs text-bd-text-secondary">Templates stay separate from the work in Your Files.</p>
        </div>
      </ContentSection>
      <details className="rounded-lg border border-bd-border p-4 text-sm">
        <summary className={`cursor-pointer rounded text-bd-text-secondary ${focus}`}>Advanced</summary>
        <div className="mt-4 space-y-3">
          <p className="font-heading text-bd-text-heading">Install record</p>
          <FactList rows={[
            ["Expert ID", expert.record.instance_id],
            ["Type", "Expert"],
            ["Package", expert.record.package_name],
            ["Source", origin],
            ["Version", expert.record.installed_version_label],
            ["Installed", new Date(expert.record.installed_at).toLocaleDateString()],
          ]} />
          <p className="text-xs text-bd-text-secondary">The install record stays with your BrainDrive when you share this Expert.</p>
          <FileList rows={supporting.map((file) => describeFile(file, file.path))} disabled={busy} />
        </div>
      </details>
      <ContentSection title="Share this Expert">
          <div className="rounded-lg border border-bd-border p-5">
            <p className="text-sm leading-relaxed text-bd-text-secondary">Save this Expert as a plugin file on your computer. You can review every file before saving. In chat, type “share this Expert” to open the same review.</p>
            <button className={`${button} mt-3`} disabled={busy} onClick={() => void perform(async () => {
              const review = await reviewExpertExport(page.id);
              if (displayedPage.current === page.id) onShare(review);
            })}>Share this Expert</button>
          </div>
      </ContentSection>
      <DeletePageSection page={page} onDeleted={onDeleted} disabled={busy} />
      <ErrorNotice error={error} />
    </div>
  );
}

function licenseChoice(license: string | null) {
  if (license === null) return "none";
  return license === "MIT" ? "MIT" : "other";
}

export function ShareExpertCard({ page, review: initialReview, onCancel }: { page: Project; review: ExpertExportReview; onCancel: () => void }) {
  const [review, setReview] = useState(initialReview);
  const [creator, setCreator] = useState(initialReview.attribution.creator ?? "");
  const [choice, setChoice] = useState(licenseChoice(initialReview.attribution.license));
  const [other, setOther] = useState("");
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const licenseInput = useId();
  const { attribution } = review;
  const options: ExpertExportOptions = {};
  if (attribution.can_edit_creator) options.creator = creator.trim();
  if (attribution.can_edit_license) {
    options.license = choice === "none" ? null : choice === "other" ? other.trim() : "MIT";
  }
  const exportBlocked = review.findings?.some((finding) => finding.severity === "block");
  const hasChanges = (options.creator !== undefined && (options.creator || null) !== attribution.creator)
    || (options.license !== undefined && options.license !== attribution.license);

  async function perform(action: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }
  return <ExpertReviewCard label="From BrainDrive: share this Expert">
    <h2 className="font-heading text-lg text-bd-text-heading">{page.name}</h2>
    <p className="text-bd-amber">Everything inside this Expert goes with it. If you're not sure what it's sharing, don't share it.</p>
    <p className="text-bd-text-secondary">Every listed file is readable by anyone who installs it. Review the text for private details before you share.</p>
    <p className="text-bd-text-secondary">BrainDrive pages, Your Memory and BrainDrive's tools don't travel with this Expert.</p>
    <p className="text-bd-text-secondary">The forum’s Expert submission pilot requires an MIT license.</p>
    {review.notice ? <p role="status" className="text-bd-amber">{review.notice}</p> : null}
    {saved ? <>
      <p role="status">Your plugin is saved on your computer. Share what it does in <a
        href={expertRequestsUrl} target="_blank" rel="noreferrer" className={`text-bd-amber underline underline-offset-4 ${focus}`}
      >Expert Requests</a> and keep the file local for now.</p>
      <ExpertsForumLink share />
      <p className="text-sm text-bd-text-secondary">Expert Requests address <span className="block select-all break-all">{expertRequestsUrl}</span></p>
    </> : <>
      <div className="space-y-2">
        {attribution.can_edit_creator ? (
          <label className="block">Creator name
            <input className={field} maxLength={120} disabled={busy} value={creator} onChange={(event) => setCreator(event.target.value)} />
          </label>
        ) : <p>Creator {attribution.creator ?? "not stated"}</p>}
        {attribution.can_edit_license ? (
          <>
            <label htmlFor={licenseInput} className="block">License</label>
            <select id={licenseInput} className={field} value={choice} disabled={busy} onChange={(event) => setChoice(event.target.value)}>
              <option value="MIT">MIT</option>
              <option value="none">None</option>
              <option value="other">Other</option>
            </select>
            {choice === "other" ? <label className="block">Other license
              <input className={field} maxLength={120} disabled={busy} value={other} onChange={(event) => setOther(event.target.value)} />
            </label> : null}
          </>
        ) : <p>License {attribution.license ?? "not stated"}</p>}
        {hasChanges ? <button type="button" className={button} disabled={busy || options.license === ""} onClick={() => void perform(async () => {
          const updated = await reviewExpertExport(page.id, options);
          setReview(updated);
          setCreator(updated.attribution.creator ?? "");
          const nextChoice = licenseChoice(updated.attribution.license);
          setChoice(nextChoice);
          setOther(nextChoice === "other" ? updated.attribution.license ?? "" : "");
        })}>Review changes</button> : null}
      </div>
      {exportBlocked ? <p role="status" className="text-bd-amber">Open the flagged files in Expert Settings and change the lines marked below before saving a plugin.</p> : null}
      <ReviewFiles files={review.files} findings={review.findings} />
      <div className="flex flex-wrap gap-2">
        <button className={primary} disabled={busy || hasChanges || exportBlocked} onClick={() => void perform(async () => {
          await downloadExpertExport(page.id, review.review_token, options);
          setSaved(true);
        })}>Save as a plugin</button>
        <button className={button} disabled={busy} onClick={onCancel}>Cancel</button>
      </div>
    </>}
    <ErrorNotice error={error} />
  </ExpertReviewCard>;
}
