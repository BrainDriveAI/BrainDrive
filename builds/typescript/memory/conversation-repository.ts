import type { ConversationDetail, ConversationMessage, ConversationRecord, ConversationReview, ConversationTurnFailure } from "../contracts.js";

export type ConversationListResult = {
  conversations: ConversationRecord[];
  total: number;
  limit: number;
  offset: number;
};

export interface ConversationRepository {
  createConversation(id: string, initialMessage: ConversationMessage, pageId?: string): string;
  appendMessage(conversationId: string, message: ConversationMessage, pageId?: string): void;
  saveConversationFailure(conversationId: string, failure: ConversationTurnFailure, replaces?: string): void;
  clearConversationFailure(conversationId: string, failureId: string): void;
  saveConversationReview(conversationId: string, review: ConversationReview): void;
  getConversationPage(conversationId: string): string | null | undefined;
  rememberConversationPage(conversationId: string, pageId: string): void;
  listConversations(limit?: number, offset?: number): ConversationListResult;
  getConversation(conversationId: string): ConversationDetail | null;
  getConversationSkills(conversationId: string): string[] | null;
  setConversationSkills(conversationId: string, skillIds: string[]): boolean;
}
