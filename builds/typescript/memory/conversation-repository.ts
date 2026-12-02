import type { ConversationDetail, ConversationMessage, ConversationRecord } from "../contracts.js";

export type ConversationListResult = {
  conversations: ConversationRecord[];
  total: number;
  limit: number;
  offset: number;
};

export interface ConversationRepository {
  createConversation(id: string, initialMessage: ConversationMessage, pageId?: string): string;
  appendMessage(conversationId: string, message: ConversationMessage, pageId?: string): void;
  getConversationPage(conversationId: string): string | null | undefined;
  rememberConversationPage(conversationId: string, pageId: string): void;
  listConversations(limit?: number, offset?: number): ConversationListResult;
  getConversation(conversationId: string): ConversationDetail | null;
  getConversationSkills(conversationId: string): string[] | null;
  setConversationSkills(conversationId: string, skillIds: string[]): boolean;
}
