import { lstat, readFile, realpath } from "node:fs/promises";
import path from "node:path";

export const PAGE_JOURNAL_ANCHOR = "<!-- New entries go directly below this line, newest first. Keep this line in place. -->";
export const STARTING_SNAPSHOT_EDIT_MESSAGE = "Keep the starting snapshot as recorded. Add a separate dated Journal entry for the correction or change.";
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

function startingSnapshots(content: string): string[] {
  const headings = [...content.matchAll(heading)];
  return headings.flatMap((entry, index) => entry[0].trimEnd().endsWith(" - Starting snapshot")
    ? [content.slice(entry.index, headings[index + 1]?.index).trimEnd()]
    : []);
}

export function preservesStartingSnapshots(before: string, after: string): boolean {
  const original = startingSnapshots(before);
  if (original.length === 0) return true;
  const updated = startingSnapshots(after);
  return original.length === updated.length && original.every((entry, index) => entry === updated[index]);
}

const JOURNAL_PAGE_BYTES = 6_000;

export type JournalPageOptions = {
  recent_entries?: number;
  entry_offset?: number;
  text_offset?: number;
};

export function readJournalPage(content: string, options: JournalPageOptions) {
  const recentEntries = options.recent_entries ?? 5;
  const entryOffset = options.entry_offset ?? 0;
  const textOffset = options.text_offset ?? 0;
  const entries = [...content.matchAll(heading)];
  const selectedStart = entryOffset === 0 ? 0 : (entries[entryOffset]?.index ?? content.length);
  const entryEnd = entryOffset + recentEntries;
  const entryEndIndex = entries[entryEnd]?.index ?? content.length;
  const start = Math.min(entryEndIndex, selectedStart + textOffset);
  let end = start;
  let bytes = 0;
  for (const character of content.slice(start, entryEndIndex)) {
    bytes += Buffer.byteLength(character, "utf8");
    if (bytes > JOURNAL_PAGE_BYTES) break;
    end += character.length;
  }
  if (end < entryEndIndex) {
    const newline = content.lastIndexOf("\n", end - 1) + 1;
    if (newline - start > (end - start) / 2) end = newline;
  }
  const nextPage = end < entryEndIndex
    ? { recent_entries: recentEntries, entry_offset: entryOffset, text_offset: end - selectedStart }
    : entryEnd < entries.length
      ? { recent_entries: recentEntries, entry_offset: entryEnd }
      : undefined;
  return {
    content: content.slice(start, end),
    older_entries_omitted: entryEnd < entries.length,
    ...(nextPage ? { next_page: nextPage } : {}),
  };
}

function findJournalEntry(content: string, marker: string): { start: number; end: number } | null {
  const headings = [...content.matchAll(heading)];
  const matches = headings.flatMap((entry, index) => {
    const start = entry.index + entry[0].length;
    const end = headings[index + 1]?.index ?? content.length;
    return content.slice(entry.index, end).includes(marker) ? [{ start, end }] : [];
  });
  return matches.length === 1 ? matches[0] : null;
}

export function extendJournalEntry(content: string, marker: string, addition: string): string | null {
  const entry = findJournalEntry(content, marker);
  if (!entry) return null;
  const original = content.slice(entry.start, entry.end);
  const newline = original.includes("\r\n") ? "\r\n" : "\n";
  const paragraph = `${newline}${newline}  ${addition.replace(/\n/g, newline)}`;
  const body = original.trimEnd();
  if (body.endsWith(paragraph)) return content;
  const end = entry.start + body.length;
  return content.slice(0, end) + paragraph + content.slice(end);
}

export function correctJournalEntry(content: string, marker: string, find: string, replace: string): string | null {
  const entry = findJournalEntry(content, marker);
  if (!entry || find === replace) return null;
  const { start, end } = entry;
  const original = content.slice(start, end);
  if (!original.includes(find)) return null;
  const corrected = original.replaceAll(find, () => replace);
  if (!entryField.test(corrected)) return null;
  return content.slice(0, start) + corrected + content.slice(end);
}
