import { randomUUID } from "node:crypto";

import type { ConversationTurnFailure, ToolContext, ToolDefinition, ToolExecutionResult } from "../contracts.js";
import { isPagePlanSave, pagePlanDraft, pageWorkPath, readPagePlanRevision } from "./file-ops/page-work.js";
import { ToolExecutionFailure, toToolFailure } from "../tool-error.js";

type PageSaveCheckpoint = NonNullable<ConversationTurnFailure["page_save"]>;
type PageSaveFailure = ConversationTurnFailure & { page_save: PageSaveCheckpoint };
const changedFiles = "Your page files changed after the save started. Review Your Goals, Your Plan and Your Journal before trying again.";

export class PagePlanSave {
  failure?: PageSaveFailure;
  private readonly rejected = { goals: 0, plan: 0 };
  private journalSaved = false;
  private saved = false;
  private autoEntryRevision?: string;
  private readonly reads = new Map<string, string>();
  private readonly retrying: boolean;

  constructor(
    private readonly memoryRoot: string,
    private readonly pageId: string,
    private readonly userMessageId: string,
    private readonly persist: (failure: ConversationTurnFailure) => void,
    private readonly clear: (id: string) => void,
    retry?: ConversationTurnFailure,
  ) {
    this.autoEntryRevision = retry?.page_save?.auto_entry_revision;
    this.retrying = Boolean(retry?.page_save);
    this.journalSaved = retry?.page_save?.journal_saved === true;
    if (retry?.page_save) this.failure = { ...retry, page_save: retry.page_save };
  }

  async reconcileRetry(): Promise<boolean> {
    const checkpoint = this.failure?.page_save;
    if (!this.retrying || !checkpoint) return true;

    try {
      if (checkpoint.revision === await readPagePlanRevision(this.memoryRoot, this.pageId)) return true;
    } catch {
      this.record(checkpoint, "BrainDrive could not check the page files. Review Your Files before trying again.", false);
      return false;
    }
    this.record(checkpoint, changedFiles, false);
    return false;
  }

  wrap(tool: ToolDefinition): ToolDefinition {
    if (tool.name === "memory_read_expert_context") {
      return { ...tool, execute: async (context, input) => {
        // Only reuse files returned by this turn's authorized context read.
        const result = await tool.execute(context, input);
        if (result && typeof result === "object" && "files" in result && Array.isArray(result.files)) {
          for (const file of result.files) {
            if ((file.kind === "goals" || file.kind === "plan") && typeof file.content === "string") {
              this.reads.set(file.path, file.content);
            }
          }
        }
        const checkpoint = this.retrying && this.failure?.page_save;
        if (checkpoint && result && typeof result === "object") {
          return { ...result, pending_save: {
            documents: checkpoint.pending ? Object.keys(checkpoint.pending) : ["plan"],
            journal_saved: checkpoint.journal_saved === true,
          } };
        }
        return result;
      } };
    }
    const append = tool.name === "memory_append_page_journal";
    if (!append && tool.name !== "memory_save_first_plan" && tool.name !== "memory_update_page_work") return tool;

    return {
      ...tool,
      execute: async (context, input) => {
        const previous = this.failure?.page_save;
        if (append ? !previous : !isPagePlanSave(tool.name, input, this.memoryRoot, this.pageId, Boolean(previous))) {
          return tool.execute(context, input);
        }

        const revision = await readPagePlanRevision(this.memoryRoot, this.pageId);
        const checkpoint: PageSaveCheckpoint = previous ?? { page_id: this.pageId, revision };
        if (checkpoint.revision !== revision) {
          this.record(checkpoint, changedFiles, false);
          throw new ToolExecutionFailure("execution_failed", changedFiles, false);
        }

        const progress: NonNullable<ToolContext["pageSaveProgress"]> = { pageId: this.pageId };
        const tracked = { ...context, pagePlanRevision: revision, pageSaveProgress: progress };
        if (append) {
          const result = await tool.execute(tracked, input);
          if (progress.committedRevision) {
            this.journalSaved = true;
            this.recordRemaining({ ...checkpoint, revision: progress.committedRevision, journal_saved: true, auto_entry_revision: undefined });
          }
          return result;
        }

        const document = this.target(input);
        const path = pageWorkPath(input, this.memoryRoot);
        const content = path && this.reads.get(path);
        if (tool.name === "memory_update_page_work" && path && content) progress.readFile = { path, content };
        const pending = { ...checkpoint.pending };
        if (previous && !previous.pending) pending.plan = previous.draft ?? "";
        pending[document] = pagePlanDraft(tool.name, input) ?? pending[document] ?? "";
        // A fresh request, an intervening write or a changed file separates Journal entries.
        progress.combineJournal = this.autoEntryRevision === revision;
        const staged = this.withDraft({ ...checkpoint, auto_entry_revision: progress.combineJournal ? revision : undefined }, pending);
        this.record(staged, "BrainDrive hasn’t confirmed the save. Retry save to check the current page files before writing again.", true);

        let result: unknown;
        try {
          result = await tool.execute(tracked, input);
        } catch (error) {
          const failure = toToolFailure(error);
          this.rejected[document] += 1;
          if (failure.code === "invalid_input" || failure.code === "not_found") {
            this.recordRemaining(staged, failure.recoverable);
          } else {
            this.record(staged, "BrainDrive could not confirm the save. Review Your Files for any changes.", failure.recoverable);
          }
          if (failure.recoverable && this.rejected[document] >= 2) {
            throw new ToolExecutionFailure(failure.code, failure.message, false);
          }
          throw error;
        }

        // Finding an existing snapshot confirms no new write. Keep the earlier draft.
        if (previous && tool.name === "memory_save_first_plan" && result && typeof result === "object"
          && "status" in result && result.status === "already_saved") {
          this.recordRemaining(previous);
          return result;
        }
        this.rejected[document] = 0;
        this.saved = true;
        this.autoEntryRevision = progress.wroteAutoEntry ? progress.committedRevision : undefined;
        delete pending[document];
        if (pending.goals !== undefined || pending.plan !== undefined) {
          this.recordRemaining(this.withDraft({
            ...checkpoint, revision: progress.committedRevision ?? revision, auto_entry_revision: this.autoEntryRevision,
          }, pending));
        } else {
          if (this.failure) this.clear(this.failure.id);
          this.failure = undefined;
        }
        return result;
      },
    };
  }

  private target(input: Record<string, unknown>) {
    const path = pageWorkPath(input, this.memoryRoot);
    return path === `documents/${this.pageId}/goals.md` || path === `documents/${this.pageId}/spec.md` ? "goals" : "plan";
  }

  private withDraft(checkpoint: PageSaveCheckpoint, pending: NonNullable<PageSaveCheckpoint["pending"]>): PageSaveCheckpoint {
    const draft = [pending.goals, pending.plan].filter(Boolean).join("\n\n");
    return { ...checkpoint, pending, draft: draft || undefined };
  }

  private recordRemaining(checkpoint: PageSaveCheckpoint, retryable = true): void {
    const missing = [checkpoint.pending?.goals !== undefined && "Your Goals",
      (!checkpoint.pending || checkpoint.pending.plan !== undefined) && "Your Plan"].filter(Boolean).join(" and ");
    const saved = checkpoint.journal_saved ? "The Journal entry was saved. " : this.saved ? "Your earlier save succeeded. " : "";
    this.record(checkpoint, `${saved}Changes to ${missing} are still unsaved. Retry save to finish the remaining edits.`, retryable);
  }

  guard(tool: ToolDefinition | undefined, input: Record<string, unknown>): ToolExecutionResult | null {
    if (!tool || tool.readOnly) return null;
    const checkpoint = this.failure?.page_save;
    const planWrite = isPagePlanSave(tool.name, input, this.memoryRoot, this.pageId, true);
    if ((this.journalSaved && tool.name === "memory_append_page_journal")
      || (this.retrying && planWrite && (!checkpoint || (checkpoint.pending && checkpoint.pending[this.target(input)] === undefined)))) {
      return {
        status: "error", recoverable: true,
        output: {
          code: "page_save_scope", recoverable: true,
          message: "This write is not pending. Continue only the outstanding edits.",
        },
      };
    }
    if (!checkpoint || planWrite) return null;
    const relative = pageWorkPath(input, this.memoryRoot);
    if (!this.retrying && !relative?.startsWith(`documents/${this.pageId}/`)) return null;

    return {
      status: "error",
      recoverable: false,
      output: {
        code: "page_save_scope",
        message: "Use the plan save tools for this page to continue the pending save.",
        recoverable: false,
      },
    };
  }

  private record(page_save: PageSaveCheckpoint, message: string, retryable: boolean): void {
    const failure: PageSaveFailure = {
      id: this.failure?.id ?? randomUUID(),
      user_message_id: this.userMessageId,
      code: "tool_error",
      reason: "page_save",
      message,
      retryable,
      page_save,
    };
    this.persist(failure);
    this.failure = failure;
  }
}
