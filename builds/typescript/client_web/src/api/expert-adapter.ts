import { authenticatedFetch } from "./auth-adapter";
import { GATEWAY_BASE_URL } from "./gateway-adapter";
import { clientTimeZoneHeaders } from "./runtime-api-base";
import { GatewayError } from "./types";
import type { ProjectFile } from "@/types/ui";

export type ExpertFile = { path: string; content: string };
export type InstallSource = "forum" | "elsewhere";
type ExpertSkillDraft = { name: string; description: string; instructions: string };
type ExpertDocumentDraft = { name: string; content: string };
type ExpertStartingWork = { goal?: string; first_step?: string; journal?: string };
type ExpertFirstTask = { message: string; expected: string };
export type ExpertDraft = ExpertSkillDraft & {
  skills?: ExpertSkillDraft[];
  templates?: ExpertDocumentDraft[];
  references?: ExpertDocumentDraft[];
  work?: ExpertStartingWork;
  first_task?: ExpertFirstTask;
};
export type ExpertCreationContext = {
  stage: "describe" | "shape" | "review";
  action: "continue" | "draft" | "revise";
  available_actions: ("continue" | "draft" | "add_source" | "revise")[];
};
export type ExpertFinding = { path: string; line: number; severity: "block" | "review"; message: string };
export type ExpertDraftReview = {
  name: string;
  instructions_path: string;
  descriptions?: Record<string, string>;
  first_task?: ExpertFirstTask;
  editable?: ExpertDraft;
  files: ExpertFile[];
  findings: ExpertFinding[];
  work?: ExpertStartingWork;
};

export class ExpertReviewError extends GatewayError {
  constructor(message: string, status: number, readonly findings: ExpertFinding[]) {
    super(message, status);
  }
}
export type ExpertInstallReview = {
  manifest: { name: string; description?: string; author?: { name?: string }; license?: string };
  instructions_path: string;
  skills: { name: string; description: string; path: string }[];
  files: ExpertFile[];
  sha256: string;
  page_name: string;
  source: InstallSource;
  starting_files?: ("goals.md" | "spec.md" | "plan.md" | "journal.md")[];
} & ({ install_blocked: true; review_token: null } | { install_blocked: false; review_token: string });
export type ExpertSettings = {
  journal_status?: "ok" | "needs_repair" | "missing" | "unreadable";
  manifest: { name: string; description?: string; author?: { name?: string }; license?: string };
  instructions_path: string;
  instructions_revision: string;
  package_revision: string;
  skills: ExpertInstallReview["skills"];
  files: ExpertFile[];
  record: {
    instance_id: string;
    package_name: string;
    acquisition_source: "included" | "owner_created" | "installed";
    installed_version_label: string;
    installed_at: string;
  };
};
export type ExpertExportOptions = { creator?: string; license?: string | null };
export type ExpertExportReview = {
  files: ExpertFile[];
  review_token: string;
  attribution: { creator: string | null; license: string | null; can_edit_creator: boolean; can_edit_license: boolean };
  notice?: string;
  findings?: ExpertFinding[];
};
export type ExpertFileVersion = { commit: string; date: string };

function expertPagePath(id: string, action: string) {
  return `/experts/pages/${encodeURIComponent(id)}/${action}`;
}

async function callExpert(path: string, method: string, body?: object, signal?: AbortSignal, headers?: Record<string, string>): Promise<Response> {
  const response = await authenticatedFetch(GATEWAY_BASE_URL + path, {
    method,
    signal,
    ...(body ? { headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) } : {}),
  });
  if (!response.ok) {
    const failure = await response.json().catch(() => null) as { error?: string; code?: string; findings?: ExpertFinding[] } | null;
    if (failure?.findings?.length) throw new ExpertReviewError(failure.error ?? "Review this Expert file.", response.status, failure.findings);
    throw new GatewayError(failure?.error || "BrainDrive couldn't complete that Expert action.", response.status, failure?.code);
  }
  return response;
}

export async function openBlankExpertPage(): Promise<{ id: string }> {
  return (await callExpert("/experts/pages", "POST")).json();
}

export async function reviewExpertCreation(pageId: string, draft: ExpertDraft): Promise<ExpertDraftReview & { review_token: string }> {
  return (await callExpert(expertPagePath(pageId, "create-review"), "POST", draft)).json();
}

export async function createExpert(pageId: string, draft: ExpertDraft, reviewToken: string): Promise<void> {
  await callExpert(expertPagePath(pageId, "create"), "POST", { ...draft, review_token: reviewToken }, undefined, clientTimeZoneHeaders());
}

export async function readExpertFile(file: File): Promise<string> {
  if (file.size > 6 * 1024 * 1024) {
    throw new Error("Choose an Expert ZIP file under 6 MiB.");
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 1024) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 1024));
  }
  return btoa(binary);
}

export async function reviewExpertInstall(pageId: string, archive: string, source: InstallSource): Promise<ExpertInstallReview> {
  return (await callExpert(expertPagePath(pageId, "install-review"), "POST", { archive, source })).json();
}

export async function installExpert(pageId: string, archive: string, source: InstallSource, reviewToken: string): Promise<void> {
  await callExpert(expertPagePath(pageId, "install"), "POST", { archive, source, review_token: reviewToken });
}

export async function getExpertSettings(pageId: string): Promise<ExpertSettings> {
  return (await callExpert(expertPagePath(pageId, "settings"), "GET")).json();
}

export async function reviewExpertInstructionEdit(pageId: string, file: ExpertFile, revision: string): Promise<{ review_token: string; findings?: ExpertFinding[] }> {
  return (await callExpert(expertPagePath(pageId, "instruction-review"), "POST", { ...file, instructions_revision: revision })).json();
}

export async function saveExpertFile(pageId: string, file: ExpertFile, reviewToken?: string, personalReviewed?: boolean): Promise<void> {
  await callExpert(expertPagePath(pageId, "file"), "PUT", { ...file, review_token: reviewToken, personal_reviewed: personalReviewed });
}

export async function addExpertSkill(pageId: string, draft: ExpertDraft, packageRevision: string, personalReviewed?: boolean): Promise<ExpertFile> {
  return (await callExpert(expertPagePath(pageId, "skills"), "POST", { ...draft, package_revision: packageRevision, personal_reviewed: personalReviewed })).json();
}

export async function removeExpertSkill(pageId: string, name: string, packageRevision: string): Promise<void> {
  await callExpert(expertPagePath(pageId, "skills"), "DELETE", { name, package_revision: packageRevision });
}

export async function createExpertWorkFile(pageId: string, name: string, content: string): Promise<ProjectFile> {
  const response = await callExpert(expertPagePath(pageId, "work-file"), "POST", { name, content });
  const result = await response.json() as { file: ProjectFile };
  return result.file;
}

export async function deleteExpertWorkFile(pageId: string, path: string, revision: string): Promise<void> {
  await callExpert(expertPagePath(pageId, "work-file"), "DELETE", { path, expected_revision: revision });
}

export async function getExpertFileHistory(pageId: string, path: string): Promise<{ versions: ExpertFileVersion[] }> {
  const query = new URLSearchParams({ path });
  return (await callExpert(expertPagePath(pageId, `work-file-history?${query}`), "GET")).json();
}

export async function readExpertFileVersion(pageId: string, path: string, version: string): Promise<{ content: string }> {
  const query = new URLSearchParams({ path, version });
  return (await callExpert(expertPagePath(pageId, `work-file-history?${query}`), "GET")).json();
}

export async function copyExpertWorkFile(pageId: string, file: ExpertFile): Promise<void> {
  await callExpert(expertPagePath(pageId, "copy-reference"), "POST", file);
}

export async function reviewExpertExport(pageId: string, options?: ExpertExportOptions, signal?: AbortSignal): Promise<ExpertExportReview> {
  return (await callExpert(expertPagePath(pageId, "export-review"), "POST", options, signal)).json();
}

export async function downloadExpertExport(pageId: string, reviewToken: string, options: ExpertExportOptions): Promise<void> {
  const response = await callExpert(expertPagePath(pageId, "export"), "POST", { ...options, review_token: reviewToken });
  const url = URL.createObjectURL(await response.blob());
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = response.headers.get("content-disposition")?.match(/filename="([^"]+)"/u)?.[1] ?? "expert.zip";
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
