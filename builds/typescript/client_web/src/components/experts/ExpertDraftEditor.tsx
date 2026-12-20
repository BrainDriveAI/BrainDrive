import { useState, type FormEvent, type ReactNode } from "react";

import { createExpert, reviewExpertCreation, type ExpertDraft, type ExpertDraftReview, type ExpertFinding } from "@/api/expert-adapter";
import { ExpertDraftExample, ExpertDraftSkillSummary, ExpertFindings } from "./ExpertDraftReview";

const focus = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-bd-amber";
const field = `mt-1 block w-full min-w-0 max-w-full rounded-lg border border-bd-border bg-bd-bg-primary px-3 py-2 text-base text-bd-text-primary ${focus}`;
const button = `min-h-11 rounded-lg border border-bd-border px-4 text-sm disabled:opacity-50 ${focus}`;
const primary = `${button} border-transparent bg-bd-amber font-semibold text-bd-bg-primary`;

function TextField({ label, value, onChange, lines, maxLength }: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  lines?: number;
  maxLength: number;
}) {
  return <label className="block text-sm font-medium">
    {label}
    {lines
      ? <textarea className={`${field} resize-y overflow-y-auto overscroll-y-contain leading-relaxed`} rows={lines}
        maxLength={maxLength} value={value} onChange={(event) => onChange(event.target.value)} />
      : <input className={field} maxLength={maxLength} value={value} onChange={(event) => onChange(event.target.value)} />}
  </label>;
}

function DraftSection({ label, startOpen, findings, children }: {
  label: string;
  startOpen: boolean;
  findings: ExpertFinding[];
  children: ReactNode;
}) {
  const [open, setOpen] = useState(startOpen || findings.length > 0);
  return <div className="space-y-2 rounded-lg border border-bd-border p-3">
    <details open={open} onToggle={(event) => setOpen(event.currentTarget.open)} className="space-y-3">
      <summary className="cursor-pointer font-semibold">{label}</summary>
      {children}
    </details>
    <ExpertFindings findings={findings} showPath />
  </div>;
}

const workFields = [["goal", "Your Goals"], ["first_step", "Your Plan"], ["journal", "Your Journal"]] as const;

export default function ExpertDraftEditor({
  pageId, initial, proposal, requiresCheck, onApproveProposal, onWithdrawProposal, onRequestChanges, onSaved, onDirtyChange,
}: {
  pageId: string;
  initial: ExpertDraft;
  proposal: ExpertDraftReview;
  requiresCheck: boolean;
  onApproveProposal: () => Promise<void>;
  onWithdrawProposal: () => Promise<void>;
  onRequestChanges: () => Promise<void>;
  onSaved: () => void;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const [draft, setDraft] = useState(initial);
  const [dirty, setDirty] = useState(false);
  const [checked, setChecked] = useState<Awaited<ReturnType<typeof reviewExpertCreation>> | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmingRevision, setConfirmingRevision] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const currentReview = dirty || requiresCheck ? checked : proposal;
  const findings = currentReview?.findings ?? [];
  const blocked = findings.some((finding) => finding.severity === "block");
  const needsCheck = (dirty || requiresCheck) && !checked;
  const complete = [draft.name, draft.description, draft.instructions,
    ...(draft.skills ?? []).flatMap(({ name, description, instructions }) => [name, description, instructions]),
    ...[...(draft.templates ?? []), ...(draft.references ?? [])].flatMap(({ name, content }) => [name, content]),
  ].every((value) => value.trim());

  function update(changes: Partial<ExpertDraft>) {
    setDraft({ ...draft, ...changes, first_task: undefined });
    setDirty(true);
    setChecked(null);
    setError(null);
    onDirtyChange(true);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || blocked || !complete || confirmingRevision) return;
    setBusy(true);
    setError(null);
    const work = Object.fromEntries(workFields.flatMap(([key]) => {
      const text = draft.work?.[key]?.trim();
      return text ? [[key, text]] : [];
    }));
    const request = { ...draft, work: Object.keys(work).length ? work : undefined };
    try {
      if (checked) {
        await onWithdrawProposal();
        await createExpert(pageId, request, checked.review_token);
        onDirtyChange(false);
        onSaved();
      } else if (needsCheck) {
        setChecked(await reviewExpertCreation(pageId, request));
      } else {
        await onApproveProposal();
      }
    } catch (failure) {
      if (checked) setChecked(null);
      setError(failure instanceof Error ? failure.message : "BrainDrive couldn’t save this draft.");
    } finally {
      setBusy(false);
    }
  }

  async function requestChanges() {
    setBusy(true);
    setError(null);
    try {
      await onRequestChanges();
      onDirtyChange(false);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "BrainDrive couldn’t open the draft for changes.");
    } finally {
      setBusy(false);
    }
  }

  const primaryPath = currentReview?.instructions_path;
  const primaryFolder = primaryPath?.slice(0, -"SKILL.md".length);
  const skillPaths = draft.skills?.map(({ name }) => {
    const id = name.normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/gu, "-").slice(0, 64).replace(/^-+|-+$/gu, "");
    return `skills/${id}/SKILL.md`;
  }) ?? [];
  const documentPath = (kind: "templates" | "references", name: string) => primaryFolder
    ? `${primaryFolder}${kind === "templates" ? "assets" : "references"}/${name}`
    : undefined;
  const fieldPaths = new Set([
    primaryPath, ...skillPaths, ...(draft.templates ?? []).map(({ name }) => documentPath("templates", name)),
    ...(draft.references ?? []).map(({ name }) => documentPath("references", name)),
  ]);
  const packageFile = currentReview?.files.find(({ path }) => path === "plugin.json");
  const findingsAt = (path: string | undefined) => findings.filter((finding) => finding.path === path);

  return <form aria-label="Expert draft" onSubmit={(event) => void submit(event)} className="space-y-4">
    <fieldset className="min-w-0 space-y-4" disabled={busy || confirmingRevision}>
      <section aria-label="What you can share" className="space-y-3">
        <h3 className="font-semibold text-bd-text-heading">What you can share</h3>
        <div className="space-y-3 rounded-lg border border-bd-border p-3">
          <TextField label="Instructions" maxLength={240_000} lines={7} value={draft.instructions} onChange={(instructions) => update({ instructions })} />
          <ExpertFindings findings={findingsAt(primaryPath)} showPath />
          <TextField label="Expert name" maxLength={120} value={draft.name} onChange={(name) => update({ name })} />
          <TextField label="What it helps with" maxLength={1024} value={draft.description} onChange={(description) => update({ description })} />
          <TextField label="First question" maxLength={240} value={draft.opening_question ?? ""}
            onChange={(opening_question) => update({ opening_question })} />
        </div>
        <ExpertDraftSkillSummary count={skillPaths.length} />
        {draft.skills?.map((skill, index) => <DraftSection key={index} label={skill.name || "New skill"}
          startOpen={!skill.instructions} findings={findingsAt(skillPaths[index])}>
          <TextField label="Skill name" maxLength={120} value={skill.name}
            onChange={(name) => update({ skills: draft.skills?.map((item, i) => i === index ? { ...item, name } : item) })} />
          <TextField label="Skill description" maxLength={1024} value={skill.description}
            onChange={(description) => update({ skills: draft.skills?.map((item, i) => i === index ? { ...item, description } : item) })} />
          <TextField label="Skill instructions" maxLength={12000} lines={6} value={skill.instructions}
            onChange={(instructions) => update({ skills: draft.skills?.map((item, i) => i === index ? { ...item, instructions } : item) })} />
          <button type="button" className={button} onClick={() => update({ skills: draft.skills?.filter((_, i) => i !== index) })}>Remove skill</button>
        </DraftSection>)}
        {(["templates", "references"] as const).map((kind) => draft[kind]?.map((file, index) =>
          <DraftSection key={`${kind}-${index}`} label={`${kind === "templates" ? "Template" : "Reference"} · ${file.name}`}
            startOpen={!file.content} findings={findingsAt(documentPath(kind, file.name))}>
            <TextField label={kind === "templates" ? "Template filename" : "Reference filename"} maxLength={120} value={file.name}
              onChange={(name) => update({ [kind]: draft[kind]?.map((item, i) => i === index ? { ...item, name } : item) })} />
            <TextField label={kind === "templates" ? "Template contents" : "Reference contents"} maxLength={24000} lines={5} value={file.content}
              onChange={(content) => update({ [kind]: draft[kind]?.map((item, i) => i === index ? { ...item, content } : item) })} />
            <button type="button" className={button} onClick={() => update({ [kind]: draft[kind]?.filter((_, i) => i !== index) })}>
              {kind === "templates" ? "Remove template" : "Remove reference"}
            </button>
          </DraftSection>))}
        <div className="flex flex-wrap gap-2">
          <button type="button" className={button}
            onClick={() => update({ skills: [...(draft.skills ?? []), { name: "", description: "", instructions: "" }] })}>Add a skill</button>
          <button type="button" className={button} disabled={(draft.templates?.length ?? 0) >= 8}
            onClick={() => update({ templates: [...(draft.templates ?? []), { name: "template.md", content: "" }] })}>Add a blank template</button>
          <button type="button" className={button} disabled={(draft.references?.length ?? 0) >= 8}
            onClick={() => update({ references: [...(draft.references ?? []), { name: "reference.md", content: "" }] })}>Add a reference</button>
        </div>
        {packageFile ? <details className="space-y-2 rounded-lg border border-bd-border p-3">
          <summary className="cursor-pointer font-semibold">Package details</summary>
          <pre className="whitespace-pre-wrap break-words text-xs">{packageFile.content}</pre>
        </details> : null}
        <ExpertFindings findings={findings.filter((finding) => !fieldPaths.has(finding.path))} showPath />
      </section>
      <section aria-label="What stays in Your Files" className="space-y-3 rounded-lg border border-bd-border p-3">
        <h3 className="font-semibold text-bd-text-heading">What stays in Your Files</h3>
        {draft.work ? <>
          {workFields.map(([key, label]) => <TextField key={key} label={label} maxLength={2000}
            value={draft.work?.[key] ?? ""} onChange={(value) => update({ work: { ...draft.work, [key]: value } })} />)}
        </> : <p className="text-sm text-bd-text-secondary">No starting work is filled in. You can use Your Files when you need them.</p>}
      </section>
      <ExpertDraftExample firstTask={currentReview?.first_task} />
    </fieldset>
    {error ? <p role="alert" className="text-sm text-red-400">{error}</p> : null}
    <div className="flex flex-wrap gap-2 border-t border-bd-border pt-3">
      {confirmingRevision ? <>
        <p className="w-full text-sm">Requesting changes will discard your unsaved edits.</p>
        <button type="button" className={button} disabled={busy} onClick={() => void requestChanges()}>Discard edits and request changes</button>
        <button type="button" className={button} disabled={busy} onClick={() => setConfirmingRevision(false)}>Keep editing</button>
      </> : <>
        {checked && !blocked ? <p role="status" className="w-full text-sm">Edits checked. Save Expert when you’re ready.</p> : null}
        <button type="submit" className={primary} disabled={busy || blocked || !complete}>
          {busy ? (needsCheck ? "Checking…" : "Saving…") : needsCheck ? "Review edits" : "Save Expert"}
        </button>
        <button type="button" className={button} disabled={busy} onClick={() => {
          if (dirty) setConfirmingRevision(true);
          else void requestChanges();
        }}>Request changes</button>
      </>}
    </div>
  </form>;
}
