import { describe, expect, it } from "vitest";

import type { GatewayMessage, ToolDefinition } from "../contracts.js";
import { resolveContextWindowSettings } from "../context-budget.js";
import { prepareContextWindow } from "./context-window.js";

const tools: ToolDefinition[] = [{
  name: "memory_read",
  description: "Read an owner file.",
  requiresApproval: false,
  readOnly: true,
  inputSchema: { type: "object" },
  execute: async () => ({}),
}];
const ample = { contextWindowTokens: 32_768, responseHeadroomTokens: 4_096, warningThreshold: 0.8 };
const small = { contextWindowTokens: 4_096, responseHeadroomTokens: 512, warningThreshold: 0.8 };

describe("context window manager", () => {
  it("bounds a known model limit with the deployment ceiling and rejects an unknown model", () => {
    expect(resolveContextWindowSettings(48_000, {
      BRAINDRIVE_CONTEXT_WINDOW_TOKENS: "64000",
      BRAINDRIVE_CONTEXT_RESPONSE_HEADROOM_TOKENS: "4000",
      BRAINDRIVE_CONTEXT_WARNING_THRESHOLD: "0.75",
    })).toEqual({ contextWindowTokens: 48_000, responseHeadroomTokens: 4_000, warningThreshold: 0.75 });
    expect(resolveContextWindowSettings(48_000, { BRAINDRIVE_CONTEXT_WINDOW_TOKENS: "16000" })).toEqual({
      contextWindowTokens: 16_000, responseHeadroomTokens: 4_000, warningThreshold: 0.8,
    });
    expect(resolveContextWindowSettings(undefined, { BRAINDRIVE_CONTEXT_WINDOW_TOKENS: "0" })).toBeNull();
    expect(resolveContextWindowSettings(undefined, { BRAINDRIVE_CONTEXT_WINDOW_TOKENS: "16384" })?.contextWindowTokens)
      .toBe(16_384);
  });

  const system: GatewayMessage = { role: "system", content: "Read the page instructions." };
  const older: GatewayMessage[] = [
    { role: "user", content: "Read this document." },
    { role: "assistant", content: "", tool_calls: [{ id: "read-1", name: "memory_read", input: { path: "note.md" } }] },
    { role: "tool", tool_call_id: "read-1", content: "a ".repeat(7_000) },
    { role: "assistant", content: "I read the document." },
  ];
  const current: GatewayMessage = { role: "user", content: "What is the next step?" };

  it("preserves long instructions, the current message, and replayed tool results byte for byte", () => {
    const messages: GatewayMessage[] = [
      { role: "system", content: "x".repeat(34_000) + "\nFinance guide tail." },
      ...older,
      { role: "user", content: "y".repeat(10_000) + "\nOwner’s last line." },
    ];
    const prepared = prepareContextWindow({ messages, tools, settings: ample });
    expect(prepared.messages).toEqual(messages);
    expect(prepared.failure).toBeUndefined();
    expect(prepared.usage.droppedUnits).toBe(0);
  });

  it("drops a whole older turn without orphaning its tool call or result", () => {
    const retained: GatewayMessage[] = [
      { role: "user", content: "I have $600 saved." },
      { role: "assistant", content: "I understand." },
    ];
    const messages = [system, ...older, ...retained, current];
    const prepared = prepareContextWindow({ messages, tools, settings: small });
    expect(prepared.messages).toEqual([system, ...retained, current]);
    expect(prepared.summary).toMatchObject({ method: "deterministic", omitted_turn_count: 1, text: expect.stringContaining("Read this document.") });
    expect(prepared.usage).toMatchObject({ droppedUnits: 1, droppedMessages: older.length });
    expect(messages[3]?.content).toBe(older[2]?.content);
  });

  it("keeps the newest exchanges intact and carries older corrections forward before overflow", () => {
    const correction: GatewayMessage = { role: "user", content: "Use $4,250 as the corrected monthly take-home." };
    const middle: GatewayMessage = { role: "user", content: "Recent detail. " + "y".repeat(4_800) };
    const last: GatewayMessage = { role: "user", content: "Current request. " + "x".repeat(6_500) };
    const messages = [system, correction, middle, last];
    const prepared = prepareContextWindow({ messages, tools, settings: small });
    expect(prepared.usage.ratioBefore).toBeGreaterThanOrEqual(0.8);
    expect(prepared.usage.ratioBefore).toBeLessThan(1);
    expect(prepared.messages).toEqual([system, last]);
    expect(prepared.summary?.text).toContain(correction.content);
    expect(prepared.usage.estimatedPromptTokensAfter).toBeLessThan(prepared.usage.budgetTokens);
    expect(prepared.failure).toBeUndefined();
    const requiredOnly = prepareContextWindow({ messages: [system, { ...last, content: "x".repeat(12_000) }], tools, settings: small });
    expect(requiredOnly.usage.ratioBefore).toBeGreaterThanOrEqual(0.8);
    expect(requiredOnly.usage.droppedUnits).toBe(0);
    expect(requiredOnly.summary).toBeUndefined();
  });

  it("reports overflow without cutting the required instructions or current turn", () => {
    const messages = [system, { ...current, content: "x".repeat(18_000) }];
    const prepared = prepareContextWindow({ messages, tools, settings: small });
    expect(prepared.failure).toBe("context_overflow");
    expect(prepared.messages).toEqual(messages);
    expect(prepared.summary).toBeUndefined();
  });

  it("reports an unknown limit before any model call can proceed", () => {
    const prepared = prepareContextWindow({ messages: [system, current], tools, settings: null });
    expect(prepared.failure).toBe("context_limit_unknown");
  });
});
