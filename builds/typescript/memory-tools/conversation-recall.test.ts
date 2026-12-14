import { describe, expect, it, vi } from "vitest";

import type { ConversationMessage, ToolContext } from "../contracts.js";
import { createConversationRecallTool } from "./conversation-recall.js";

describe("current conversation recall", () => {
  it("checks access to this conversation and returns original wording newest first", async () => {
    const sentence = (id: string, role: ConversationMessage["role"], content: string): ConversationMessage => ({
      id, role, content, timestamp: "2026-12-10T12:00:00Z",
    });
    const read = vi.fn(() => [
      sentence("old", "user", "Monthly take-home: $4,700."),
      sentence("corrected", "user", "Correct my monthly take-home to $4,250."),
      sentence("tool", "tool", "Unrelated tool data mentioning take-home."),
      sentence("current", "user", "What did I say about take-home?"),
    ]);
    const allow = vi.fn().mockResolvedValueOnce({ allowed: false }).mockResolvedValueOnce({ allowed: true });
    const context = {
      paaAuthContext: { actor: { id: "owner" } },
      authService: { authorize: allow },
      correlationId: "recall-test",
    } as unknown as ToolContext;
    const tool = createConversationRecallTool("current-conversation", "current", read);

    await expect(tool.execute(context, { query: "take-home" })).rejects.toMatchObject({ code: "permission_denied" });
    expect(read).not.toHaveBeenCalled();
    await expect(tool.execute(context, { query: "TAKE-HOME" })).resolves.toMatchObject({
      matches: [
        { message_id: "corrected", role: "user", excerpt: "Correct my monthly take-home to $4,250." },
        { message_id: "old", role: "user", excerpt: "Monthly take-home: $4,700." },
      ],
    });
    expect(allow).toHaveBeenLastCalledWith(expect.objectContaining({
      resource: "conversation", action: "read", resource_id: "current-conversation",
    }));
  });
});
