import type { ClientMessageRequest, ConversationDetail, ConversationMessage, ConversationReview, ConversationTurnFailure, GatewayMessage } from "../contracts.js";
import { auditLog } from "../logger.js";
import type { ConversationRepository } from "../memory/conversation-repository.js";

type StoredToolCall = {
  name: string;
  input: Record<string, unknown>;
};

export class GatewayConversationService {
  private readonly pendingTurns = new Map<string, Promise<void>>();

  constructor(private readonly store: ConversationRepository) {}

  getPage(conversationId: string): string | null | undefined {
    return this.store.getConversationPage(conversationId);
  }

  rememberPage(conversationId: string, pageId: string): void {
    this.store.rememberConversationPage(conversationId, pageId);
  }

  async runTurn<T>(conversationId: string, action: () => Promise<T>): Promise<T> {
    const previous = this.pendingTurns.get(conversationId) ?? Promise.resolve();
    const run = previous.then(action);
    const tail = run.then(() => undefined, () => undefined);
    this.pendingTurns.set(conversationId, tail);
    try {
      return await run;
    } finally {
      if (this.pendingTurns.get(conversationId) === tail) this.pendingTurns.delete(conversationId);
    }
  }

  persistUserMessage(conversationId: string, request: ClientMessageRequest, pageId: string, isNew: boolean,
    openingQuestion?: string): ConversationMessage {
    const message: ConversationMessage = {
      id: crypto.randomUUID(),
      role: "user",
      content: request.content,
      timestamp: new Date().toISOString(),
      ...(openingQuestion ? { expert_opening_question: openingQuestion } : {}),
    };

    if (isNew) {
      this.store.createConversation(conversationId, message, pageId);
      auditLog("memory.write", {
        action: "conversation.create",
        conversation_id: conversationId,
        message_id: message.id,
      });
      return message;
    }

    this.store.appendMessage(conversationId, message, pageId);
    auditLog("memory.write", {
      action: "conversation.append.user",
      conversation_id: conversationId,
      message_id: message.id,
    });
    return message;
  }

  countOwnerTurns(conversationId: string): number {
    return this.store.getConversation(conversationId)?.messages.filter(({ role }) => role === "user").length ?? 0;
  }

  awaitsFirstExpertAnswer(conversationId: string, pageId: string): boolean {
    const messages = this.store.getConversation(conversationId)?.messages ?? [];
    for (let index = messages.length - 1; index >= 0; index--) {
      const message = messages[index]!;
      if (message.role === "user") return false;
      if (message.role !== "tool" || parseStoredToolCall(message.content)?.name !== "expert_save_draft") continue;
      const result = tryParseJson(message.content) as { status?: string; output?: { saved?: boolean; page_id?: string } } | null;
      if (result?.status === "ok" && result.output?.saved === true && result.output.page_id === pageId) return true;
    }
    return false;
  }

  takeRetry(conversationId: string, failureId: string, content: string, expertPageId?: string) {
    const detail = this.store.getConversation(conversationId);
    const failure = detail?.turn_failures?.at(-1);
    if (failure?.reason === "page_save" && (!expertPageId || failure.page_save?.page_id !== expertPageId)) return null;
    const message = failure?.page_save ? detail?.messages.filter(({ role }) => role === "user").at(-1) : detail?.messages.at(-1);
    if (message?.role !== "user" || message.content !== content ||
        !failure?.retryable || failure.id !== failureId || failure.user_message_id !== message.id) {
      return null;
    }

    const consumed = failure.page_save
      ? { ...failure, id: crypto.randomUUID() }
      : { ...failure, retryable: false };
    this.store.saveConversationFailure(conversationId, consumed, failure.id);
    return { message, failure: consumed };
  }

  recordFailure(conversationId: string, failure: ConversationTurnFailure): void {
    this.store.saveConversationFailure(conversationId, failure);
  }

  clearFailure(conversationId: string, failureId: string): void {
    this.store.clearConversationFailure(conversationId, failureId);
  }

  appendAssistantMessage(conversationId: string, messageId: string, content: string): void {
    const message: ConversationMessage = {
      id: messageId,
      role: "assistant",
      content,
      timestamp: new Date().toISOString(),
    };
    this.store.appendMessage(conversationId, message);
    auditLog("memory.write", {
      action: "conversation.append.assistant",
      conversation_id: conversationId,
      message_id: messageId,
    });
  }

  appendToolMessage(
    conversationId: string,
    messageId: string,
    content: string,
    toolCall?: StoredToolCall
  ): void {
    const message: ConversationMessage = {
      id: messageId,
      role: "tool",
      content: serializeToolMessage(content, toolCall),
      timestamp: new Date().toISOString(),
    };
    this.store.appendMessage(conversationId, message);
    auditLog("memory.write", {
      action: "conversation.append.tool",
      conversation_id: conversationId,
      message_id: messageId,
    });
  }

  saveReview(conversationId: string, review: ConversationReview): void {
    this.store.saveConversationReview(conversationId, review);
  }

  buildConversationMessages(conversationId: string, systemPrompt: string, retryMessageId?: string): GatewayMessage[] {
    const detail = this.store.getConversation(conversationId);
    const history = detail?.messages ?? [];
    // A validated retry starts a new attempt at the original request. The
    // previous attempt stays in the transcript, outside the live turn budget.
    const end = retryMessageId ? history.findIndex(m => m.role === "user" && m.id === retryMessageId) : -1;
    const messages = end < 0 ? history : history.slice(0, end + 1);
    const replayMessages: GatewayMessage[] = [];

    for (let index = 0; index < messages.length; index += 1) {
      const message = messages[index];

      if (message.role === "assistant") {
        const toolCalls = collectFollowingToolCalls(messages, index + 1);
        replayMessages.push({
          role: "assistant",
          content: message.content,
          ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
        });
        continue;
      }

      if (message.role === "tool") {
        const blockEnd = findToolBlockEnd(messages, index);
        const hasPriorAssistantToolCalls =
          replayMessages.length > 0 &&
          replayMessages[replayMessages.length - 1]?.role === "assistant" &&
          Boolean(replayMessages[replayMessages.length - 1]?.tool_calls?.length);

        if (!hasPriorAssistantToolCalls) {
          const inferredToolCalls = collectToolCallsFromBlock(messages, index, blockEnd);
          if (inferredToolCalls.length === 0) {
            // Legacy transcripts may not include enough metadata to replay this block safely.
            index = blockEnd - 1;
            continue;
          }

          replayMessages.push({
            role: "assistant",
            content: "",
            tool_calls: inferredToolCalls,
          });
        }

        for (let toolIndex = index; toolIndex < blockEnd; toolIndex += 1) {
          const toolMessage = messages[toolIndex];
          replayMessages.push({
            role: "tool",
            content: extractToolOutputPayload(toolMessage.content),
            tool_call_id: toolMessage.id,
          });
        }

        index = blockEnd - 1;
        continue;
      }

      replayMessages.push({
        role: message.role,
        content: message.content,
      });
    }

    return [
      { role: "system", content: systemPrompt },
      ...replayMessages,
    ];
  }

  list(limit = 50, offset = 0) {
    return this.store.listConversations(limit, offset);
  }

  detail(conversationId: string): ConversationDetail | null {
    return this.store.getConversation(conversationId);
  }

  getConversationSkills(conversationId: string): string[] | null {
    return this.store.getConversationSkills(conversationId);
  }

  setConversationSkills(conversationId: string, skillIds: string[]): boolean {
    return this.store.setConversationSkills(conversationId, skillIds);
  }
}

function collectFollowingToolCalls(messages: ConversationMessage[], startIndex: number): Array<{
  id: string;
  name: string;
  input: Record<string, unknown>;
}> {
  const calls: Array<{ id: string; name: string; input: Record<string, unknown> }> = [];

  for (let index = startIndex; index < messages.length; index += 1) {
    const message = messages[index];
    if (message.role !== "tool") {
      break;
    }

    const storedCall = parseStoredToolCall(message.content);
    if (!storedCall) {
      continue;
    }

    calls.push({
      id: message.id,
      name: storedCall.name,
      input: storedCall.input,
    });
  }

  return calls;
}

function findToolBlockEnd(messages: ConversationMessage[], startIndex: number): number {
  let index = startIndex;
  while (index < messages.length && messages[index]?.role === "tool") {
    index += 1;
  }
  return index;
}

function collectToolCallsFromBlock(
  messages: ConversationMessage[],
  startIndex: number,
  endIndex: number
): Array<{ id: string; name: string; input: Record<string, unknown> }> {
  const calls: Array<{ id: string; name: string; input: Record<string, unknown> }> = [];

  for (let index = startIndex; index < endIndex; index += 1) {
    const message = messages[index];
    const storedCall = parseStoredToolCall(message?.content ?? "");
    if (!storedCall) {
      continue;
    }

    calls.push({
      id: message.id,
      name: storedCall.name,
      input: storedCall.input,
    });
  }

  return calls;
}

function serializeToolMessage(content: string, toolCall?: StoredToolCall): string {
  if (!toolCall) {
    return content;
  }

  const parsed = tryParseJson(content);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return content;
  }

  return JSON.stringify({
    ...(parsed as Record<string, unknown>),
    call: {
      name: toolCall.name,
      input: toolCall.input,
    },
  });
}

function extractToolOutputPayload(content: string): string {
  const parsed = tryParseJson(content);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return content;
  }

  const payload = parsed as Record<string, unknown>;
  if (!("status" in payload) || !("output" in payload)) {
    return content;
  }

  return JSON.stringify({
    status: payload.status,
    output: payload.output,
  });
}

function parseStoredToolCall(content: string): StoredToolCall | null {
  const parsed = tryParseJson(content);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return null;
  }

  const call = (parsed as Record<string, unknown>).call;
  if (!call || typeof call !== "object" || Array.isArray(call)) {
    return null;
  }

  const name = (call as Record<string, unknown>).name;
  const input = (call as Record<string, unknown>).input;

  if (typeof name !== "string") {
    return null;
  }

  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return {
      name,
      input: {},
    };
  }

  return {
    name,
    input: input as Record<string, unknown>,
  };
}

function tryParseJson(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}
