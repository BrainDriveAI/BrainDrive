import type { ConversationMessage, ToolDefinition } from "../contracts.js";
import { ToolExecutionFailure } from "../tool-error.js";

const MAX_QUERY_LENGTH = 120;
const MAX_MATCHES = 4;
const EXCERPT_RADIUS = 180;

export function createConversationRecallTool(
  conversationId: string,
  currentMessageId: string,
  readMessages: () => readonly ConversationMessage[],
): ToolDefinition {
  return {
    name: "memory_recall_conversation",
    description: "Find exact earlier wording in this chat. Use a short distinctive phrase, name, or topic when you need a prior fact, decision, or correction. Matches are newest first. Read current page files when the owner asks about the current plan.",
    readOnly: true,
    requiresApproval: false,
    inputSchema: {
      type: "object", additionalProperties: false, required: ["query"],
      properties: { query: { type: "string", minLength: 2, maxLength: MAX_QUERY_LENGTH } },
    },
    async execute(context, input) {
      const query = typeof input.query === "string" ? input.query.trim() : "";
      if (query.length < 2 || query.length > MAX_QUERY_LENGTH || Object.keys(input).length !== 1) {
        throw new ToolExecutionFailure("invalid_input", "Provide one short phrase to look up in this chat.");
      }
      const { paaAuthContext, authService } = context;
      if (!paaAuthContext || !authService || !(await authService.authorize({
        actor: paaAuthContext.actor, resource: "conversation", action: "read",
        resource_id: conversationId, correlation_id: context.correlationId,
      })).allowed) {
        throw new ToolExecutionFailure("permission_denied", "You don't have permission to read this conversation.", false);
      }
      const messages = readMessages();
      const currentIndex = messages.findIndex(({ id }) => id === currentMessageId);
      if (currentIndex < 0) return { matches: [] };

      const pattern = new RegExp(query.replace(/[.*+?^$|{}()[\]\\]/gu, "\\$&"), "iu");
      const matches = [];
      for (let i = currentIndex - 1; i >= 0 && matches.length < MAX_MATCHES; i--) {
        const { id, role, content, timestamp } = messages[i]!;
        if (role !== "user" && role !== "assistant") continue;
        const match = pattern.exec(content);
        if (!match) continue;
        const start = Math.max(0, match.index - EXCERPT_RADIUS);
        const end = Math.min(content.length, match.index + match[0].length + EXCERPT_RADIUS);
        matches.push({
          message_id: id, role, timestamp, excerpt: content.slice(start, end),
          excerpt_has_omissions: start > 0 || end < content.length,
        });
      }
      return { matches };
    },
  };
}
