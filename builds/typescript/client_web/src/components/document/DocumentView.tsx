import { useCallback, useEffect, useState } from "react";
import { AlertCircle, ArrowLeft, History, LoaderCircle, PencilLine, Plus, Save, Trash2, X } from "lucide-react";

import { readFileContent, writeFileContent, type FileContentResponse } from "@/api/gateway-adapter";
import { copyExpertWorkFile, deleteExpertWorkFile, getExpertFileHistory, readExpertFileVersion, type ExpertFileVersion } from "@/api/expert-adapter";
import type { InterfaceDocumentState } from "@/api/interface-context";
import { GatewayError } from "@/api/types";
import { Button } from "@/components/ui/button";
import { formatFileSavedAt, projectDisplayLabel } from "@/components/layout/sidebar-labels";
import type { ProjectFile } from "@/types/ui";
import DocumentSurface from "./DocumentSurface";

type DocumentViewProps = {
  projectId: string;
  projectName: string;
  file: ProjectFile;
  onBack: () => void;
  backLabel?: string;
  showProjectName?: boolean;
  onStateChange?: (state: InterfaceDocumentState) => void;
  onDirtyChange?: (isDirty: boolean) => void;
  navigationGuardHandledByParent?: boolean;
  expertPage?: boolean;
  onFileChanged?: () => void;
};

function getErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message) {
    return error.message;
  }

  return "Something went wrong. Please try again.";
}

export default function DocumentView({
  projectId,
  projectName,
  file,
  onBack,
  backLabel = "Back to chat",
  showProjectName = true,
  onStateChange,
  onDirtyChange,
  navigationGuardHandledByParent = false,
  expertPage = false,
  onFileChanged,
}: DocumentViewProps) {
  const [content, setContent] = useState("");
  const [revision, setRevision] = useState<string>();
  const [draft, setDraft] = useState("");
  const [isEditing, setIsEditing] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [conflictAction, setConflictAction] = useState<"save" | "delete" | null>(null);
  const [latestSaved, setLatestSaved] = useState<FileContentResponse | null>(null);
  const [showDiscardConfirmation, setShowDiscardConfirmation] = useState(false);
  const [hasSavedChanges, setHasSavedChanges] = useState(false);
  const [versions, setVersions] = useState<ExpertFileVersion[] | null>(null);
  const [earlier, setEarlier] = useState<{ date: string; content: string } | null>(null);
  const [confirmAction, setConfirmAction] = useState<"copy" | { revision: string } | null>(null);
  const [fileNotice, setFileNotice] = useState("");
  const [fileActionBusy, setFileActionBusy] = useState(false);

  const isDirty = isEditing && draft !== content;
  const isWorkFile = expertPage && !/^(?:spec|plan|journal)\.md$/iu.test(file.name)
    && !/(^|\/)(?:AGENT(?:-user)?\.md|[^/]+-rules(?:-user)?\.md|run-[^/]+\.md)$/iu.test(file.name);

  const loadContent = useCallback(async () => {
    setIsLoading(true);
    setError(null);

    try {
      const nextContent = await readFileContent(projectId, file.path);
      setContent(nextContent.content);
      setRevision(nextContent.revision);
      setDraft(nextContent.content);
      onStateChange?.("viewing");
      onDirtyChange?.(false);
      return true;
    } catch (loadError) {
      setError(getErrorMessage(loadError));
      return false;
    } finally {
      setIsLoading(false);
    }
  }, [file.path, onDirtyChange, onStateChange, projectId]);

  useEffect(() => {
    setIsEditing(false);
    setContent("");
    setRevision(undefined);
    setDraft("");
    setConflictAction(null);
    setLatestSaved(null);
    setConfirmAction(null);
    setError(null);
    void loadContent();
  }, [loadContent]);

  async function handleSave() {
    setIsSaving(true);
    setError(null);
    setConflictAction(null);
    setLatestSaved(null);

    try {
      await writeFileContent(projectId, file.path, draft, revision);
      setHasSavedChanges(true);
      setIsEditing(false);
      onStateChange?.("viewing");
      onDirtyChange?.(false);
      await loadContent();
      onFileChanged?.();
    } catch (saveError) {
      const message = getErrorMessage(saveError);
      setConflictAction(saveError instanceof GatewayError && saveError.code === "file_conflict" ? "save" : null);
      setError(
        /401|403|auth|permission|session|unauthorized/i.test(message)
          ? "Your session no longer allows this edit. Your changes are still here. Sign in again, then choose Save again."
          : `We couldn't save this document. Your changes are still here. ${message}`
      );
    } finally {
      setIsSaving(false);
    }
  }

  function handleCancel() {
    setDraft(content);
    setError(null);
    setConflictAction(null);
    setLatestSaved(null);
    setIsEditing(false);
    onStateChange?.("viewing");
    onDirtyChange?.(false);
  }

  function handleBack() {
    if (isDirty && !navigationGuardHandledByParent) {
      setShowDiscardConfirmation(true);
      return;
    }

    onBack();
  }

  function startEditing() {
    setDraft(content);
    setError(null);
    setHasSavedChanges(false);
    setEarlier(null);
    setVersions(null);
    setConfirmAction(null);
    setIsEditing(true);
    onStateChange?.("editing");
    onDirtyChange?.(false);
  }

  async function runFileAction(action: () => Promise<void>) {
    setError(null);
    setFileNotice("");
    setFileActionBusy(true);
    try {
      await action();
    } catch (failure) {
      setError(getErrorMessage(failure));
    } finally {
      setFileActionBusy(false);
    }
  }

  function toggleHistory() {
    if (versions) {
      setEarlier(null);
      setVersions(null);
      return;
    }
    setConfirmAction(null);
    void runFileAction(async () => setVersions((await getExpertFileHistory(projectId, file.path)).versions));
  }

  function confirmFileAction() {
    void runFileAction(async () => {
      if (confirmAction === "copy") {
        await copyExpertWorkFile(projectId, { path: file.path, content });
        setConfirmAction(null);
        setFileNotice("A copy is now inside this Expert, listed in Page Settings. It will travel when you share the Expert.");
      } else if (confirmAction) {
        try {
          await deleteExpertWorkFile(projectId, file.path, confirmAction.revision);
        } catch (failure) {
          if (failure instanceof GatewayError && failure.code === "file_conflict") {
            setConfirmAction(null);
            setConflictAction("delete");
          }
          throw failure;
        }
        onFileChanged?.();
        onBack();
      }
    });
  }

  function reviewLatestSavedVersion() {
    void runFileAction(async () => {
      if (conflictAction === "delete") {
        if (await loadContent()) {
          setEarlier(null);
          setVersions(null);
          setConflictAction(null);
        }
      } else {
        setLatestSaved(await readFileContent(projectId, file.path));
      }
    });
  }

  return (
    <section className="flex h-full min-h-0 flex-1 flex-col bg-bd-bg-chat text-bd-text-primary">
      <header className="border-b border-bd-border bg-bd-bg-chat px-4 py-3 sm:px-8">
        <div className="mx-auto flex w-full max-w-[780px] flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            {showProjectName ? <div className="text-[11px] uppercase tracking-[0.24em] text-bd-text-muted">
              {projectName}
            </div> : null}
            <h1 className="break-words font-heading text-lg text-bd-text-heading">{file.name}</h1>
            {expertPage && file.last_saved_at ? <p className="text-xs text-bd-text-secondary">Last saved {formatFileSavedAt(file.last_saved_at)}</p> : null}
            {showProjectName ? (
            <p className="truncate text-xs text-bd-text-muted" aria-label="Document source">
              From {projectDisplayLabel(projectId, projectName)} · Source: {file.path}
            </p>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {hasSavedChanges && !isEditing ? (
              <span role="status" className="text-xs text-bd-text-muted">Saved</span>
            ) : null}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={handleBack}
              disabled={isSaving}
              className="text-bd-text-secondary hover:bg-bd-bg-secondary hover:text-bd-text-heading"
            >
              <ArrowLeft size={16} />
              {backLabel}
            </Button>

            {isEditing ? (
              <>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={handleCancel}
                  disabled={isSaving}
                  className="text-bd-text-secondary hover:bg-bd-bg-secondary hover:text-bd-text-heading"
                >
                  <X size={16} />
                  Cancel
                </Button>
                <Button
                  type="button"
                  size="sm"
                  onClick={handleSave}
                  disabled={isSaving || fileActionBusy || conflictAction === "save"}
                  className="bg-bd-amber text-bd-bg-primary hover:bg-bd-amber-hover"
                >
                  {isSaving ? <LoaderCircle size={16} className="animate-spin" /> : <Save size={16} />}
                  {isSaving ? "Saving..." : "Save"}
                </Button>
              </>
            ) : (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={startEditing}
                disabled={isLoading || fileActionBusy || conflictAction === "delete"}
                className="text-bd-text-secondary hover:bg-bd-bg-secondary hover:text-bd-text-heading"
              >
                <PencilLine size={16} />
                Edit
              </Button>
            )}
            {expertPage && !isEditing ? (
              <Button type="button" variant="ghost" size="sm" aria-expanded={versions !== null} disabled={isLoading || fileActionBusy} onClick={toggleHistory}
                className="text-bd-text-secondary hover:bg-bd-bg-secondary hover:text-bd-text-heading">
                <History size={16} /> Earlier versions
              </Button>
            ) : null}
            {isWorkFile && !isEditing && !earlier ? (
              <>
                <Button type="button" variant="ghost" size="sm" disabled={isLoading || fileActionBusy || Boolean(error && !content)}
                  onClick={() => setConfirmAction("copy")} className="text-bd-text-secondary hover:bg-bd-bg-secondary hover:text-bd-text-heading">
                  <Plus size={16} /> Put inside the Expert
                </Button>
                <Button type="button" variant="ghost" size="sm" disabled={isLoading || fileActionBusy || !revision || conflictAction === "delete"}
                  onClick={() => revision && setConfirmAction({ revision })} className="text-bd-danger hover:bg-bd-danger-bg">
                  <Trash2 size={16} /> Delete file
                </Button>
              </>
            ) : null}
          </div>
        </div>
      </header>

      {showDiscardConfirmation ? (
        <div
          className="border-b border-bd-amber/40 bg-bd-amber/10 px-4 py-3 sm:px-6"
          role="dialog"
          aria-modal="true"
          aria-labelledby="discard-document-heading"
        >
          <div className="mx-auto flex w-full max-w-[780px] items-center justify-between gap-4">
            <div className="min-w-0">
              <h2 id="discard-document-heading" className="text-sm font-medium text-bd-text-heading">
                Keep your unsaved changes?
              </h2>
              <p className="mt-1 text-xs text-bd-text-secondary">
                Your changes are still here. Choose Keep editing or discard them before returning to chat.
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setShowDiscardConfirmation(false)}
                className="text-bd-text-secondary hover:bg-bd-bg-secondary hover:text-bd-text-heading"
              >
                Keep editing
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => {
                  setShowDiscardConfirmation(false);
                  onBack();
                }}
                className="text-bd-danger hover:bg-bd-danger-bg"
              >
                Discard and go back
              </Button>
            </div>
          </div>
        </div>
      ) : null}

      <div
        className="min-h-0 flex-1 overflow-y-auto px-4 pb-[calc(var(--mobile-composer-height,0px)+1.5rem)] pt-6 sm:px-6 md:pb-6"
        style={{ WebkitOverflowScrolling: "touch", touchAction: "pan-y" }}
      >
        <div className="mx-auto flex h-full w-full max-w-[780px] flex-col">
          {(error || conflictAction) && (
            <div role="alert" className="mb-4 flex items-start gap-3 rounded-xl border border-bd-danger-border bg-bd-danger-bg px-4 py-3 text-sm text-bd-danger">
              <AlertCircle size={16} className="mt-0.5 shrink-0" />
              <div className="min-w-0 flex-1">
                {error ? <div>{error}</div> : null}
                {conflictAction ? (
                  <Button type="button" variant="outline" size="sm" disabled={fileActionBusy}
                    className="mt-2"
                    onClick={reviewLatestSavedVersion}>
                    Review latest saved version
                  </Button>
                ) : null}
              </div>
            </div>
          )}
          {latestSaved ? (
            <section aria-label="Latest saved version" className="mb-4 rounded-xl border border-bd-border p-4 text-sm">
              <h2 className="font-heading text-bd-text-heading">Latest saved version</h2>
              <pre className="my-2 max-h-48 overflow-auto whitespace-pre-wrap break-words">{latestSaved.content}</pre>
              <p className="mb-2">Your draft is still below. Review the saved text before choosing what to keep in your draft.</p>
              <Button type="button" variant="outline" size="sm" onClick={() => {
                setContent(latestSaved.content);
                setRevision(latestSaved.revision);
                setLatestSaved(null);
                setConflictAction(null);
                onDirtyChange?.(draft !== latestSaved.content);
              }}>Keep editing against this version</Button>
            </section>
          ) : null}
          {fileNotice ? <p role="status" className="mb-4 rounded-xl border border-bd-border p-4 text-sm text-bd-text-secondary">{fileNotice}</p> : null}
          {versions && !earlier ? <section aria-label="Earlier versions" className="mb-4 rounded-xl border border-bd-border px-4 py-3 text-sm">
            <h2 className="mb-2 font-heading text-bd-text-heading">Earlier versions</h2>
            {versions.length ? <ul className="divide-y divide-bd-border">
              {versions.map((version) => <li key={version.commit}>
                <button type="button" disabled={fileActionBusy} className="flex min-h-11 w-full items-center text-left text-bd-text-secondary hover:text-bd-text-heading"
                  onClick={() => void runFileAction(async () => {
                    const result = await readExpertFileVersion(projectId, file.path, version.commit);
                    setEarlier({ date: version.date, content: result.content });
                  })}>Saved {formatFileSavedAt(version.date)}</button>
              </li>)}
            </ul> : <p className="text-bd-text-secondary">No earlier saved versions.</p>}
          </section> : null}
          {earlier ? <section aria-label="Earlier version" className="mb-4 rounded-xl border border-bd-amber/60 bg-bd-bg-secondary p-4 text-sm">
            <p>You’re reading the version saved {formatFileSavedAt(earlier.date)}.</p>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <Button type="button" size="sm" disabled={fileActionBusy} className="bg-bd-amber text-bd-bg-primary hover:bg-bd-amber-hover"
                onClick={() => void runFileAction(async () => {
                  if (!revision && (await readFileContent(projectId, file.path)).content !== content) {
                    throw new Error("The current file changed. Reopen it before restoring a version.");
                  }
                  await writeFileContent(projectId, file.path, earlier.content, revision);
                  setEarlier(null);
                  setVersions(null);
                  await loadContent();
                  onFileChanged?.();
                  setFileNotice("Earlier version restored.");
                })}>Make this the current version</Button>
              <Button type="button" variant="ghost" size="sm" onClick={() => setEarlier(null)}>Back to current version</Button>
            </div>
          </section> : null}
          {confirmAction ? (
            <section role="alertdialog" aria-label={confirmAction === "copy" ? "Put this file inside the Expert?" : "Delete this file?"}
              className="mb-4 space-y-3 rounded-xl border border-bd-amber/60 bg-bd-bg-secondary p-4 text-sm">
              <h2 className="font-heading text-bd-text-heading">{confirmAction === "copy" ? "Put this file inside the Expert?" : "Delete this file?"}</h2>
              <p>{confirmAction === "copy" ? "A copy will travel when you share the Expert. The original stays in Your Files." : `Remove ${file.name} from Your Files?`}</p>
              {confirmAction === "copy" ? <pre className="max-h-56 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-bd-bg-primary p-3">{content}</pre> : null}
              <div className="flex flex-wrap gap-2">
                <Button type="button" disabled={fileActionBusy} onClick={confirmFileAction}>
                  {confirmAction === "copy" ? "Put inside" : "Confirm delete file"}
                </Button>
                <Button type="button" variant="ghost" disabled={fileActionBusy} onClick={() => setConfirmAction(null)}>Cancel</Button>
              </div>
            </section>
          ) : null}

          {isLoading ? (
            <div className="flex flex-1 items-center justify-center py-12 text-bd-text-secondary">
              <div className="flex items-center gap-3">
                <LoaderCircle size={18} className="animate-spin" />
                <span>Loading document...</span>
              </div>
            </div>
          ) : isEditing ? (
            <DocumentSurface
              mode="edit"
              content={draft}
              onChange={(nextDraft) => {
                setDraft(nextDraft);
                onDirtyChange?.(nextDraft !== content);
              }}
            />
          ) : (
            <DocumentSurface mode="read" content={earlier?.content ?? content} />
          )}
        </div>
      </div>
    </section>
  );
}

export type { DocumentViewProps };
