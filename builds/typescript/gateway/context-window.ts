import type { GatewayMessage, ToolDefinition } from "../contracts.js";
import { estimateContextOverhead, estimateMessagesTokens, withBootstrapPrompt } from "../context-budget.js";
import type { ContextBudgetError, ContextWindowSettings } from "../context-budget.js";

export type ContextWindowWarning = {
  estimated_tokens: number;
  budget_tokens: number;
  ratio: number;
  threshold: number;
  managed: boolean;
  message: string;
};

export type ContextWindowUsage = {
  estimatedPromptTokensBefore: number;
  estimatedPromptTokensAfter: number;
  budgetTokens: number;
  ratioBefore: number;
  ratioAfter: number;
  threshold: number;
  droppedUnits: number;
  droppedMessages: number;
};

export type PreparedContextWindow = {
  messages: GatewayMessage[];
  usage: ContextWindowUsage;
  warning: ContextWindowWarning | null;
  failure?: ContextBudgetError;
};

export type PrepareContextWindowInput = {
  messages: GatewayMessage[];
  tools: readonly ToolDefinition[];
  bootstrapPrompt?: string;
  liveMessageTokens?: number;
  settings: ContextWindowSettings | null;
};

export function prepareContextWindow(input: PrepareContextWindowInput): PreparedContextWindow {
  const { messages, settings } = input;
  const overhead = estimateContextOverhead(input.tools) + (input.liveMessageTokens ?? 0);
  const before = estimateMessagesTokens(withBootstrapPrompt(messages, input.bootstrapPrompt)) + overhead;
  const budget = settings ? Math.max(0, settings.contextWindowTokens - settings.responseHeadroomTokens) : 0;
  const threshold = settings?.warningThreshold ?? 0.8;
  const ratio = (tokens: number) => budget > 0 ? tokens / budget : 0;

  const result = (selected: GatewayMessage[], after: number, droppedTurns: number, droppedMessages: number,
    failure?: ContextBudgetError): PreparedContextWindow => ({
    messages: selected,
    usage: {
      estimatedPromptTokensBefore: before,
      estimatedPromptTokensAfter: after,
      budgetTokens: budget,
      ratioBefore: ratio(before),
      ratioAfter: ratio(after),
      threshold,
      droppedUnits: droppedTurns,
      droppedMessages,
    },
    warning: !failure && (droppedTurns > 0 || ratio(before) >= threshold)
      ? {
        estimated_tokens: before,
        budget_tokens: budget,
        ratio: Math.round(ratio(before) * 1_000) / 1_000,
        threshold,
        managed: droppedTurns > 0,
        message: droppedTurns > 0
          ? "Earlier turns were left out of the model request. The full conversation is still available in Your Memory."
          : "This session is getting long. Consider starting a new conversation soon.",
      }
      : null,
    ...(failure ? { failure } : {}),
  });

  if (!settings) return result(messages, before, 0, 0, "context_limit_unknown");

  const systemCount = messages[0]?.role === "system" ? 1 : 0;
  const systemMessages = messages.slice(0, systemCount);
  const turns: GatewayMessage[][] = [];
  for (const message of messages.slice(systemCount)) {
    if (message.role === "user" || turns.length === 0) turns.push([]);
    turns[turns.length - 1]!.push(message);
  }

  // Preserve the current turn in full, including any messages already attached to it.
  const current = turns.pop() ?? [];
  let used = overhead + estimateMessagesTokens(withBootstrapPrompt(systemMessages, input.bootstrapPrompt))
    + estimateMessagesTokens(current);
  if (used > budget) return result(messages, before, 0, 0, "context_overflow");
  let firstIncluded = turns.length;
  while (firstIncluded > 0) {
    const turnTokens = estimateMessagesTokens(turns[firstIncluded - 1]!);
    if (used + turnTokens > budget) break;
    used += turnTokens;
    firstIncluded -= 1;
  }
  const selected = [...systemMessages, ...turns.slice(firstIncluded).flat(), ...current];
  return result(selected, used, firstIncluded, messages.length - selected.length);
}
