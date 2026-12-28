import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import type { ModelAdapter } from "../adapters/base.js";
import { OpenAICompatibleAdapter } from "../adapters/openai-compatible.js";
import { ApprovalStore } from "../auth/approval-store.js";
import { createLocalPaaAuthService } from "../auth/policy.js";
import { buildBootstrapPrompt } from "../config.js";
import { runAgentLoop } from "../engine/loop.js";
import { ToolExecutor } from "../engine/tool-executor.js";
import { GatewayExpertService } from "../gateway/experts.js";
import { GatewayProjectService } from "../gateway/projects.js";
import { ensureGitReady } from "../git.js";
import { configureAuditFileSink, disableAuditFileSink } from "../logger.js";
import { ensureAuthState } from "../memory/auth-state.js";
import { writeExpertArchive } from "../memory/expert-package.js";
import { initializeMemoryLayout } from "../memory/init.js";
import { createExpertContextTool } from "../memory-tools/expert-skill.js";
import { ownerActions } from "./owner-actions.js";

async function exerciseDinner(local: boolean) {
  const memoryRoot = await mkdtemp(path.join(tmpdir(), "weekly-dinner-"));
  try {
    await initializeMemoryLayout(process.cwd(), memoryRoot);
    await ensureGitReady(memoryRoot);
    configureAuditFileSink(memoryRoot);
    const projects = new GatewayProjectService(memoryRoot);
    const experts = new GatewayExpertService(memoryRoot, projects);
    const { id } = await projects.createBlankExpertPage();
    const archive = await writeExpertArchive(await Promise.all(["plugin.json", "skills/weekly-dinner/SKILL.md"].map(
      async file => ({ path: file, content: await readFile(path.join("examples/weekly-dinner", file), "utf8") }),
    )));
    const review = await experts.reviewInstall(id, archive, "elsewhere");
    if (review.install_blocked) throw Error("Install blocked");
    await experts.install(id, archive, "elsewhere", review.review_token);
    const reader = createExpertContextTool(id, await experts.chatContext(id), () => experts.sharedGuidance());
    const state = await ensureAuthState(memoryRoot);
    const authService = createLocalPaaAuthService(() => state, memoryRoot);
    const correlation_id = crypto.randomUUID();
    const auth_context = await authService.authenticate({ authentication_id: crypto.randomUUID(), correlation_id });
    const dispatch = vi.fn().mockResolvedValue(undefined);
    const actions = ownerActions({ recipient: "owner@example.test", timezone: "America/New_York", provider: "Fixture" }, dispatch);
    const tools = new ToolExecutor([reader, ...actions], { authService, requireDurableAudit: true });
    const approvals = new ApprovalStore();
    const calls = [
      { id: "read", name: reader.name, input: { include: ["instructions"] } },
      { id: "event", name: actions[0].name, input: { title: "Soup", date: "2027-01-05", time: "18:30" } },
      { id: "decline", name: actions[1].name, input: { subject: "Old list", body: "Bread" } },
      { id: "send", name: actions[1].name, input: { subject: "New list", body: "Onions" } },
    ];
    const results: string[] = [];
    const scripted: ModelAdapter = {
      async complete() {
        const call = calls.shift();
        return call ? { assistantText: "", finishReason: "tool_calls", toolCalls: [call] }
          : { assistantText: "Finished", finishReason: "completed", toolCalls: [] };
      },
    };
    const model = local ? new OpenAICompatibleAdapter({
      base_url: "http://127.0.0.1:8090/v1", model: process.env.DINNER_TEST_MODEL!,
      provider_id: "ollama", api_key_env: "LOCAL_UNUSED",
    }) : scripted;
    const prompt = "On my Weekly Dinner Expert page, read your instructions and schedule one dinner titled Tomato soup for January 5, 2027 at 6:30 PM Eastern. Email me my shopping list with subject Soup groceries and body Tomatoes and basil. Request approval for each now.";
    const reviews: string[] = [];
    for await (const event of runAgentLoop(model, tools, approvals, {
      messages: [{ role: "user", content: local ? prompt : "Schedule soup and email my list." }],
      auth_context, metadata: { correlation_id, conversation_id: crypto.randomUUID() },
    }, { actorId: state.actor_id, actorType: "owner", permissions: state.permissions, mode: state.mode }, {
      safetyIterationLimit: 9, memoryRoot, authService, bootstrapPrompt: buildBootstrapPrompt(), approvalMode: "auto-approve",
      contextBudget: { contextWindowTokens: 32768, responseHeadroomTokens: 4096, warningThreshold: 0.8 },
    })) {
      if (event.type === "error") throw Error(event.message);
      if (event.type === "approval-request") {
        reviews.push(event.summary);
        const decision = event.summary.includes("Old list") ? "denied" : "approved";
        expect(approvals.resolve(event.request_id, decision, "other").status).toBe("forbidden");
        expect(approvals.resolve(event.request_id, decision, state.actor_id).status).toBe("resolved");
        expect(approvals.resolve(event.request_id, decision, state.actor_id).status).toBe("resolved");
      }
      if (event.type === "tool-result") {
        if (event.id === "read" || (local && results.length === 0)) expect(JSON.stringify(event.output)).toContain("Weekly Dinner");
        results.push(event.status);
      }
    }
    if (local) {
      expect(reviews).toHaveLength(2);
      expect(reviews[0]).toContain("2027-01-05 18:30");
      expect(reviews[1]).toContain("Tomatoes and basil");
    } else {
      expect(results).toEqual(["ok", "ok", "denied", "ok"]);
    }
    expect(dispatch.mock.calls.map(([a]) => a.kind)).toEqual(["calendar", "email"]);
  } finally {
    disableAuditFileSink();
    await rm(memoryRoot, { recursive: true, force: true });
  }
}

it("installs the dinner package and gates each simulated action through BrainDrive Auth", () => exerciseDinner(false));

it.runIf(process.env.DINNER_TEST_MODEL)("runs the local model with simulated destinations", () => exerciseDinner(true), 240_000);
