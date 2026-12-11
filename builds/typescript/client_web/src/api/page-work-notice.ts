export function pageWorkNotice(tool: string | undefined, status: unknown, output: unknown): string | null {
  if (status !== "ok" || typeof output !== "object" || output === null) return null;
  if (tool === "memory_save_first_plan") {
    return "status" in output && output.status === "saved"
      && "snapshot_saved" in output && output.snapshot_saved === true
      ? "Starting snapshot saved. You can read or edit Your Journal anytime in Your Files."
      : null;
  }
  if (tool === "memory_repair_page_journal") {
    return "pending_entry_saved" in output && output.pending_entry_saved === true
      && "recovery_path" in output && typeof output.recovery_path === "string" && output.recovery_path
      ? `Check-in saved in ${output.recovery_path}. The original Journal was preserved.`
      : null;
  }
  if ((tool !== "memory_update_page_work" && tool !== "memory_append_page_journal")
      || !("page_change" in output)) return null;
  const change = output.page_change;
  if (typeof change !== "object" || change === null || !("document" in change) || !("change" in change)
      || typeof change.change !== "string") return null;
  if (tool === "memory_append_page_journal") {
    return change.document === "Your Journal" && "page" in change && typeof change.page === "string"
      ? `${change.page} · Your Journal: ${change.change}` : null;
  }
  if (change.document !== "Your Plan" && change.document !== "Your Goals") return null;
  const page = "page" in change && typeof change.page === "string" ? `${change.page} · ` : "";
  return `${page}${change.document}: ${change.change} · Recorded in Your Journal`;
}

export function storedPageWorkNotice(content: string): string | null {
  try {
    const result = JSON.parse(content);
    return pageWorkNotice(result?.call?.name, result?.status, result?.output);
  } catch {
    return null;
  }
}

export function expertSkillNotice(tool: string | undefined, status: unknown, output: unknown): string | null {
  if (tool !== "memory_create_expert_skill" || status !== "ok" || typeof output !== "object" || output === null
      || !("skill_name" in output) || typeof output.skill_name !== "string"
      || !("files" in output) || !Array.isArray(output.files) || !output.files.length) return null;
  const files: string[] = [];
  for (const file of output.files) {
    if (!file || typeof file.path !== "string" || typeof file.content !== "string") return null;
    files.push(`${file.path}\n${file.content}`);
  }
  return `Saved ${output.skill_name}\n\n${files.join("\n\n")}`;
}

export function storedExpertSkillNotice(content: string): string | null {
  try {
    const result = JSON.parse(content);
    return expertSkillNotice(result?.call?.name, result?.status, result?.output);
  } catch {
    return null;
  }
}
