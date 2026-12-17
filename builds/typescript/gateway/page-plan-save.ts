import { randomUUID } from "node:crypto";

import type { ConversationTurnFailure, ToolDefinition, ToolExecutionResult } from "../contracts.js";
import { isPagePlanSave, pagePlanDraft, pageWorkPath, readPagePlanRevision } from "../memory-tools/file-ops/page-work.js";
import { ToolExecutionFailure, toToolFailure } from "../tool-error.js";

type PageSaveCheckpoint = NonNullable<ConversationTurnFailure["page_save"]>;
type PageSaveFailure = ConversationTurnFailure & { page_save: PageSaveCheckpoint };
const changedFiles = "Your page files changed after the save started. Review Your Goals, Your Plan and Your Journal before trying again.";

export class PagePlanSave {
  failure?: PageSaveFailure;
  private rejected = 0;
  private saved = false;
  private readonly retrying: boolean;

  constructor(
    private readonly memoryRoot: string,
    private readonly pageId: string,
    private readonly userMessageId: string,
    private readonly persist: (failure: ConversationTurnFailure) => void,
    private readonly clear: (id: string) => void,
    retry?: ConversationTurnFailure,
  ) {
    this.retrying = Boolean(retry?.page_save);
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
    if (tool.name !== "memory_save_first_plan" && tool.name !== "memory_update_page_work") return tool;

    return {
      ...tool,
      execute: async (context, input) => {
        if (!isPagePlanSave(tool.name, input, this.memoryRoot, this.pageId, Boolean(this.failure))) {
          return tool.execute(context, input);
        }

        const revision = await readPagePlanRevision(this.memoryRoot, this.pageId);
        const checkpoint = this.failure?.page_save ?? { page_id: this.pageId, revision };
        if (checkpoint.revision !== revision) {
          this.record(checkpoint, changedFiles, false);
          throw new ToolExecutionFailure("execution_failed", changedFiles, false);
        }

        const draft = pagePlanDraft(tool.name, input) ?? checkpoint.draft;
        const pending = { ...checkpoint, ...(draft ? { draft } : {}) };
        this.record(pending, "BrainDrive hasn’t confirmed the plan save. Retry save to check the current page files before writing again.", true);
        try {
          const result = await tool.execute({ ...context, pagePlanRevision: revision }, input);
          if (this.failure) this.clear(this.failure.id);
          this.failure = undefined;
          this.rejected = 0;
          this.saved = true;
          return result;
        } catch (error) {
          const failure = toToolFailure(error);
          this.rejected += 1;
          this.record(pending, this.unsavedMessage(failure.code), failure.recoverable);
          if (failure.recoverable && this.rejected >= 2) {
            throw new ToolExecutionFailure(failure.code, failure.message, false);
          }
          throw error;
        }
      },
    };
  }

  guard(tool: ToolDefinition | undefined, input: Record<string, unknown>): ToolExecutionResult | null {
    if (!this.failure || !tool || tool.readOnly || isPagePlanSave(tool.name, input, this.memoryRoot, this.pageId, true)) return null;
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

  private unsavedMessage(code: ToolExecutionFailure["code"]): string {
    if (code !== "invalid_input" && code !== "not_found") {
      return "BrainDrive could not confirm the plan save. Review Your Files for any changes.";
    }
    return this.saved
      ? "Your earlier plan save succeeded. The latest changes are still unsaved."
      : "The plan changes are still unsaved. Your answers are in this chat.";
  }
}
