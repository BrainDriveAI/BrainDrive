import path from "node:path";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";

import type {
  ConversationDetail,
  ConversationMessage,
  ConversationRecord,
  ConversationReview,
  ConversationTurnFailure,
} from "../contracts.js";
import type {
  ConversationListResult,
  ConversationRepository,
} from "./conversation-repository.js";

type ConversationFrontmatter = {
  id: string;
  title: string | null;
  created_at: string;
  updated_at: string;
  message_count: number;
  active_skill_ids: string[];
  page_id?: string;
  reviews?: ConversationReview[];
  turn_failures?: ConversationTurnFailure[];
};

type ConversationDocument = {
  frontmatter: ConversationFrontmatter;
  messages: ConversationMessage[];
};

type ConversationIndex = {
  conversations: ConversationRecord[];
};

const INDEX_FILE_NAME = "index.json";

export class MarkdownConversationStore implements ConversationRepository {
  private readonly conversationsDir: string;

  private readonly indexPath: string;

  constructor(memoryRoot: string) {
    this.conversationsDir = path.join(memoryRoot, "conversations");
    this.indexPath = path.join(this.conversationsDir, INDEX_FILE_NAME);
    mkdirSync(this.conversationsDir, { recursive: true });
    this.ensureIndex();
  }

  createConversation(id: string, initialMessage: ConversationMessage, pageId?: string): string {
    const now = initialMessage.timestamp;
    const record: ConversationRecord = {
      id,
      title: deriveTitle(initialMessage.content),
      created_at: now,
      updated_at: now,
      message_count: 1,
    };

    const filePath = this.conversationPath(id);
    if (existsSync(filePath)) {
      throw new Error(`Conversation already exists: ${id}`);
    }

    const document = renderConversationDocument({
      frontmatter: toFrontmatter(record, [], pageId),
      messages: [initialMessage],
    });

    writeFileAtomic(filePath, document);
    this.upsertIndexRecord(record);
    return id;
  }

  appendMessage(conversationId: string, message: ConversationMessage, pageId?: string): void {
    const filePath = this.conversationPath(conversationId);
    if (!existsSync(filePath)) {
      throw new Error("Conversation not found");
    }

    const raw = readFileSync(filePath, "utf8");
    const parsed = parseConversationDocument(raw);

    const updatedRecord: ConversationRecord = {
      id: parsed.frontmatter.id,
      title: parsed.frontmatter.title,
      created_at: parsed.frontmatter.created_at,
      updated_at: message.timestamp,
      message_count: parsed.messages.length + 1,
    };

    const updatedDocument = renderConversationDocument({
      frontmatter: {
        ...parsed.frontmatter,
        ...updatedRecord,
        page_id: parsed.frontmatter.page_id ?? pageId,
      },
      messages: [...parsed.messages, message],
    });

    writeFileAtomic(filePath, updatedDocument);
    this.upsertIndexRecord(updatedRecord);
  }

  listConversations(limit = 50, offset = 0): ConversationListResult {
    const safeLimit = normalizeLimit(limit);
    const safeOffset = normalizeOffset(offset);
    const index = this.readIndexWithFallback();
    const sorted = [...index.conversations].sort((left, right) =>
      right.updated_at.localeCompare(left.updated_at)
    );

    return {
      conversations: sorted.slice(safeOffset, safeOffset + safeLimit),
      total: sorted.length,
      limit: safeLimit,
      offset: safeOffset,
    };
  }

  getConversation(conversationId: string): ConversationDetail | null {
    const filePath = this.conversationPath(conversationId);
    if (!existsSync(filePath)) {
      return null;
    }

    const raw = readFileSync(filePath, "utf8");
    const parsed = parseConversationDocument(raw);

    return {
      id: parsed.frontmatter.id,
      title: parsed.frontmatter.title,
      created_at: parsed.frontmatter.created_at,
      updated_at: parsed.frontmatter.updated_at,
      messages: parsed.messages,
      ...(parsed.frontmatter.reviews ? { reviews: parsed.frontmatter.reviews } : {}),
      ...(parsed.frontmatter.turn_failures ? { turn_failures: parsed.frontmatter.turn_failures } : {}),
    };
  }

  saveConversationFailure(conversationId: string, failure: ConversationTurnFailure, replaces?: string): void {
    const filePath = this.conversationPath(conversationId);
    const document = parseConversationDocument(readFileSync(filePath, "utf8"));
    const failures = (document.frontmatter.turn_failures ?? []).filter((entry) => entry.id !== failure.id && entry.id !== replaces);
    document.frontmatter.turn_failures = [...failures, failure];
    writeFileAtomic(filePath, renderConversationDocument(document));
  }

  clearConversationFailure(conversationId: string, failureId: string): void {
    const filePath = this.conversationPath(conversationId);
    const document = parseConversationDocument(readFileSync(filePath, "utf8"));
    document.frontmatter.turn_failures = document.frontmatter.turn_failures?.filter((entry) => entry.id !== failureId);
    writeFileAtomic(filePath, renderConversationDocument(document));
  }

  saveConversationReview(conversationId: string, review: ConversationReview): void {
    const filePath = this.conversationPath(conversationId);
    const document = parseConversationDocument(readFileSync(filePath, "utf8"));
    const reviews = document.frontmatter.reviews ?? [];
    if (reviews.some((entry) => entry.request_id === review.request_id)) return;

    document.frontmatter.reviews = [...reviews, review];
    writeFileAtomic(filePath, renderConversationDocument(document));
  }

  getConversationSkills(conversationId: string): string[] | null {
    const filePath = this.conversationPath(conversationId);
    if (!existsSync(filePath)) {
      return null;
    }

    const raw = readFileSync(filePath, "utf8");
    const parsed = parseConversationDocument(raw);
    return [...parsed.frontmatter.active_skill_ids];
  }

  getConversationPage(conversationId: string): string | null | undefined {
    const filePath = this.conversationPath(conversationId);
    if (!existsSync(filePath)) return null;
    return parseConversationDocument(readFileSync(filePath, "utf8")).frontmatter.page_id;
  }

  rememberConversationPage(conversationId: string, pageId: string): void {
    const filePath = this.conversationPath(conversationId);
    if (!existsSync(filePath)) return;
    const document = parseConversationDocument(readFileSync(filePath, "utf8"));
    if (document.frontmatter.page_id === undefined) {
      document.frontmatter.page_id = pageId;
      writeFileAtomic(filePath, renderConversationDocument(document));
    }
  }

  setConversationSkills(conversationId: string, skillIds: string[]): boolean {
    const filePath = this.conversationPath(conversationId);
    if (!existsSync(filePath)) {
      return false;
    }

    const raw = readFileSync(filePath, "utf8");
    const parsed = parseConversationDocument(raw);
    const deduped = dedupeStringArray(skillIds);
    const now = new Date().toISOString();
    const updatedRecord: ConversationRecord = {
      id: parsed.frontmatter.id,
      title: parsed.frontmatter.title,
      created_at: parsed.frontmatter.created_at,
      updated_at: now,
      message_count: parsed.messages.length,
    };

    const updatedDocument = renderConversationDocument({
      frontmatter: { ...parsed.frontmatter, ...updatedRecord, active_skill_ids: deduped },
      messages: parsed.messages,
    });
    writeFileAtomic(filePath, updatedDocument);
    this.upsertIndexRecord(updatedRecord);
    return true;
  }

  private ensureIndex(): void {
    if (!existsSync(this.indexPath)) {
      this.writeIndex({
        conversations: [],
      });
      return;
    }

    try {
      this.readIndex();
    } catch {
      this.rebuildIndexFromFiles();
    }
  }

  private conversationPath(conversationId: string): string {
    return path.join(this.conversationsDir, `${conversationId}.md`);
  }

  private readIndex(): ConversationIndex {
    const raw = readFileSync(this.indexPath, "utf8");
    const parsed = JSON.parse(raw) as { conversations?: unknown };
    if (!Array.isArray(parsed.conversations)) {
      throw new Error("Invalid conversation index");
    }

    return {
      conversations: parsed.conversations.map((record) => parseConversationRecord(record)),
    };
  }

  private writeIndex(index: ConversationIndex): void {
    const normalized: ConversationIndex = {
      conversations: [...index.conversations].sort((left, right) =>
        right.updated_at.localeCompare(left.updated_at)
      ),
    };
    writeFileAtomic(this.indexPath, `${JSON.stringify(normalized, null, 2)}\n`);
  }

  private readIndexWithFallback(): ConversationIndex {
    try {
      return this.readIndex();
    } catch {
      return this.rebuildIndexFromFiles();
    }
  }

  private rebuildIndexFromFiles(): ConversationIndex {
    const records: ConversationRecord[] = [];
    const entries = readdirSync(this.conversationsDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".md")) {
        continue;
      }

      const filePath = path.join(this.conversationsDir, entry.name);
      const raw = readFileSync(filePath, "utf8");
      try {
        const parsed = parseConversationDocument(raw);
        records.push({
          id: parsed.frontmatter.id,
          title: parsed.frontmatter.title,
          created_at: parsed.frontmatter.created_at,
          updated_at: parsed.frontmatter.updated_at,
          message_count: parsed.messages.length,
        });
      } catch {
        // Ignore malformed files to keep listing resilient.
      }
    }

    const index = { conversations: records };
    this.writeIndex(index);
    return index;
  }

  private upsertIndexRecord(record: ConversationRecord): void {
    const index = this.readIndexWithFallback();
    const existingIndex = index.conversations.findIndex((entry) => entry.id === record.id);
    if (existingIndex >= 0) {
      index.conversations[existingIndex] = record;
    } else {
      index.conversations.push(record);
    }

    this.writeIndex(index);
  }
}

function renderConversationDocument(document: ConversationDocument): string {
  const messageBlocks = document.messages.map((message) => renderMessageBlock(message)).join("\n\n");
  if (messageBlocks.length === 0) {
    return `${renderFrontmatter(document.frontmatter)}\n`;
  }

  return `${renderFrontmatter(document.frontmatter)}\n\n${messageBlocks}\n`;
}

function renderFrontmatter(frontmatter: ConversationFrontmatter): string {
  return [
    "---",
    `id: ${JSON.stringify(frontmatter.id)}`,
    `title: ${frontmatter.title === null ? "null" : JSON.stringify(frontmatter.title)}`,
    `created_at: ${JSON.stringify(frontmatter.created_at)}`,
    `updated_at: ${JSON.stringify(frontmatter.updated_at)}`,
    `message_count: ${frontmatter.message_count}`,
    `active_skill_ids: ${JSON.stringify(frontmatter.active_skill_ids)}`,
    ...(frontmatter.page_id === undefined ? [] : [`page_id: ${JSON.stringify(frontmatter.page_id)}`]),
    ...(frontmatter.reviews?.length ? [`reviews: ${JSON.stringify(frontmatter.reviews)}`] : []),
    ...(frontmatter.turn_failures?.length ? [`turn_failures: ${JSON.stringify(frontmatter.turn_failures)}`] : []),
    "---",
  ].join("\n");
}

function renderMessageBlock(message: ConversationMessage): string {
  return [
    `## message ${message.id}`,
    "```json",
    JSON.stringify({
      id: message.id,
      role: message.role,
      timestamp: message.timestamp,
      content: message.content,
      ...(message.expert_opening_question ? { expert_opening_question: message.expert_opening_question } : {}),
    }),
    "```",
  ].join("\n");
}

function parseConversationDocument(markdown: string): ConversationDocument {
  const normalized = markdown.replace(/\r\n/g, "\n");
  const match = normalized.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (!match) {
    throw new Error("Conversation markdown is missing frontmatter");
  }

  const frontmatter = parseFrontmatter(match[1] ?? "");
  const messages = parseMessageBlocks(match[2] ?? "");

  return {
    frontmatter,
    messages,
  };
}

function parseFrontmatter(rawFrontmatter: string): ConversationFrontmatter {
  const values = new Map<string, string>();
  const lines = rawFrontmatter.split("\n");

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.length === 0) {
      continue;
    }

    const separatorIndex = line.indexOf(":");
    if (separatorIndex <= 0) {
      continue;
    }

    const key = line.slice(0, separatorIndex).trim();
    const value = line.slice(separatorIndex + 1).trim();
    values.set(key, value);
  }

  const id = parseStringFrontmatterValue(values.get("id"), "id");
  const title = parseNullableStringFrontmatterValue(values.get("title"), "title");
  const created_at = parseStringFrontmatterValue(values.get("created_at"), "created_at");
  const updated_at = parseStringFrontmatterValue(values.get("updated_at"), "updated_at");
  const message_count = parseNumberFrontmatterValue(values.get("message_count"), "message_count");
  const active_skill_ids = parseArrayOfStringsFrontmatterValue(values.get("active_skill_ids"));
  const rawReviews = parseFrontmatterLiteral(values.get("reviews") ?? "[]");
  const reviews = Array.isArray(rawReviews) ? rawReviews.filter(isConversationReview) : [];
  const rawFailures = parseFrontmatterLiteral(values.get("turn_failures") ?? "[]");
  const turnFailures = Array.isArray(rawFailures) ? rawFailures.filter(isConversationTurnFailure) : [];
  const page_id = values.has("page_id") ? parseStringFrontmatterValue(values.get("page_id"), "page_id") : undefined;

  return {
    id,
    title,
    created_at,
    updated_at,
    message_count,
    active_skill_ids,
    page_id,
    ...(reviews.length ? { reviews } : {}),
    ...(turnFailures.length ? { turn_failures: turnFailures } : {}),
  };
}

function isConversationTurnFailure(value: unknown): value is ConversationTurnFailure {
  return typeof value === "object" && value !== null
    && "id" in value && typeof value.id === "string"
    && "user_message_id" in value && typeof value.user_message_id === "string"
    && "code" in value && ["provider_error", "tool_error", "context_overflow", "context_limit_unknown"].includes(String(value.code))
    && "message" in value && typeof value.message === "string"
    && "retryable" in value && typeof value.retryable === "boolean"
    && (!("reason" in value) || value.reason === "insufficient_credits" || value.reason === "provider_unreachable"
      || value.reason === "page_save")
    && (!("page_save" in value) || isPageSaveCheckpoint(value.page_save));
}

function isPageSaveCheckpoint(value: unknown): boolean {
  return typeof value === "object" && value !== null
    && "page_id" in value && typeof value.page_id === "string"
    && "revision" in value && typeof value.revision === "string" && /^[a-f0-9]{64}$/u.test(value.revision)
    && (!("draft" in value) || typeof value.draft === "string")
    && (!("saved_updates" in value) || (typeof value.saved_updates === "number" && Number.isSafeInteger(value.saved_updates) && value.saved_updates >= 0))
    && (!("amount_lines" in value) || (typeof value.amount_lines === "object" && value.amount_lines !== null
      && Object.entries(value.amount_lines).every(([name, lines]) => (name === "goals" || name === "plan")
        && Array.isArray(lines) && lines.every(line => Number.isSafeInteger(line) && line > 0))))
    && (!("auto_entry_revision" in value) || value.auto_entry_revision === value.revision)
    && (!("journal_saved" in value) || typeof value.journal_saved === "boolean")
    && (!("pending" in value) || (typeof value.pending === "object" && value.pending !== null
      && Object.entries(value.pending).every(([name, draft]) => (name === "goals" || name === "plan") && typeof draft === "string")
      && ("goals" in value.pending || "plan" in value.pending)));
}

function isConversationReview(value: unknown): value is ConversationReview {
  return typeof value === "object" && value !== null
    && "request_id" in value && typeof value.request_id === "string"
    && "tool_name" in value && typeof value.tool_name === "string"
    && "tool_call_id" in value && typeof value.tool_call_id === "string"
    && "decision" in value && ["approved", "denied", "cancelled", "expired"].includes(String(value.decision))
    && "decided_at" in value && typeof value.decided_at === "string";
}

function parseMessageBlocks(markdownBody: string): ConversationMessage[] {
  const messages: ConversationMessage[] = [];
  const pattern = /^## message [^\n]+\n```json\n([\s\S]*?)\n```\n?/gm;
  let match: RegExpExecArray | null = pattern.exec(markdownBody);

  while (match) {
    const payload = JSON.parse(match[1] ?? "null");
    messages.push(parseConversationMessage(payload));
    match = pattern.exec(markdownBody);
  }

  return messages;
}

function parseConversationMessage(payload: unknown): ConversationMessage {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new Error("Invalid conversation message payload");
  }

  const record = payload as Record<string, unknown>;
  const id = record.id;
  const role = record.role;
  const content = record.content;
  const timestamp = record.timestamp;
  const openingQuestion = record.expert_opening_question;

  if (typeof id !== "string") {
    throw new Error("Invalid conversation message id");
  }

  if (role !== "system" && role !== "user" && role !== "assistant" && role !== "tool") {
    throw new Error("Invalid conversation message role");
  }

  if (typeof content !== "string") {
    throw new Error("Invalid conversation message content");
  }

  if (typeof timestamp !== "string") {
    throw new Error("Invalid conversation message timestamp");
  }

  return {
    id,
    role,
    content,
    timestamp,
    ...(role === "user" && typeof openingQuestion === "string" && openingQuestion.length <= 240 && openingQuestion.trim()
      ? { expert_opening_question: openingQuestion } : {}),
  };
}

function parseConversationRecord(record: unknown): ConversationRecord {
  if (!record || typeof record !== "object" || Array.isArray(record)) {
    throw new Error("Invalid conversation index record");
  }

  const value = record as Record<string, unknown>;
  const id = value.id;
  const title = value.title;
  const created_at = value.created_at;
  const updated_at = value.updated_at;
  const message_count = value.message_count;

  if (typeof id !== "string") {
    throw new Error("Invalid conversation id");
  }

  if (title !== null && typeof title !== "string") {
    throw new Error("Invalid conversation title");
  }

  if (typeof created_at !== "string" || typeof updated_at !== "string") {
    throw new Error("Invalid conversation timestamps");
  }

  if (typeof message_count !== "number" || !Number.isFinite(message_count)) {
    throw new Error("Invalid conversation message_count");
  }

  return {
    id,
    title,
    created_at,
    updated_at,
    message_count: Math.max(0, Math.floor(message_count)),
  };
}

function parseStringFrontmatterValue(value: string | undefined, key: string): string {
  if (!value) {
    throw new Error(`Missing frontmatter value: ${key}`);
  }

  const parsed = parseFrontmatterLiteral(value);
  if (typeof parsed !== "string") {
    throw new Error(`Invalid frontmatter value: ${key}`);
  }

  return parsed;
}

function parseNullableStringFrontmatterValue(value: string | undefined, key: string): string | null {
  if (!value) {
    throw new Error(`Missing frontmatter value: ${key}`);
  }

  const parsed = parseFrontmatterLiteral(value);
  if (parsed === null) {
    return null;
  }

  if (typeof parsed !== "string") {
    throw new Error(`Invalid frontmatter value: ${key}`);
  }

  return parsed;
}

function parseNumberFrontmatterValue(value: string | undefined, key: string): number {
  if (!value) {
    throw new Error(`Missing frontmatter value: ${key}`);
  }

  const parsed = parseFrontmatterLiteral(value);
  if (typeof parsed !== "number" || !Number.isFinite(parsed)) {
    throw new Error(`Invalid frontmatter value: ${key}`);
  }

  return Math.max(0, Math.floor(parsed));
}

function parseFrontmatterLiteral(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

function parseArrayOfStringsFrontmatterValue(value: string | undefined): string[] {
  if (!value) {
    return [];
  }

  const parsed = parseFrontmatterLiteral(value);
  if (!Array.isArray(parsed)) {
    return [];
  }

  return dedupeStringArray(parsed.filter((entry): entry is string => typeof entry === "string"));
}

function normalizeLimit(limit: number): number {
  if (!Number.isFinite(limit) || limit <= 0) {
    return 50;
  }

  return Math.floor(limit);
}

function normalizeOffset(offset: number): number {
  if (!Number.isFinite(offset) || offset < 0) {
    return 0;
  }

  return Math.floor(offset);
}

function writeFileAtomic(targetPath: string, content: string): void {
  const tempPath = `${targetPath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  writeFileSync(tempPath, content, "utf8");
  renameSync(tempPath, targetPath);
}

function deriveTitle(content: string): string | null {
  const trimmed = content.trim();
  if (trimmed.length === 0) {
    return null;
  }

  return trimmed.length <= 80 ? trimmed : `${trimmed.slice(0, 77)}...`;
}

function toFrontmatter(record: ConversationRecord, activeSkillIds: string[], pageId?: string): ConversationFrontmatter {
  return {
    id: record.id,
    title: record.title,
    created_at: record.created_at,
    updated_at: record.updated_at,
    message_count: record.message_count,
    active_skill_ids: dedupeStringArray(activeSkillIds),
    page_id: pageId,
  };
}

function dedupeStringArray(values: string[]): string[] {
  const seen = new Set<string>();
  const deduped: string[] = [];
  for (const value of values) {
    const normalized = value.trim();
    if (!normalized || seen.has(normalized)) {
      continue;
    }
    seen.add(normalized);
    deduped.push(normalized);
  }
  return deduped;
}
