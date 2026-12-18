import { useEffect, useId, useRef, useState, type FormEvent } from "react";

import { createExpertWorkFile } from "@/api/expert-adapter";
import type { ProjectFile } from "@/types/ui";

const focus = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-bd-amber";
const button = `min-h-11 rounded-lg border border-bd-border px-4 py-2 text-sm hover:bg-bd-bg-hover disabled:opacity-50 ${focus}`;
const primary = `min-h-11 rounded-lg bg-bd-amber px-4 py-2 text-sm font-medium text-bd-bg-primary hover:bg-bd-amber-hover disabled:opacity-50 ${focus}`;
const field = `mt-1 block w-full rounded-lg border border-bd-border bg-bd-bg-primary px-3 py-2 text-sm ${focus}`;
const maxWorkFileLength = 200_000;

type ReplyDraft = { name: string; content: string; pageName: string; onOpen: (file: ProjectFile) => void };

export default function NewWorkFile({ pageId, onClose, onSaved, onDirtyChange, replyDraft }: {
  pageId: string; onClose: () => void; onSaved: () => void; onDirtyChange?: (dirty: boolean) => void; replyDraft?: ReplyDraft;
}) {
  const [name, setName] = useState(replyDraft?.name ?? "");
  const [text, setText] = useState(replyDraft?.content ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [savedFile, setSavedFile] = useState<ProjectFile | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const headingId = useId();

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  function close() {
    dialog.current?.close();
    onDirtyChange?.(false);
    onClose();
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || savedFile) return;
    const slug = name.normalize("NFKC").trim().toLowerCase().replace(/\.md$/u, "").replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/gu, "");
    if (!slug) {
      setError("Enter a file name that contains a letter or number.");
      return;
    }
    if (text.length > maxWorkFileLength) {
      setError("Shorten the text to 200,000 characters or fewer.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const file = await createExpertWorkFile(pageId, `${slug}.md`, text);
      onSaved();
      if (replyDraft) setSavedFile(file);
      else close();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "BrainDrive couldn’t save this file.");
    } finally {
      setSaving(false);
    }
  }

  const form = <form onSubmit={(event) => void save(event)} className={replyDraft ? "space-y-3" : "mb-3 space-y-3 rounded-lg border border-bd-border p-4"}>
    <p className="text-sm text-bd-text-secondary">{replyDraft
      ? `${replyDraft.pageName} → Your Files → Your work`
      : "Text is saved as written. Pasted spreadsheet cells are kept as a table. This file stays in Your Memory when you share the Expert."}</p>
    <label className="block text-sm">File name
      <input required disabled={saving} maxLength={120} className={field} value={name} onChange={(event) => {
        setName(event.target.value);
        onDirtyChange?.(Boolean(event.target.value || text));
      }} />
    </label>
    <label className="block text-sm">{replyDraft ? "File contents" : "Paste or type your text"}
      <textarea required disabled={saving} rows={6} maxLength={maxWorkFileLength} value={text} className={field} onChange={(event) => {
        setText(event.target.value);
        onDirtyChange?.(Boolean(name || event.target.value));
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
        onDirtyChange?.(true);
      }} />
    </label>
    {error ? <p role="alert" className="text-sm text-red-400">{error}</p> : null}
    <div className="flex flex-wrap gap-2">
      <button type="submit" className={primary} disabled={saving}>Save file</button>
      <button type="button" className={button} disabled={saving} onClick={close}>Cancel</button>
    </div>
  </form>;

  if (!replyDraft) return form;
  return <dialog ref={dialog} aria-labelledby={headingId}
    className="m-auto max-h-[85dvh] w-[calc(100%-2rem)] max-w-xl space-y-4 overflow-auto rounded-xl border border-bd-border bg-bd-bg-secondary p-5 text-bd-text-primary backdrop:bg-black/65 sm:p-6"
    onCancel={(event) => {
      event.preventDefault();
      if (!saving) close();
    }}>
    <h2 id={headingId} className="font-heading text-lg font-semibold text-bd-text-heading">Save to Your Files</h2>
    {savedFile ? <>
      <p className="text-xs font-medium text-bd-text-muted">From BrainDrive</p>
      <p role="status" className="break-words text-sm">{name.trim().replace(/\.md$/iu, "")} saved to Your Files.</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={primary} ref={(element) => element?.focus()} onClick={() => {
          close();
          replyDraft.onOpen(savedFile);
        }}>Open</button>
        <button type="button" className={button} onClick={close}>Done</button>
      </div>
    </> : form}
  </dialog>;
}
