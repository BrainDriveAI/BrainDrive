import { lstat, readFile, realpath } from "node:fs/promises";
import path from "node:path";

export const PAGE_JOURNAL_ANCHOR = "<!-- New entries go directly below this line, newest first. Keep this line in place. -->";
const heading = /^## \d{4}-\d{2}-\d{2}\b[^\r\n]*/gmu;
const anchor = /^<!-- New entries go directly below this line, newest first[^\r\n]*Keep this line in place\. -->/gmu;
const entryField = /^- Entry:[\t ]*(?:\S|\r?\n[\t ]+\S)/mu;

function historyStartsAtAnchor(content: string, anchors: RegExpMatchArray[], entries: RegExpMatchArray[]): boolean {
  if (anchors.length !== 1) return false;
  const marker = anchors[0];
  const end = marker.index! + marker[0].length;
  const first = entries[0]?.index ?? content.length;
  return first >= end && !content.slice(end, first).trim();
}

type JournalState = { status: "ok" | "needs_repair"; content: string; bytes: Buffer } | { status: "missing" | "unreadable" };

export async function readPageJournal(file: string): Promise<JournalState> {
  try {
    const details = await lstat(file);
    if (!details.isFile() || details.nlink !== 1 || await realpath(file) !== path.resolve(file)) {
      return { status: "unreadable" } as const;
    }
    const bytes = await readFile(file);
    const content = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    if (content.includes("\0")) return { status: "unreadable" } as const;
    const entries = [...content.matchAll(heading)];
    const anchors = [...content.matchAll(anchor)];
    const valid = historyStartsAtAnchor(content, anchors, entries)
      && entries.every((entry, index) => entryField.test(content.slice(entry.index, entries[index + 1]?.index)));
    return { status: !content.trim() || valid ? "ok" : "needs_repair", content, bytes } as const;
  } catch (error) {
    return { status: (error as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "unreadable" } as const;
  }
}

export function restoreJournalAnchor(content: string): string {
  const anchors = [...content.matchAll(anchor)];
  const entries = [...content.matchAll(heading)];
  if (historyStartsAtAnchor(content, anchors, entries)) return content;
  const withoutAnchor = content.replace(anchor, "");
  const position = [...withoutAnchor.matchAll(heading)][0]?.index ?? withoutAnchor.length;
  const newline = content.includes("\r\n") ? "\r\n" : "\n";
  const before = withoutAnchor.slice(0, position);
  return `${before}${before && !before.endsWith(newline) ? newline : ""}${PAGE_JOURNAL_ANCHOR}${newline}${withoutAnchor.slice(position)}`;
}

export function repairReadableJournal(content: string): string {
  const anchored = restoreJournalAnchor(content);
  const entries = [...anchored.matchAll(heading)];
  const newline = content.includes("\r\n") ? "\r\n" : "\n";
  let repaired = anchored;
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index];
    const start = entry.index + entry[0].length;
    const end = entries[index + 1]?.index ?? anchored.length;
    if (entryField.test(anchored.slice(start, end))) continue;
    // Keep the original entry body byte-for-byte after the structural marker.
    const marker = `${newline}${newline}- Entry: Original entry text retained below.${newline}`;
    repaired = repaired.slice(0, start) + marker + repaired.slice(start);
  }
  return repaired;
}

export function prependJournalEntry(content: string, entry: string): string {
  const anchored = restoreJournalAnchor(content || "# Your Journal\n\n");
  const newline = anchored.includes("\r\n") ? "\r\n" : "\n";
  return anchored.replace(anchor, (line) => `${line}${newline}${newline}${entry.replace(/\n/g, newline).trimEnd()}${newline}`);
}

export function correctJournalEntry(content: string, marker: string, find: string, replace: string): string | null {
  const headings = [...content.matchAll(heading)];
  const matches = headings.flatMap((entry, index) => {
    const start = entry.index + entry[0].length;
    const end = headings[index + 1]?.index ?? content.length;
    return content.slice(entry.index, end).includes(marker) ? [{ start, end }] : [];
  });
  if (matches.length !== 1 || find === replace) return null;
  const { start, end } = matches[0];
  const original = content.slice(start, end);
  if (!original.includes(find)) return null;
  const corrected = original.replaceAll(find, () => replace);
  if (!entryField.test(corrected)) return null;
  return content.slice(0, start) + corrected + content.slice(end);
}
