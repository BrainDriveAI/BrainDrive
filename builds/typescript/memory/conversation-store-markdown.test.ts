import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { GatewayConversationService } from "../gateway/conversations.js";
import { MarkdownConversationStore } from "./conversation-store-markdown.js";

it("preserves page ownership across conversation writes and reopening old transcripts", () => {
  const root = mkdtempSync(join(tmpdir(), "braindrive-conversation-scope-"));
  try {
    const store = new MarkdownConversationStore(root);
    const message = { id: "original-message", role: "user" as const, content: "Keep this exact text.\n",
      timestamp: "2026-11-30T00:00:00.000Z" };
    store.createConversation("old-conversation", message);
    const messageWithOpener = { ...message, expert_opening_question: "What would you like to change?" };
    store.createConversation("new-conversation", messageWithOpener, "fitness");
    expect(store.getConversationPage("missing-conversation")).toBeNull();
    expect(store.getConversationPage("old-conversation")).toBeUndefined();
    store.rememberConversationPage("old-conversation", "career");
    store.rememberConversationPage("old-conversation", "finance");
    const review = { request_id: "review-1", tool_name: "expert_change_instructions", tool_call_id: "call-1",
      decision: "cancelled" as const, decided_at: message.timestamp };
    store.saveConversationReview("new-conversation", review);
    store.saveConversationReview("new-conversation", review);
    store.appendMessage("new-conversation", { ...message, id: "second-message", role: "assistant" }, "finance");
    store.setConversationSkills("new-conversation", ["fixture-skill"]);

    const reopened = new MarkdownConversationStore(root);
    expect(reopened.getConversationPage("new-conversation")).toBe("fitness");
    expect(reopened.getConversationPage("old-conversation")).toBe("career");
    expect(reopened.getConversation("old-conversation")?.messages).toEqual([message]);
    expect(reopened.getConversation("new-conversation")?.messages).toEqual([
      messageWithOpener,
      { ...message, id: "second-message", role: "assistant" },
    ]);
    expect(reopened.getConversation("new-conversation")?.reviews).toEqual([review]);
    expect(reopened.getConversation("old-conversation")?.reviews).toBeUndefined();
    const conversation = new GatewayConversationService(reopened);
    expect(conversation.buildConversationMessages("new-conversation", "test instructions")).toEqual([
      { role: "system", content: "test instructions" },
      { role: "user", content: message.content },
      { role: "assistant", content: message.content },
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});


it("reopens a failed owner turn and allows only one retry for that failure", () => {
  const root = mkdtempSync(join(tmpdir(), "braindrive-conversation-retry-"));
  try {
    const store = new MarkdownConversationStore(root);
    const service = new GatewayConversationService(store);
    const message = service.persistUserMessage("finance-thread", { content: "Let's get started" }, "finance", true);
    const failure = { id: "failure-id", user_message_id: message.id, message: "No credits",
      code: "provider_error" as const, reason: "insufficient_credits" as const, retryable: true };
    service.recordFailure("finance-thread", failure);

    const reopened = new GatewayConversationService(new MarkdownConversationStore(root));
    expect(reopened.detail("finance-thread")?.turn_failures).toEqual([failure]);
    expect(reopened.takeRetry("finance-thread", failure.id, "Different message")).toBeNull();
    expect(reopened.takeRetry("finance-thread", "stale-id", message.content)).toBeNull();
    expect(reopened.takeRetry("finance-thread", failure.id, message.content)).toEqual({
      message,
      failure: { ...failure, retryable: false },
    });
    expect(reopened.takeRetry("finance-thread", failure.id, message.content)).toBeNull();
    expect(reopened.detail("finance-thread")?.messages).toEqual([message]);
    expect(reopened.detail("finance-thread")?.turn_failures).toEqual([{ ...failure, retryable: false }]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
