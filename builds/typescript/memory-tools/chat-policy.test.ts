import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { expect, it } from "vitest";
import { pageWorkTools } from "./file-ops/page-work.js";
import { createChatMemoryGuard, createChatMemorySession } from "./chat-policy.js";

it("reserves steering writes for owner actions while allowing ordinary Memory work and reads", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "bd-chat-memory-policy-"));
  try {
    const guard = createChatMemoryGuard(root);
    for (const file of ["AGENT-user.md", "documents/finance/run-journal.md", "plugins/finance/SKILL.md", "preferences/settings.json", "documents/finance"]) {
      expect(guard("memory_write", { path: file })).toMatchObject({ status: "denied", output: { code: "owner_action_required" } });
      expect(guard("memory_delete", { path: file })).toMatchObject({ status: "denied" });
      expect(guard("memory_read", { path: file })).toBeNull();
    }
    expect(guard("memory_edit", { path: "me/profile.md" })).toBeNull();
    expect(guard("memory_write", { path: "documents/finance/journal.md" })).toBeNull();
    expect(guard("memory_update_page_work", { path: "documents/finance/plan.md" })).toBeNull();
  } finally {
    await rm(root, { recursive: true });
  }
});

it("enforces retry scope in Memory without a Gateway or a model", () => {
  const pageId = "3bb7b2a0-bc09-4cac-8109-898a77f5532d";
  const session = createChatMemorySession(tmpdir(), pageWorkTools(), {
    pageId, userMessageId: "original", persist: () => {}, clear: () => {},
    retry: {
      id: "retry", user_message_id: "original", code: "tool_error", reason: "page_save",
      message: "Unfinished edit", retryable: true,
      page_save: { page_id: pageId, revision: "a".repeat(64), pending: { goals: "Walk a 10K." }, journal_saved: true },
    },
  });
  const update = (name: string) => session.guard("memory_update_page_work", { path: `documents/${pageId}/${name}.md` });
  const blocked = { status: "error", recoverable: true, output: { code: "page_save_scope" } };
  expect(session.guard("memory_append_page_journal", { page_id: pageId })).toMatchObject(blocked);
  expect(update("plan")).toMatchObject(blocked);
  expect(update("goals")).toBeNull();
  expect(session.guard("memory_read_page_journal", { page_id: pageId })).toBeNull();
  expect(session.guard("memory_write", { path: "preferences/default.json" })).toMatchObject({ status: "denied" });
  expect(createChatMemorySession(tmpdir(), pageWorkTools()).guard("memory_append_page_journal", {})).toBeNull();
});
