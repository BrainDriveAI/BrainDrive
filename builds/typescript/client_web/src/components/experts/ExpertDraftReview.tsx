import type { ExpertDraftReview, ExpertFinding } from "@/api/expert-adapter";

// Approval transport carries a generic string. Preserve the legacy presentation
// if a pending review originated on an older BrainDrive version.
export function parseExpertDraftReview(summary: string): ExpertDraftReview | null {
  try {
    const data = JSON.parse(summary);
    if (data?.type === "expert-draft" && typeof data.name === "string"
      && Array.isArray(data.files) && Array.isArray(data.findings)) return data;
  } catch { /* Legacy plain-text approval. */ }
  return null;
}

export function ExpertFindings({ findings, showPath = false }: {
  findings: ExpertFinding[];
  showPath?: boolean;
}) {
  if (!findings.length) return null;
  return <ul aria-label="Content to review" className="space-y-2 rounded-lg border border-bd-amber/50 bg-bd-amber/10 p-3 text-sm">
    {findings.map((finding, index) => <li key={`${finding.path}:${finding.line}:${index}`}>
      <strong>{finding.severity === "block" ? "Change required" : "Check before sharing"}</strong>
      <p className="break-words">{showPath ? `${finding.path}, line ` : "Line "}{finding.line}. {finding.message}</p>
    </li>)}
  </ul>;
}

export function ExpertDraftReviewContent({ review }: { review: ExpertDraftReview }) {
  const { name, files, work, findings } = review;
  const orderedFiles = [
    ...files.filter((file) => file.path === review.instructions_path),
    ...files.filter((file) => file.path !== review.instructions_path && file.path !== "plugin.json"),
    ...files.filter((file) => file.path === "plugin.json"),
  ];
  const privateWork = [
    ["Your Goals", work?.goal], ["Your Plan", work?.first_step], ["Your Journal", work?.journal],
  ].filter((entry) => entry[1]);
  return <div role="region" aria-label="Expert draft" className="space-y-4 text-sm">
    <h3 className="font-heading text-lg font-semibold text-bd-text-heading">{name}</h3>
    {review.first_task ? <section aria-label="Try this after saving" className="space-y-2 rounded-lg border border-bd-border bg-bd-bg-primary p-3">
      <h4 className="font-semibold text-bd-text-heading">Try this after saving</h4>
      <dl className="space-y-2">
        <div><dt className="font-semibold">Example message</dt>
          <dd className="whitespace-pre-wrap break-words text-bd-text-secondary">{review.first_task.message}</dd></div>
        <div><dt className="font-semibold">What you should get</dt>
          <dd className="whitespace-pre-wrap break-words text-bd-text-secondary">{review.first_task.expected}</dd></div>
      </dl>
    </section> : null}
    <section aria-label="What you can share" className="space-y-3">
      <h4 className="font-semibold text-bd-text-heading">What you can share</h4>
      <p className="text-bd-text-secondary">These files go with the Expert when you share it.</p>
      {orderedFiles.map((file) => {
        const parts = file.path.split("/");
        const label = file.path === review.instructions_path ? "Instructions"
          : parts.at(-1) === "SKILL.md" ? (parts[1] ?? "").replace(/-/gu, " ").replace(/^./u, (letter) => letter.toUpperCase())
            : parts.at(-2) === "assets" ? `Template · ${parts.at(-1)}` : "Package details";
        const failed = findings.filter((finding) => finding.path === file.path);
        return <section key={file.path} className="space-y-2 rounded-lg border border-bd-border bg-bd-bg-primary p-3">
          {file.path === "plugin.json" ? <details>
            <summary className="cursor-pointer font-semibold">{label}</summary>
            <pre className="mt-2 whitespace-pre-wrap break-words text-xs">{file.content}</pre>
          </details> : <>
            <h5 className="font-semibold text-bd-text-heading">{label}</h5>
            <p className="break-all text-xs text-bd-text-secondary">{file.path}</p>
            {review.descriptions?.[file.path] ? <p className="text-bd-text-secondary">{review.descriptions[file.path]}</p> : null}
            <p className="whitespace-pre-wrap break-words text-bd-text-primary">
              {failed.length ? file.content : file.content.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/u, "").trim()}
            </p>
          </>}
          <ExpertFindings findings={failed} showPath={file.path === "plugin.json"} />
        </section>;
      })}
    </section>
    <section aria-label="What stays in Your Files" className="space-y-2 rounded-lg border border-bd-border bg-bd-bg-primary p-3">
      <h4 className="font-semibold text-bd-text-heading">What stays in Your Files</h4>
      {privateWork.length ? <>
        <p className="text-bd-text-secondary">Starting work stays on this page when you share the Expert.</p>
        <dl className="space-y-2">{privateWork.map(([label, value]) => <div key={label}>
          <dt className="font-semibold">{label}</dt><dd className="whitespace-pre-wrap break-words">{value}</dd>
        </div>)}</dl>
      </> : <p className="text-bd-text-secondary">No starting work is filled in. You can use Your Files when you need them.</p>}
    </section>
  </div>;
}
