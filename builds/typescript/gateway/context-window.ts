import type { GatewayContextSummary, GatewayMessage, ToolDefinition } from "../contracts.js";
import {
  derivedContextData, derivedContextMessages, estimateContextOverhead, estimateMessagesTokens, withBootstrapPrompt,
} from "../context-budget.js";
import type { ContextBudgetError, ContextWindowSettings } from "../context-budget.js";

const SUMMARY_TOKEN_LIMIT = 800;
const EXCERPT_CHARACTER_LIMIT = 320;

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
  summary?: GatewayContextSummary;
  usage: ContextWindowUsage;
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

  const result = (selected: GatewayMessage[], after: number, droppedTurns: number,
    summary?: GatewayContextSummary, failure?: ContextBudgetError): PreparedContextWindow => ({
    messages: selected,
    ...(summary ? { summary } : {}),
    usage: {
      estimatedPromptTokensBefore: before,
      estimatedPromptTokensAfter: after,
      budgetTokens: budget,
      ratioBefore: ratio(before),
      ratioAfter: ratio(after),
      threshold,
      droppedUnits: droppedTurns,
      droppedMessages: messages.length - selected.length,
    },
    ...(failure ? { failure } : {}),
  });

  if (!settings) return result(messages, before, 0, undefined, "context_limit_unknown");
  if (before < budget * threshold) return result(messages, before, 0);

  const systemCount = messages[0]?.role === "system" ? 1 : 0;
  const systemMessages = messages.slice(0, systemCount);
  const turns: GatewayMessage[][] = [];
  for (const message of messages.slice(systemCount)) {
    if (message.role === "user" || turns.length === 0) turns.push([]);
    turns[turns.length - 1]!.push(message);
  }

  // Keep the active turn and its tool exchanges whole, even beyond the target.
  const current = turns.pop() ?? [];
  let used = overhead + estimateMessagesTokens(withBootstrapPrompt(systemMessages, input.bootstrapPrompt))
    + estimateMessagesTokens(current);
  if (used > budget) return result(messages, before, 0, undefined, "context_overflow");

  const target = input.liveMessageTokens ? budget : Math.floor(budget * threshold);
  const summaryReserve = Math.min(SUMMARY_TOKEN_LIMIT, Math.floor(budget / 10));
  let firstIncluded = turns.length;
  while (firstIncluded > 0) {
    const turnTokens = estimateMessagesTokens(turns[firstIncluded - 1]!);
    if (used + turnTokens > target - summaryReserve) break;
    used += turnTokens;
    firstIncluded -= 1;
  }
  const summary = summarizeTurns(turns.slice(0, firstIncluded), Math.min(summaryReserve, budget - used));
  const selected = [...systemMessages, ...turns.slice(firstIncluded).flat(), ...current];
  return result(selected, used + summaryTokens(summary), firstIncluded, summary);
}

function summaryTokens(summary?: GatewayContextSummary): number {
  return estimateMessagesTokens(derivedContextMessages(derivedContextData(summary)));
}

function summarizeTurns(turns: GatewayMessage[][], tokenLimit: number): GatewayContextSummary | undefined {
  if (!turns.length || tokenLimit <= 0) return undefined;
  const candidates = turns.slice().reverse().flatMap((turn) => {
    // Preserve the owner's wording before the assistant's wording from the same turn.
    const owner = turn.find(({ role }) => role === "user");
    const assistant = turn.slice().reverse().find(({ role, content }) => role === "assistant" && content.trim());
    return [owner, assistant].flatMap((message) => {
      const content = message?.content.trim();
      if (!message || !content) return [];
      const label = message.role === "user" ? "Owner" : "Assistant";
      if (content.length <= EXCERPT_CHARACTER_LIMIT) return [label + ": " + JSON.stringify(content)];
      const half = EXCERPT_CHARACTER_LIMIT / 2;
      return [label + ": " + JSON.stringify(content.slice(0, half)) + " … " + JSON.stringify(content.slice(-half))];
    });
  });

  const summary: GatewayContextSummary = {
    source: "gateway", method: "deterministic", omitted_turn_count: turns.length, text: "Excerpts are grouped by turn, newest turn first.\n",
  };
  const selected: string[] = [];
  let used = summaryTokens(summary);
  for (const excerpt of candidates) {
    const tokens = Math.ceil(Buffer.byteLength(excerpt + "\n", "utf8") / 4);
    if (used + tokens > tokenLimit) continue;
    selected.push(excerpt);
    used += tokens;
  }
  if (!selected.length) return undefined;
  return { ...summary, text: summary.text + selected.join("\n") };
}
