import { mkdir, mkdtemp, readFile, rename, rm, stat, symlink, writeFile } from "node:fs/promises";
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
const workFiles = ["goals.md", "plan.md", "journal.md"];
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
    default_always_send_tools: ["memory_save_first_plan", "memory_update_page_work", "memory_append_page_journal"],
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
  vi.useRealTimers();
  await app?.close();
  if (root) await rm(root, { recursive: true, force: true });
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

function chat(conversationId?: string, failure?: ConversationTurnFailure, timeZone?: string) {
  return app.inject({
    method: "POST", url: "/message", headers: {
      ...headers, ...(conversationId ? { "x-conversation-id": conversationId } : {}),
      ...(timeZone ? { "x-braindrive-time-zone": timeZone } : {}),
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
  const fetch = vi.fn<typeof globalThis.fetch>(async () => {
    const response = responses.shift();
    if (!response) throw new Error("Unexpected provider call");
    return response;
  });
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

describe("Expert Journal calendar dates", () => {
  it.each([
    ["America/Los_Angeles", "2026-12-17T02:20:00.000Z", "2026-12-16", "Wednesday, December 16"],
    ["Asia/Tokyo", "2026-12-16T15:01:00.000Z", "2026-12-17", "Thursday, December 17"],
    ["America/Los_Angeles", "2026-03-09T07:01:00.000Z", "2026-03-09", "Monday, March 9"],
  ])("uses %s for the prompt and saved headings at %s", async (timeZone, instant, localDate, localDay) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(instant));
    vi.stubEnv("TZ", "UTC");
    const send = (content: string) => app.inject({
      method: "POST", url: "/message", headers: { ...headers, "x-braindrive-time-zone": timeZone },
      payload: { content, metadata: { project: pageId } },
    });
    const checkIn = `On ${localDay}, I set out my walking shoes and did no extra walk.`;
    const fetch = modelSequence(
      modelWrite("first", "memory_save_first_plan", firstPlan()),
      modelResponse({ content: "Your first plan is saved." }),
      modelWrite("update", "memory_update_page_work", {
        path: `documents/${pageId}/plan.md`, find: proposedPlan, replace: "Walk on Tuesday.",
        change: "Walk on Tuesday.", reason: "The owner chose Tuesday.",
      }),
      modelResponse({ content: "Your plan is updated." }),
      modelWrite("check-in", "memory_append_page_journal", {
        page_name: "Fitness", entry: checkIn, extend_entry_contains: null, show_change_notice: true,
      }),
      modelResponse({ content: `Saved your check-in for ${localDay}.` }),
    );
    for (const request of [initialRequest, "Move the walk to Tuesday and save it.", `Log today's activity. ${checkIn}`]) {
      const response = await send(request);
      expect(response.statusCode).toBe(200);
      expect(response.body).toContain("event: done");
      expect(response.body).not.toContain("event: error");
      const conversationId = response.headers["x-conversation-id"] as string;
      expect((await conversation(conversationId)).messages[0]?.timestamp).toBe(instant);
    }
    expect(fetch).toHaveBeenCalledTimes(6);
    for (const [, request] of fetch.mock.calls) {
      const { messages } = JSON.parse(String(request?.body)) as { messages: { content?: string }[] };
      expect(messages[0]?.content).toContain(`Today's date is ${localDate}.`);
    }
    const [, , journal] = await planFiles();
    for (const title of ["Starting snapshot", "Your Plan updated", "Check-in"]) {
      expect(journal).toContain(`## ${localDate} - ${title}\n`);
    }
    expect(journal).toContain(`- Entry: ${checkIn}`);

    const journalPath = `documents/${pageId}/journal.md`;
    const files = await app.inject({ method: "GET", url: `/projects/${pageId}/files`, headers });
    const saved = files.json().files.find(({ path }: { path: string }) => path === journalPath);
    const fileStat = await stat(path.join(root, "owner-memory", journalPath));
    expect(saved.last_saved_at).toBe(fileStat.mtime.toISOString());
  });

  it("uses the owner's local date when a manually created Expert saves its opening Journal note", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-17T02:20:00.000Z"));
    const page = await app.inject({ method: "POST", url: "/experts/pages", headers });
    expect(page.statusCode).toBe(201);
    const id = page.json().id;
    const draft = {
      name: "Walking Notes",
      description: "Helps record a walk.",
      instructions: "Record each walk using details the owner supplies.",
      work: { journal: "Set out my walking shoes." },
    };
    const review = await app.inject({ method: "POST", url: `/experts/pages/${id}/create-review`, headers, payload: draft });
    expect(review.statusCode).toBe(200);
    const saved = await app.inject({
      method: "POST", url: `/experts/pages/${id}/create`,
      headers: { ...headers, "x-braindrive-time-zone": "America/Los_Angeles" },
      payload: { ...draft, review_token: review.json().review_token },
    });
    expect(saved.statusCode).toBe(201);
    const journal = await readFile(path.join(root, "owner-memory", "documents", id, "journal.md"), "utf8");
    expect(journal).toContain("## 2026-12-16 - First save\n");
    expect(journal).toContain("Set out my walking shoes.");
  });
});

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
    expect(result.headers["cache-control"]).toBe("no-cache, no-transform");
    expect(result.body).toContain("event: done");
    expect(result.body).not.toContain("event: error");
    const [, plan, journal] = await planFiles();
    expect(plan).toContain(proposedPlan);
    expect(journal!.match(/ - Starting snapshot/g)).toHaveLength(1);
  });

  it("saves a first plan against the existing legacy Goals file", async () => {
    const folder = path.join(root, "owner-memory", "documents", pageId);
    const goals = path.join(folder, "goals.md");
    const legacy = path.join(folder, "spec.md");
    await rename(goals, legacy);
    modelSequence(
      modelWrite("legacy", "memory_save_first_plan", firstPlan()),
      modelResponse({ content: "Your walking plan is saved." }),
    );
    const result = await chat();
    expect(result.body).toContain("event: done");
    expect(result.body).not.toContain("event: error");
    await expect(readFile(legacy, "utf8")).resolves.toContain("Walk a 5K.");
    await expect(readFile(goals)).rejects.toHaveProperty("code", "ENOENT");
    await expect(readFile(path.join(folder, "plan.md"), "utf8")).resolves.toContain(proposedPlan);
    await expect(readFile(path.join(folder, "journal.md"), "utf8")).resolves.toContain("Starting snapshot");
  });

  it("retries a rejected save once after restart and retains the original local day after midnight", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-17T07:59:00.000Z"));
    const timeZone = "America/Los_Angeles";
    const original = await planFiles();
    const fetch = modelSequence(
      modelWrite("invalid", "memory_save_first_plan", { ...firstPlan(), extra: "unsupported" }, "I am preparing your plan."),
      modelWrite("other-tool", "memory_update_page_work", {
        path: `documents/${pageId}/plan.md`, find: "different stale text", replace: proposedPlan,
        change: "Set the schedule.", reason: "The owner asked for a walking plan.",
      }),
    );
    const rejected = await chat(undefined, undefined, timeZone);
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
    vi.setSystemTime(new Date("2026-12-17T08:01:00.000Z"));
    app = (await buildServer(root)).app;
    expect((await conversation(id)).turn_failures).toContainEqual(failure);

    modelSequence(modelWrite("valid", "memory_save_first_plan", firstPlan()), modelResponse({ content: "Saved." }));
    const retried = await chat(id, failure, timeZone);
    expect(retried.body).toContain("event: done");
    const saved = await planFiles();
    expect(saved[1]).toContain(proposedPlan);
    expect(saved[2]!.match(/ - Starting snapshot/g)).toHaveLength(1);
    expect(saved[2]).toContain("## 2026-12-16 - Starting snapshot\n");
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
