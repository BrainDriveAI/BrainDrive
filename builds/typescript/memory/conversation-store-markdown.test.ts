import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { MarkdownConversationStore } from "./conversation-store-markdown.js";

it("preserves page ownership across conversation writes and reopening old transcripts", () => {
  const root = mkdtempSync(join(tmpdir(), "braindrive-conversation-scope-"));
  try {
    const store = new MarkdownConversationStore(root);
    const message = { id: "original-message", role: "user" as const, content: "Keep this exact text.\n",
      timestamp: "2026-11-30T00:00:00.000Z" };
    store.createConversation("old-conversation", message);
    store.createConversation("new-conversation", message, "fitness");
    expect(store.getConversationPage("missing-conversation")).toBeNull();
    expect(store.getConversationPage("old-conversation")).toBeUndefined();
    store.rememberConversationPage("old-conversation", "career");
    store.rememberConversationPage("old-conversation", "finance");
    store.appendMessage("new-conversation", { ...message, id: "second-message", role: "assistant" }, "finance");
    store.setConversationSkills("new-conversation", ["fixture-skill"]);

    const reopened = new MarkdownConversationStore(root);
    expect(reopened.getConversationPage("new-conversation")).toBe("fitness");
    expect(reopened.getConversationPage("old-conversation")).toBe("career");
    expect(reopened.getConversation("old-conversation")?.messages).toEqual([message]);
    expect(reopened.getConversation("new-conversation")?.messages[0]).toEqual(message);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
