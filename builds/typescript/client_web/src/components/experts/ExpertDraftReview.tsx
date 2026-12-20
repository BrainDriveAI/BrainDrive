import type { ExpertDraft, ExpertDraftReview, ExpertFile, ExpertFinding } from "@/api/expert-adapter";

const skillFilePath = /^skills\/[^/]+\/SKILL\.md$/u;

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

export function parseLegacyExpertDraft(summary: string): ExpertDraft | null {
  const text = summary.replace(/\r\n/gu, "\n");
  const header = /^([^\n]+)\n\n([\s\S]+?)\n\nShared instructions: ([\s\S]+)$/u.exec(text);
  if (!header) return null;
  const [, name = "", description = "", content = ""] = header;
  const work = /\n\nYour Goals: ([^\n]+)\n\nYour Plan: ([^\n]+)\n\nYour Journal: ([^\n]+)$/u.exec(content);
  if (!work) return null;
  const [instructions = "", ...sections] = content.slice(0, work.index).split(/\n\n(?=Skill: [^\n]+\nWhen to use: )/u);
  if (!name.trim() || !description.trim() || !instructions.trim()) return null;

  const skills: NonNullable<ExpertDraft["skills"]> = [];
  for (const section of sections) {
    const skill = /^Skill: ([^\n]+)\nWhen to use: ([\s\S]+?)\nSteps: ([\s\S]+)$/u.exec(section);
    if (!skill) return null;
    skills.push({ name: skill[1]!, description: skill[2]!, instructions: skill[3]! });
  }
  return { name, description, instructions, skills, work: { goal: work[1], first_step: work[2], journal: work[3] } };
}

// Older structured reviews contain the exact generated files but lack the
// editor fields. Only reconstruct files the creation form knows how to save.
export function editableExpertDraft(review: ExpertDraftReview): ExpertDraft | null {
  if (review.editable) return review.editable;
  const primary = review.files.find((file) => file.path === review.instructions_path);
  if (!primary || !skillFilePath.test(primary.path)) return null;
  const skill = (file: ExpertFile) => {
    const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/u.exec(file.content);
    if (!match) return null;
    const descriptionLine = /^description: (.*)$/mu.exec(match[1]!)?.[1];
    let description = "";
    if (descriptionLine) {
      try {
        const value: unknown = JSON.parse(descriptionLine);
        if (typeof value === "string") description = value;
      } catch { return null; }
    }
    const name = file.path.split("/")[1]?.replace(/-/gu, " ").replace(/^./u, (letter) => letter.toUpperCase());
    return name ? { name, description, instructions: match[2]!.trim() } : null;
  };
  const main = skill(primary);
  if (!main) return null;

  const root = primary.path.slice(0, -"SKILL.md".length);
  const skills: NonNullable<ExpertDraft["skills"]> = [];
  const templates: NonNullable<ExpertDraft["templates"]> = [];
  const references: NonNullable<ExpertDraft["references"]> = [];
  for (const file of review.files) {
    if (file === primary || file.path === "plugin.json") continue;
    if (skillFilePath.test(file.path)) {
      const additional = skill(file);
      if (!additional) return null;
      skills.push(additional);
    } else {
      if (!file.path.startsWith(root)) return null;
      const document = /^(assets|references)\/([^/]+\.md)$/u.exec(file.path.slice(root.length));
      if (!document) return null;
      const documents = document[1] === "assets" ? templates : references;
      documents.push({ name: document[2]!, content: file.content });
    }
  }
  return { ...main, name: review.name, skills, templates, references, work: review.work,
    first_task: review.first_task, opening_question: review.opening_question };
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

export function ExpertDraftExample({ firstTask }: { firstTask: ExpertDraftReview["first_task"] }) {
  if (!firstTask) return null;
  return <section aria-label="Try this after saving" className="space-y-2 rounded-lg border border-bd-border bg-bd-bg-primary p-3">
    <h4 className="font-semibold text-bd-text-heading">Try this after saving</h4>
    <dl className="space-y-2">
      <div><dt className="font-semibold">Example message</dt>
        <dd className="whitespace-pre-wrap break-words text-bd-text-secondary">{firstTask.message}</dd></div>
      <div><dt className="font-semibold">What you should get</dt>
        <dd className="whitespace-pre-wrap break-words text-bd-text-secondary">{firstTask.expected}</dd></div>
    </dl>
  </section>;
}

export function ExpertDraftSkillSummary({ count }: { count: number }) {
  return <p className="text-sm text-bd-text-secondary">{count
    ? `${count} ${count === 1 ? "skill" : "skills"} included.`
    : "This Expert can work from its instructions alone. After saving, you can add a skill in Page Settings."}</p>;
}

export function ExpertDraftReviewContent({ review }: { review: ExpertDraftReview }) {
  const { name, files, work, findings } = review;
  const skillCount = review.editable?.skills?.length
    ?? files.filter(({ path }) => path !== review.instructions_path && skillFilePath.test(path)).length;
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
    <ExpertDraftExample firstTask={review.first_task} />
    <section aria-label="What you can share" className="space-y-3">
      <h4 className="font-semibold text-bd-text-heading">What you can share</h4>
      <p className="text-bd-text-secondary">These files go with the Expert when you share it.</p>
      {review.opening_question && <dl>
        <dt className="font-semibold">First question</dt>
        <dd className="break-words">{review.opening_question}</dd>
      </dl>}
      <ExpertDraftSkillSummary count={skillCount} />
      {orderedFiles.map((file) => {
        const parts = file.path.split("/");
        const label = file.path === review.instructions_path ? "Instructions"
          : parts.at(-1) === "SKILL.md" ? (parts[1] ?? "").replace(/-/gu, " ").replace(/^./u, (letter) => letter.toUpperCase())
            : parts.at(-2) === "assets" ? `Template · ${parts.at(-1)}`
              : parts.at(-2) === "references" ? `Reference · ${parts.at(-1)}` : "Package details";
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
