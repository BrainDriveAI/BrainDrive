export function pageWorkNotice(tool: string | undefined, status: unknown, output: unknown): string | null {
  if (tool !== "memory_update_page_work" || status !== "ok" || typeof output !== "object" || output === null
      || !("page_change" in output)) return null;
  const change = output.page_change;
  if (typeof change !== "object" || change === null || !("document" in change) || !("change" in change)
      || (change.document !== "Your Plan" && change.document !== "Your Goals") || typeof change.change !== "string") return null;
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
