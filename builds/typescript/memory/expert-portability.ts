import { ExpertPackageError, type ExpertFile } from "./expert-package.js";

export type ExpertFinding = { path: string; line: number; severity: "block" | "review"; message: string; secret?: true };

type FindingRule = {
  pattern: RegExp;
  severity: ExpertFinding["severity"];
  message: string;
};

const credential: FindingRule = {
  pattern: /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----|\b(?:sk-(?:proj-|or-v1-|ant-)?[a-z0-9_-]{16,}|(?:gh[pousr]_|github_pat_|xox[baprs]-)[a-z0-9_-]{12,}|(?:AKIA|ASIA)[A-Z0-9]{16}|AIza[a-z0-9_-]{30,})\b|\b(?:api[_ -]?key|access[_ -]?token|client[_ -]?secret|password)\s*["']?\s*(?:=|:)\s*["'`]?(?!example\b|placeholder\b|redacted\b|your[_-]|replace[_-])[^\s"'`<>{}\[\],]{8,}|\bBearer\s+[a-z0-9._~+/-]{16,}/iu,
  severity: "block",
  message: "Remove the possible credential and use a blank placeholder.",
};

const rules: ReadonlyArray<FindingRule> = [
  {
    pattern: /\[Possible credential hidden\]/u,
    severity: "block",
    message: "Replace the hidden credential with a blank reusable field.",
  },
  {
    pattern: /\b(?:memory_[a-z][a-z_]+|calculate_(?:remaining|total)_amount|tool_discover|expert_(?:save_draft|change_instructions))\b/iu,
    severity: "block",
    message: "Describe what the Expert should save, retrieve, or calculate and let the host choose the tool.",
  },
  {
    pattern: /(?:^|[\s("`'=])(?:file:\/{2}|~[\\/]|\/(?:home|Users|mnt|workspace|root|app|tmp|var)\/|[a-z]:[\\/]|\\\\[^\s\\]+\\|(?:your-memory|documents|plugins|starter|me)[\\/](?=[^\s])|(?:AGENT(?:-user)?\.md)\b)/iu,
    severity: "block",
    message: "Replace the workspace path with the name or purpose of the file.",
  },
  {
    pattern: /\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b|(?:\+\d{1,3}[ .-]?)?(?:\(\d{3}\)|\b\d{3})[ .-]\d{3}[ .-]\d{4}\b|\b\d{3}-\d{2}-\d{4}\b|\b(?:private note|personal note|home address|account number|date of birth|medical (?:note|diagnosis))\s*["']?\s*[:=]\s*["']?(?!\s*[[<{_])\S/iu,
    severity: "review",
    message: "Check whether this is personal information. Use a blank field or keep it in Your Files if it should stay private.",
  },
];

export function inspectExpertFiles(files: readonly ExpertFile[]): ExpertFinding[] {
  return files.flatMap((file) => {
    const findings: ExpertFinding[] = [];
    let inKey = false;
    for (const [index, text] of file.content.split(/\r?\n/u).entries()) {
      const line = index + 1;
      if (text.includes("PRIVATE KEY-----") && text.includes("BEGIN")) inKey = true;
      if (inKey || credential.pattern.test(text)) {
        findings.push({ path: file.path, line, severity: credential.severity, message: credential.message, secret: true });
        if (text.includes("PRIVATE KEY-----") && text.includes("END")) inKey = false;
        continue;
      }
      for (const rule of rules) {
        if (rule.pattern.test(text)) findings.push({ path: file.path, line, severity: rule.severity, message: rule.message });
      }
    }
    return findings;
  });
}

export function redactExpertReviewFiles(files: readonly ExpertFile[], findings: readonly ExpertFinding[]): ExpertFile[] {
  return files.map((file) => {
    const hidden = new Set(findings.filter((finding) => finding.secret && finding.path === file.path).map((finding) => finding.line));
    return hidden.size ? {
      ...file, content: file.content.split(/\r?\n/u).map((line, index) => hidden.has(index + 1) ? "[Possible credential hidden]" : line).join("\n"),
    } : file;
  });
}

export class ExpertPortabilityError extends ExpertPackageError {
  constructor(readonly findings: ExpertFinding[]) {
    const first = findings[0]!;
    super(`${first.path}, line ${first.line}. ${first.message}`);
  }
}

export function requirePortableExpertFiles(files: readonly ExpertFile[], personalReviewed = false): void {
  const findings = inspectExpertFiles(files);
  const unresolved = findings.filter((finding) => finding.severity === "block" || !personalReviewed);
  if (unresolved.length) throw new ExpertPortabilityError(unresolved);
}
