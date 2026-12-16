import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ConversationDetail, ConversationTurnFailure } from "../contracts.js";
import { MarkdownConversationStore } from "../memory/conversation-store-markdown.js";
import { buildServer } from "./server.js";

const runtimeRoot = fileURLToPath(new URL("../", import.meta.url));
const initialRequest = "Save the walking plan we reviewed.";
const proposedPlan = "Walk 20 minutes on Tuesdays and Thursdays.";
const workFiles = ["spec.md", "plan.md", "journal.md"];
let root: string;
let app: Awaited<ReturnType<typeof buildServer>>["app"];
let headers: Record<string, string>;
let pageId: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "bd-plan-save-"));
  const memory = path.join(root, "owner-memory");
  const secrets = path.join(root, "secrets");
  vi.stubEnv("PAA_AUTH_MODE", "local");
  vi.stubEnv("PAA_AUTH_BOOTSTRAP_TOKEN", undefined);
  vi.stubEnv("PAA_MEMORY_ROOT", memory);
  vi.stubEnv("PAA_SECRETS_HOME", secrets);
  vi.stubEnv("PAA_AUDIT_FILE_SINK_ENABLED", "true");
  vi.stubEnv("BRAINDRIVE_CONTEXT_WINDOW_TOKENS", "32768");
  await mkdir(path.join(root, "adapters"));
  await symlink(path.join(runtimeRoot, "memory"), path.join(root, "memory"), "junction");
  await writeFile(path.join(root, "config.json"), JSON.stringify({
    memory_root: memory, auth_mode: "local", provider_adapter: "openai-compatible",
    tool_sources: ["builtin/page-work-tools"],
    default_always_send_tools: ["memory_save_first_plan", "memory_update_page_work"],
  }));
  await writeFile(path.join(root, "adapters", "openai-compatible.json"), JSON.stringify({
    provider_id: "fixture", base_url: "https://fixture.test/v1", model: "scripted",
    api_key_env: "TEST_PROVIDER_API_KEY", model_context_limits: { scripted: 32768 },
  }));
  app = (await buildServer(root)).app;
  const signedUp = await app.inject({
    method: "POST", url: "/auth/signup",
    payload: { identifier: "save-recovery-owner", password: "synthetic-local-test-password!" },
  });
  expect(signedUp.statusCode).toBe(201);
  headers = { authorization: `Bearer ${signedUp.json().access_token}` };
  const projects = await app.inject({ method: "GET", url: "/projects", headers });
  pageId = projects.json().projects.find(({ name }: { name: string }) => name === "Fitness").id;
});

afterEach(async () => {
  await app?.close();
  if (root) await rm(root, { recursive: true, force: true });
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

function chat(conversationId?: string, failure?: ConversationTurnFailure) {
  return app.inject({
    method: "POST", url: "/message", headers: {
      ...headers, ...(conversationId ? { "x-conversation-id": conversationId } : {}),
    },
    payload: {
      content: initialRequest, metadata: { project: pageId },
      ...(failure ? { retry_failure_id: failure.id } : {}),
    },
  });
}

async function conversation(id: string): Promise<ConversationDetail> {
  const response = await app.inject({ method: "GET", url: `/conversations/${id}`, headers });
  expect(response.statusCode).toBe(200);
  return response.json();
}

function planFiles() {
  return Promise.all(workFiles.map((file) => readFile(path.join(root, "owner-memory", "documents", pageId, file), "utf8")));
}

function firstPlan(find = "**Status:** Not started") {
  return {
    page_id: pageId,
    goals_edits: [{ find: "**Status:** Not started", replace: "**Status:** Active\n\nWalk a 5K." }],
    plan_edits: [{ find, replace: `**Status:** Active\n\n${proposedPlan}` }],
    starting_point: "The owner can walk 15 minutes today.",
    first_action: "Walk for 20 minutes on Tuesday.",
  };
}

function modelWrite(id: string, name: string, input: Record<string, unknown>, content?: string) {
  return modelResponse({
    ...(content ? { content } : {}),
    tool_calls: [{ index: 0, id, type: "function", function: { name, arguments: JSON.stringify(input) } }],
  }, "tool_calls");
}

function modelResponse(delta: Record<string, unknown>, reason = "stop") {
  return new Response(
    `data: ${JSON.stringify({ choices: [{ delta, finish_reason: reason }] })}\n\ndata: [DONE]\n\n`,
    { headers: { "content-type": "text/event-stream" } },
  );
}

function modelSequence(...responses: Response[]) {
  const fetch = vi.fn(async () => {
    const response = responses.shift();
    if (!response) throw new Error("Unexpected provider call");
    return response;
  });
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

function errorEvent(body: string): { conversation_id: string; failure: ConversationTurnFailure } {
  const event = /^event: error\ndata: (.+)$/mu.exec(body);
  expect(event).not.toBeNull();
  return JSON.parse(event![1]!);
}

describe("Expert plan save recovery", () => {
  it("allows one corrected write to save the plan and starting snapshot", async () => {
    const fetch = modelSequence(
      modelWrite("invalid", "memory_save_first_plan", firstPlan("stale text")),
      modelWrite("corrected", "memory_save_first_plan", firstPlan()),
      modelResponse({ content: "Your walking plan is saved." }),
    );
    const result = await chat();
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(result.body).toContain("event: done");
    expect(result.body).not.toContain("event: error");
    const [, plan, journal] = await planFiles();
    expect(plan).toContain(proposedPlan);
    expect(journal!.match(/ - Starting snapshot/g)).toHaveLength(1);
  });

  it("stops varied edits across both save tools, restores the retry after restart, and saves exactly once", async () => {
    const original = await planFiles();
    const fetch = modelSequence(
      modelWrite("invalid", "memory_save_first_plan", { ...firstPlan(), extra: "unsupported" }, "I am preparing your plan."),
      modelWrite("other-tool", "memory_update_page_work", {
        path: `documents/${pageId}/plan.md`, find: "different stale text", replace: proposedPlan,
        change: "Set the schedule.", reason: "The owner asked for a walking plan.",
      }),
    );
    const rejected = await chat();
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(rejected.body).not.toContain("event: done");
    expect(rejected.body).toContain("Use only the fields in the first-plan tool definition.");
    expect(rejected.body).toContain("Each requested change must match exactly one passage");
    expect(await planFiles()).toEqual(original);
    const { conversation_id: id, failure } = errorEvent(rejected.body);
    expect(failure).toMatchObject({
      code: "tool_error", reason: "page_save", retryable: true,
      message: expect.stringContaining("still unsaved"),
      page_save: { draft: expect.stringContaining(proposedPlan) },
    });

    await app.close();
    app = (await buildServer(root)).app;
    expect((await conversation(id)).turn_failures).toContainEqual(failure);

    modelSequence(modelWrite("valid", "memory_save_first_plan", firstPlan()), modelResponse({ content: "Saved." }));
    const retried = await chat(id, failure);
    expect(retried.body).toContain("event: done");
    const saved = await planFiles();
    expect(saved[1]).toContain(proposedPlan);
    expect(saved[2]!.match(/ - Starting snapshot/g)).toHaveLength(1);
    const restored = await conversation(id);
    expect(restored.turn_failures).toBeUndefined();
    expect(restored.messages.filter(({ role }) => role === "user")).toHaveLength(1);
    expect((await chat(id, failure)).statusCode).toBe(409);
    expect(await planFiles()).toEqual(saved);
  });

  it("refuses a replay after restart when the save reached disk before its checkpoint was cleared", async () => {
    vi.spyOn(MarkdownConversationStore.prototype, "clearConversationFailure").mockImplementationOnce(() => {});
    modelSequence(modelWrite("saved", "memory_save_first_plan", firstPlan()), modelResponse({ content: "Saved." }));
    const result = await chat();
    const id = /"conversation_id":"([^"]+)"/u.exec(result.body)![1]!;
    const saved = await planFiles();
    expect(saved[1]).toContain(proposedPlan);

    await app.close();
    app = (await buildServer(root)).app;
    const failure = (await conversation(id)).turn_failures![0]!;
    expect(failure.retryable).toBe(true);
    const fetch = modelSequence();
    const replay = await chat(id, failure);
    expect(fetch).not.toHaveBeenCalled();
    expect(errorEvent(replay.body).failure).toMatchObject({
      reason: "page_save", retryable: false, message: expect.stringContaining("page files changed"),
    });
    expect(await planFiles()).toEqual(saved);
    expect(saved[2]!.match(/ - Starting snapshot/g)).toHaveLength(1);
  });
});
