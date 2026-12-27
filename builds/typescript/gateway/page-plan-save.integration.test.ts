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
    default_always_send_tools: JSON.parse(await readFile(path.join(runtimeRoot, "config.json"), "utf8")).default_always_send_tools,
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

describe("Owner-selected tool visibility", () => {
  async function choose(names: string[]) {
    const file = path.join(root, "owner-memory", "preferences", "default.json");
    const previous = JSON.parse(await readFile(file, "utf8"));
    await writeFile(file, JSON.stringify({ ...previous, always_send_tools: names }));
  }

  function names(provider: ReturnType<typeof modelSequence>, index = 0) {
    const body = JSON.parse(String(provider.mock.calls[index]?.[1]?.body));
    return body.tools.map((tool: { function: { name: string } }) => tool.function.name).sort();
  }

  it("uses the shipped Expert defaults until the owner replaces them, including with an empty list", async () => {
    const provider = modelSequence(...Array.from({ length: 3 }, () => modelResponse({ content: "OK" })));
    const first = await chat();
    const id = first.headers["x-conversation-id"] as string;
    expect(names(provider)).toEqual(expect.arrayContaining([
      "memory_read_expert_context", "memory_resolve_expert_skill", "memory_recall_conversation", "tool_discover",
    ]));
    await choose(["memory_resolve_expert_skill"]);
    expect((await chat(id)).body).toContain("event: done");
    expect(names(provider, 1)).toEqual(["memory_resolve_expert_skill", "tool_discover"]);
    await choose([]);
    expect((await chat(id)).body).toContain("event: done");
    expect(names(provider, 2)).toEqual(["tool_discover"]);
    const discovery = (index: number) => {
      const body = JSON.parse(String(provider.mock.calls[index]?.[1]?.body));
      return body.tools.find((tool: { function: { name: string } }) => tool.function.name === "tool_discover").function.description;
    };
    expect(discovery(1)).toEqual(discovery(0));
    expect(discovery(0)).not.toContain("Only discovery");
    expect(discovery(2)).toContain("Only discovery");
    expect(discovery(2)).toContain("current instructions");
  });

  it("identifies the deferred page reader without exposing it or directing the model to a generic file read", async () => {
    const reader = "memory_read_expert_context";
    const provider = modelSequence(
      modelWrite("load", "tool_discover", { name: reader }),
      modelWrite("read", reader, { include: ["root"] }),
      modelResponse({ content: "Checked." }),
      modelResponse({ content: "Checked again." }),
      modelResponse({ content: "Done." }),
    );
    const request = (index: number) => JSON.parse(String(provider.mock.calls[index]?.[1]?.body));
    await choose([]);
    const first = await chat();
    const id = first.headers["x-conversation-id"] as string;
    expect(first.body).toContain("event: done");
    expect(names(provider)).toEqual(["tool_discover"]);
    expect(names(provider, 1)).toEqual([reader, "tool_discover"]);
    const result = JSON.parse(request(2).messages.at(-1).content);
    expect(result.output.primary_instructions.content).toBeTruthy();

    await choose(["memory_recall_conversation"]);
    await chat(id);
    expect(names(provider, 3)).toEqual(["memory_recall_conversation", "tool_discover"]);
    for (const index of [0, 3]) {
      const messages = request(index).messages;
      expect(messages[0].content).toContain(JSON.stringify({ name: reader }));
      expect(messages[0].content).not.toContain("Use memory_read for root");
      expect(messages.at(-1).content).toBe(initialRequest);
    }

    await choose([reader]);
    await chat(id);
    expect(names(provider, 4)).toEqual([reader, "tool_discover"]);
    expect(request(4).messages[0].content).not.toContain(JSON.stringify({ name: reader }));
  });

  it("respects a custom installation default and keeps an owner override across restart", async () => {
    await app.close();
    const configFile = path.join(root, "config.json");
    const config = JSON.parse(await readFile(configFile, "utf8"));
    await writeFile(configFile, JSON.stringify({ ...config, default_always_send_tools: ["memory_read_expert_context"] }));
    app = (await buildServer(root)).app;
    const provider = modelSequence(modelResponse({ content: "OK" }), modelResponse({ content: "OK" }));
    await chat();
    expect(names(provider)).toEqual(["memory_read_expert_context", "tool_discover"]);
    await choose([]);
    await app.close();
    app = (await buildServer(root)).app;
    await chat();
    expect(names(provider, 1)).toEqual(["tool_discover"]);
  });

  it("discovers and uses a deferred resolver without changing the next turn's tools", async () => {
    await choose(["memory_update_page_work"]);
    const resolver = "memory_resolve_expert_skill";
    const provider = modelSequence(
      modelWrite("search", "tool_discover", { query: resolver }),
      modelWrite("load", "tool_discover", { name: resolver }),
      modelWrite("lookup", resolver, { name: "Unknown task" }),
      modelResponse({ content: "Checked." }), modelResponse({ content: "OK" }),
    );
    const first = await chat();
    expect(first.body).toContain("event: done");
    const selected = ["memory_update_page_work", "tool_discover"];
    expect(names(provider)).toEqual(selected);
    expect(names(provider, 1)).toEqual(selected);
    expect(names(provider, 2)).toEqual([...selected, resolver].sort());
    const body = JSON.parse(String(provider.mock.calls[3]?.[1]?.body));
    expect(JSON.parse(body.messages.at(-1).content)).toMatchObject({ status: "ok", output: { status: "unavailable" } });
    await chat(first.headers["x-conversation-id"] as string);
    expect(names(provider, 4)).toEqual(selected);
    const prefs = await readFile(path.join(root, "owner-memory", "preferences", "default.json"), "utf8");
    expect(JSON.parse(prefs).always_send_tools).toEqual(["memory_update_page_work"]);
  });
});

describe("Expert Settings changes in an existing conversation", () => {
  const url = () => `/experts/pages/${pageId}`;
  async function readTurn(callId: string, content: string, conversationId?: string) {
    const provider = modelSequence(
      modelWrite(callId, "memory_read_expert_context", { include: ["root"] }),
      modelResponse({ content: "Checked." }),
    );
    const result = await app.inject({
      method: "POST", url: "/message",
      headers: { ...headers, ...(conversationId ? { "x-conversation-id": conversationId } : {}) },
      payload: { content, metadata: { project: pageId } },
    });
    expect(result.body).toContain("event: done");
    const request = (index: number) => JSON.parse(String(provider.mock.calls[index]?.[1]?.body)) as {
      messages: { content: string; tool_call_id?: string }[];
      tools: { function: { name: string } }[];
    };
    const initial = request(0).messages;
    expect(request(0).tools.map(({ function: tool }) => tool.name)).toEqual(expect.arrayContaining([
      "memory_read_expert_context", "memory_resolve_expert_skill",
    ]));
    expect(initial.at(-1)?.content).toBe(content);
    expect(initial[0]?.content).toContain("call memory_read_expert_context first");
    expect(initial[0]?.content).not.toMatch(/BAKERY|hours-check/);
    const tool = request(1).messages.find((message) => message.tool_call_id === callId);
    const output = JSON.parse(tool!.content).output;
    return { id: result.headers["x-conversation-id"] as string, output };
  }

  beforeEach(async () => {
    const page = await app.inject({ method: "POST", url: "/experts/pages", headers });
    pageId = page.json().id;
    const draft = { name: "Bakery", description: "Plan bakery work.", instructions: "Use project code BAKERY-10." };
    const review = await app.inject({ method: "POST", url: url() + "/create-review", headers, payload: draft });
    const created = await app.inject({
      method: "POST", url: url() + "/create", headers, payload: { ...draft, review_token: review.json().review_token },
    });
    expect(created.statusCode).toBe(201);
  });

  it("reads the saved instructions after restart and stops before dispatch if the file is lost", async () => {
    const { id, output } = await readTurn("initial", "What is the code?");
    expect(output.primary_instructions.content).toContain("BAKERY-10");
    const settings = (await app.inject({ method: "GET", url: url() + "/settings", headers })).json();
    const file = { path: settings.instructions_path, content: output.primary_instructions.content.replace("BAKERY-10", "BAKERY-20") };
    const review = await app.inject({
      method: "POST", url: url() + "/instruction-review", headers,
      payload: { ...file, instructions_revision: settings.instructions_revision },
    });
    expect(review.statusCode).toBe(200);
    const pending = await readTurn("pending", "Check the code.", id);
    expect(pending.output.primary_instructions.content).toContain("BAKERY-10");
    const saved = await app.inject({
      method: "PUT", url: url() + "/file", headers, payload: { ...file, review_token: review.json().review_token },
    });
    expect(saved.statusCode).toBeLessThan(300);
    await app.close();
    app = (await buildServer(root)).app;
    const refreshed = await readTurn("edited", "What's the code now?", id);
    expect(refreshed.id).toBe(id);
    expect(refreshed.output.primary_instructions.content).toBe(file.content);
    await rm(path.join(root, "owner-memory", output.primary_instructions.path));
    const provider = modelSequence();
    const damaged = await chat(id);
    expect(damaged.statusCode).toBe(409);
    expect(damaged.json().error).toContain("Page Settings");
    expect(provider).not.toHaveBeenCalled();
  });

  it("shows a skill added between turns without an instruction edit or an explicit refresh", async () => {
    const { id, output } = await readTurn("before", "Help me plan a sign.");
    expect(output.skills).toEqual([]);
    const settings = await app.inject({ method: "GET", url: url() + "/settings", headers });
    const saved = await app.inject({
      method: "POST", url: url() + "/skills", headers,
      payload: { name: "Hours Check", description: "Verify hours.", instructions: "Check the closing time.",
        package_revision: settings.json().package_revision },
    });
    expect(saved.statusCode).toBeLessThan(300);
    const refreshed = await readTurn("added", "Run Hours Check. We open at 8 AM.", id);
    expect(refreshed.id).toBe(id);
    expect(refreshed.output.primary_instructions).toEqual(output.primary_instructions);
    expect(refreshed.output.skills).toEqual([{
      name: "hours-check", description: "Verify hours.", path: output.package_root + "/skills/hours-check/SKILL.md",
    }]);
  });
});

describe("Expert corrections", () => {
  const correct = (content: string) => app.inject({
    method: "POST", url: "/message", headers, payload: { content, metadata: { project: pageId } },
  });

  it("keeps each same-day changelog entry when a correction replaces its dated line", async () => {
    const page = `documents/${pageId}`;
    const previous = "- 2026-12-23: Started an active plan for four walks.";
    const added = "- 2026-12-23: Three walks fit the revised schedule.";
    const original = `# Your Plan\r\n\r\nFour walks.\r\n\r\n## Changelog\r\n\r\n${previous}\r\n`;
    const file = path.join(root, "owner-memory", page, "plan.md");
    await writeFile(file, original);
    const update = {
      path: `${page}/plan.md`, find: "Four walks.", replace: "Three walks.",
      change: "Adjusted weekly target.", reason: "One fewer free day.",
      additional_edits: [{ find: previous, replace: added }],
    };
    modelSequence(modelWrite("change", "memory_update_page_work", update), modelResponse({ content: "Updated." }));
    const result = await correct("Change the target to three walks and save it.");
    expect(result.body).toContain("event: done");
    expect(await readFile(file, "utf8")).toBe(original.replace("Four walks.", "Three walks.")
      .replace(previous, previous + "\r\n" + added));
  });

  it("finishes a 32K Finance correction with two file checks and an intact starting snapshot", async () => {
    const projects = await app.inject({ method: "GET", url: "/projects", headers });
    pageId = projects.json().projects.find(({ name }: { name: string }) => name === "Finance").id;
    const folder = path.join(root, "owner-memory", "documents", pageId);
    // Two 4.5 KB documents and two verification reads exercise the continuation budget.
    const notes = "Keep essential expenses covered before each Friday deposit.\n".repeat(77);
    const original = "- 2026-12-23: Started at $120 toward $600.";
    const correction = "- 2026-12-23: Start at $160 toward $720.";
    const files = ["goals", "plan"];
    for (const name of files) {
      await writeFile(path.join(folder, name + ".md"),
        `# Your ${name}\n\n**Status:** Active\n\n${notes}\nTarget $600.\n\n## Changelog\n\n${original}\n`);
    }
    const snapshot = "## 2026-12-23 - Starting snapshot\n\n- Entry: $120 toward $600.\n- First action: Add $40 from pay.\n";
    const journal = path.join(folder, "journal.md");
    await writeFile(journal, await readFile(journal, "utf8") + "\n" + snapshot);
    const verify = (id: string) => modelWrite(id, "memory_read_expert_context", { include: [...files, "recent_journal"] });
    const updates = files.map((name) => modelWrite(name, "memory_update_page_work", {
      path: `documents/${pageId}/${name}.md`, find: "Target $600.", replace: "Target $720. First balance $200.",
      additional_edits: [{ find: original, replace: correction }],
      change: "Start at $160 toward $720.", reason: "Owner corrected the figures.",
    }));
    const provider = modelSequence(
      modelWrite("start", "memory_read_expert_context", {
        include: ["root", "instructions", "page_overlay", "profile", ...files, "recent_journal"],
      }),
      ...updates, verify("check"), verify("confirm"), modelResponse({ content: "First balance $200." }),
    );
    const result = await correct("Update Goals and Plan. I started at $160 toward $720. Check the first $40 deposit.");
    expect(result.body).not.toContain("context_overflow");
    expect(result.body).toContain("First balance $200.");
    expect(result.body).toContain("event: done");
    expect(provider).toHaveBeenCalledTimes(6);
    const { messages } = JSON.parse(String(provider.mock.calls.at(-1)?.[1]?.body)) as {
      messages: { tool_call_id?: string; content: string }[];
    };
    const [goals, plan, saved] = await planFiles();
    for (const id of ["check", "confirm"]) {
      const result = JSON.parse(messages.find((item) => item.tool_call_id === id)!.content);
      expect(result.output.files).toEqual(expect.arrayContaining([
        expect.objectContaining({ kind: "goals", content: goals }),
        expect.objectContaining({ kind: "plan", content: plan }),
      ]));
    }
    for (const file of [goals, plan]) {
      expect(file).toContain("Target $720. First balance $200.");
      expect(file).toContain(original + "\n" + correction);
    }
    expect(saved).toContain(snapshot);
    expect(saved!.match(/^## /gmu)).toHaveLength(2);
    expect(saved).toContain(" - Your Goals and Your Plan updated");
  });
});

describe("Expert plan save recovery", () => {
  async function startCorrection() {
    modelSequence(modelWrite("first", "memory_save_first_plan", firstPlan()), modelResponse({ content: "Saved." }));
    const saved = await chat();
    expect(saved.body).toContain("event: done");
    return saved.headers["x-conversation-id"] as string;
  }

  function edit(document: "goals" | "plan", miss = false) {
    const goals = document === "goals";
    return modelWrite(document + (miss ? "-miss" : "-retry"), "memory_update_page_work", {
      path: `documents/${pageId}/${document}.md`,
      find: miss ? "An outdated passage." : goals ? "Walk a 5K." : proposedPlan,
      replace: goals ? "Walk a 10K." : "Walk every Friday.",
      change: goals ? "Walk a 10K." : "Walk every Friday.",
      reason: goals ? "The distance changed." : "The schedule changed.",
    });
  }

  const correction = "Correction: the event is a 10K on Friday.";
  it.each(["goals", "plan"] as const)("records one dated correction when %s saves first", async first => {
    const id = await startCorrection();
    const snapshot = (await planFiles())[2]!.split(" - Starting snapshot")[1];
    modelSequence(edit(first), edit(first === "plan" ? "goals" : "plan"), modelResponse({ content: "Saved." }));
    expect((await chat(id)).body).toContain("event: done");
    const journal = (await planFiles())[2]!;
    expect(journal.match(/^## /gmu)).toHaveLength(2);
    expect(journal).toContain(" - Your Goals and Your Plan updated");
    expect(journal).toContain("- Context: goals.md, plan.md");
    expect(journal).toContain("Your Goals — Walk a 10K.");
    expect(journal).toContain("Your Plan — Walk every Friday.");
    expect(journal).toContain("Reason: The distance changed.");
    expect(journal).toContain("Reason: The schedule changed.");
    expect(journal.split(" - Starting snapshot")[1]).toBe(snapshot);
  });

  it("keeps repeated edits to both documents in one request in one Journal entry", async () => {
    const id = await startCorrection();
    const revise = (file: string, find: string, replace: string) => modelWrite(replace, "memory_update_page_work", {
      path: `documents/${pageId}/${file}.md`, find, replace, change: replace, reason: "Refine the schedule.",
    });
    modelSequence(edit("goals"), revise("goals", "Walk a 10K.", "Walk a 12K."), edit("plan"),
      revise("plan", "Walk every Friday.", "Walk every Saturday."),
      revise("plan", "Walk every Saturday.", "Walk every Sunday."), modelResponse({ content: "Done." }));
    expect((await chat(id)).body).toContain("event: done");
    const journal = (await planFiles())[2]!;
    expect(journal.match(/^## /gmu)).toHaveLength(2);
    expect(journal.match(/^  - Change: /gmu)).toHaveLength(5);
    expect(journal).toContain("Your Goals — Walk a 12K.");
    expect(journal).toContain("Your Plan — Walk every Sunday.");
  });

  it("keeps updates from separate requests in separate dated entries", async () => {
    const id = await startCorrection();
    for (const document of ["goals", "plan"] as const) {
      modelSequence(edit(document), modelResponse({ content: "Saved." }));
      expect((await chat(id)).body).toContain("event: done");
    }
    expect((await planFiles())[2]!.match(/^## /gmu)).toHaveLength(3);
  });

  function appendCorrection() {
    return modelWrite("note", "memory_append_page_journal", {
      page_name: "Fitness", entry: correction, extend_entry_contains: null, show_change_notice: true,
    });
  }

  it.each(["goals", "plan"] as const)("recovers both missed edits after a Journal append, retrying %s first", async (first) => {
    const id = await startCorrection();
    const original = (await planFiles())[2]!.split(" - Starting snapshot")[1]!;
    modelSequence(edit("goals", true), edit("plan", true), appendCorrection(),
      edit(first), edit(first === "plan" ? "goals" : "plan"), modelResponse({ content: "Done." }));
    const result = await chat(id);
    expect(result.body).toContain("Edit 1 to Your Goals could not be applied");
    expect(result.body).toContain("Edit 1 to Your Plan could not be applied");
    expect(result.body).not.toContain("Your page files changed");
    expect(result.body).toContain("event: done");
    const [goals, plan, journal] = await planFiles();
    expect(goals).toContain("Walk a 10K.");
    expect(plan).toContain("Walk every Friday.");
    expect(journal!.split(correction)).toHaveLength(2);
    expect(journal!.split(" - Starting snapshot")).toEqual([expect.any(String), original]);
    expect((await conversation(id)).turn_failures).toBeUndefined();
  });

  it.each([true, false])("returns missed lines only after a current authorized read (read=%s)", async (read) => {
    const first = firstPlan();
    first.plan_edits[0]!.replace = "**Status:** Active\n\nTarget $600.\nStop at $600.";
    modelSequence(modelWrite("first", "memory_save_first_plan", first), modelResponse({ content: "Saved." }));
    const id = (await chat()).headers["x-conversation-id"] as string;
    const update = {
      path: `documents/${pageId}/plan.md`, find: "Target $600.", replace: "Target $720.",
      change: "Correct the target.", reason: "The owner revised the goal.",
    };
    const provider = modelSequence(
      modelWrite("read", "memory_read_expert_context", { include: [read ? "plan" : "goals"] }),
      modelWrite("partial", "memory_update_page_work", update),
      modelWrite("fixed", "memory_update_page_work", {
        ...update, additional_edits: [{ find: "Stop at $600.", replace: "Stop at $720." }],
      }), modelResponse({ content: "Saved." }));
    expect((await chat(id)).body).toContain("event: done");
    const { messages } = JSON.parse(String(provider.mock.calls.at(-1)?.[1]?.body)) as {
      messages: { tool_call_id?: string; content: string }[];
    };
    const { output } = JSON.parse(messages.find(m => m.tool_call_id === "partial")!.content);
    expect(output.message).not.toContain("$600");
    expect(output.details).toEqual(read ? { missed_lines: ["Stop at $600."] } : undefined);
    expect((await planFiles())[1]).toContain("Target $720.\nStop at $720.");
  });

  it("fits a 32K Retry Save after restart without replaying the failed attempt's large reads", async () => {
    const id = await startCorrection();
    const folder = path.join(root, "owner-memory", "documents", pageId);
    const plan = path.join(folder, "plan.md");
    const notes = "Keep every Friday checkpoint and the full schedule.\n".repeat(620);
    await writeFile(plan, await readFile(plan, "utf8") + "\n" + notes);
    const read = (key: string) => modelWrite(key, "memory_read_expert_context", {
      include: ["root", "instructions", "goals", "plan", "recent_journal"],
    });
    modelSequence(read("previous-read"), edit("goals"), edit("plan", true),
      modelResponse({ content: "Plan still pending." }));
    const partial = await chat(id);
    const { failure } = errorEvent(partial.body);
    expect(failure.page_save?.pending).toEqual({ plan: "Walk every Friday." });
    const transcript = (await conversation(id)).messages;
    expect(JSON.stringify(transcript)).toContain("previous-read");
    const [goals] = await planFiles();
    await app.close();
    app = (await buildServer(root)).app;

    const provider = modelSequence(edit("plan"), read("fresh-read"), modelResponse({ content: "Updated." }));
    const retry = await chat(id, failure);
    expect(retry.body).not.toContain("context_overflow");
    expect(retry.body).toContain("event: done");
    const { messages } = JSON.parse(String(provider.mock.calls.at(-1)?.[1]?.body)) as {
      messages: { tool_call_id?: string; content: string }[];
    };
    expect(messages.some(m => m.tool_call_id === "previous-read")).toBe(false);
    expect(messages.some(m => m.tool_call_id === "first")).toBe(true);
    const fresh = JSON.parse(messages.find(m => m.tool_call_id === "fresh-read")!.content);
    expect(fresh.output.files.find((file: { kind: string }) => file.kind === "plan").content).toContain(notes);
    expect(fresh.output.pending_save).toBeUndefined();
    const restored = await conversation(id);
    expect(restored.messages.slice(0, transcript.length)).toEqual(transcript);
    expect(restored.turn_failures).toBeUndefined();
    const [savedGoals, savedPlan, savedJournal] = await planFiles();
    expect(savedJournal!.match(/^## /gmu)).toHaveLength(2);
    expect(savedJournal).toContain(" - Your Goals and Your Plan updated");
    expect(savedGoals).toBe(goals);
    expect(savedPlan).toContain("Walk every Friday.");
    expect(savedPlan).toContain(notes);
  });

  it("keeps a reused balance pending until the missed checkpoint is addressed, even across restart", async () => {
    const id = await startCorrection();
    const file = `documents/${pageId}/plan.md`;
    const original = "Start $120. First $160.\nSaved $120.\nCheck after deposit: $160.\nReview weekly.";
    await writeFile(path.join(root, "owner-memory", file), original);
    const read = (key: string) => modelWrite(key, "memory_read_expert_context", { include: ["plan", "recent_journal"] });
    const update = {
      path: file, find: "Start $120. First $160.", replace: "Start $160. First $200.",
      additional_edits: [{ find: "Saved $120.", replace: "Saved $160." }],
      change: "Correct balances.", reason: "Owner corrected the start.",
    };
    modelSequence(edit("goals"), read("before"), modelWrite("partial", "memory_update_page_work", update),
      modelResponse({ content: "Pending." }));
    const partial = await chat(id);
    expect(partial.body).toContain("missed_lines");
    const { failure } = errorEvent(partial.body);
    const [goals, plan, journal] = await planFiles();
    expect(plan).toBe(original);
    expect(journal).toContain("Your Goals updated");
    await app.close();
    app = (await buildServer(root)).app;
    const provider = modelSequence(modelWrite("other-read", "memory_read_expert_context", { include: ["goals"] }),
      edit("goals"), read("resume"), modelWrite("unrelated", "memory_update_page_work", {
      ...update, find: "Review weekly.", replace: "Review monthly.", additional_edits: [],
    }), modelWrite("complete", "memory_update_page_work", {
      ...update, additional_edits: [...update.additional_edits, { find: "Check after deposit: $160.", replace: "Check after deposit: $200." }],
    }), modelResponse({ content: "Saved." }));
    const retry = await chat(id, failure);
    expect(retry.body).toContain("event: done");
    const { messages } = JSON.parse(String(provider.mock.calls.at(-1)?.[1]?.body)) as {
      messages: { tool_call_id?: string; content: string }[];
    };
    const result = (key: string) => JSON.parse(messages.find(m => m.tool_call_id === key)!.content).output;
    expect(result("other-read").pending_save.proposed_text_previews).toEqual({});
    expect(result("goals-retry")).toMatchObject({ code: "page_save_scope", saved_updates: 1, remaining_documents: ["plan"] });
    expect(result("resume").pending_save).toMatchObject({
      documents: ["plan"], automatic_entry_saved: true, amount_lines: { plan: [1, 2, 3] }, saved_updates: 1,
      proposed_text_previews: { plan: "Start $160. First $200.\n\nSaved $160." },
    });
    expect(result("unrelated").code).toBe("invalid_input");
    expect(result("complete")).toMatchObject({ saved_updates: 2, remaining_documents: [] });
    const saved = await planFiles();
    expect(saved[0]).toBe(goals);
    expect(saved[1]).toBe("Start $160. First $200.\nSaved $160.\nCheck after deposit: $200.\nReview weekly.");
    expect(saved[2]!.match(/^## /gmu)).toHaveLength(2);
    expect((await conversation(id)).turn_failures).toBeUndefined();
  });

  it("keeps a missed savings milestone pending across restart until the full correction succeeds", async () => {
    const first = firstPlan();
    first.plan_edits[0]!.replace = "**Status:** Active\n\nTarget $600.\nStop at $600.";
    modelSequence(modelWrite("first", "memory_save_first_plan", first), modelResponse({ content: "Saved." }));
    const id = (await chat()).headers["x-conversation-id"] as string;
    const before = await planFiles();
    const update = {
      path: `documents/${pageId}/plan.md`, find: "Target $600.", replace: "Target $720.",
      change: "Correct the target.", reason: "The owner revised the savings goal.",
    };
    modelSequence(modelWrite("partial", "memory_update_page_work", update),
      modelWrite("repeated", "memory_update_page_work", update));
    const result = await chat(id);
    const { failure } = errorEvent(result.body);
    expect(failure).toMatchObject({ retryable: true, reason: "page_save" });
    expect(result.body).not.toContain("event: done");
    expect(await planFiles()).toEqual(before);

    await app.close();
    app = (await buildServer(root)).app;
    modelSequence(modelWrite("complete", "memory_update_page_work", {
      ...update, additional_edits: [{ find: "Stop at $600.", replace: "Stop at $720." }],
    }), modelResponse({ content: "Updated." }));
    expect((await chat(id, failure)).body).toContain("event: done");
    const [, plan, journal] = await planFiles();
    expect(plan).toContain("Target $720.\nStop at $720.");
    expect(journal!.match(/ - Your Plan updated/gu)).toHaveLength(1);
    expect(journal!.split(" - Starting snapshot")[1]).toBe(before[2]!.split(" - Starting snapshot")[1]);
    expect((await conversation(id)).turn_failures).toBeUndefined();
  });

  it("retains only unfinished work across restart and does not replay the Journal correction", async () => {
    const id = await startCorrection();
    modelSequence(edit("goals", true), edit("plan", true), appendCorrection(), edit("plan"),
      modelResponse({ content: "Finished." }));
    const partial = await chat(id);
    const { failure } = errorEvent(partial.body);
    expect(failure).toMatchObject({ retryable: true, message: expect.stringContaining("Your Goals"),
      page_save: { draft: "Walk a 10K." } });
    expect(failure.message).toContain("Journal");
    const [, plan, journal] = await planFiles();
    expect(plan).toContain("Walk every Friday.");
    expect(journal).toContain(correction);
    await app.close();
    app = (await buildServer(root)).app;
    expect((await conversation(id)).turn_failures).toContainEqual(failure);
    const provider = modelSequence(modelWrite("resume", "memory_read_expert_context", { include: ["goals", "plan"] }),
      appendCorrection(), edit("plan"), edit("goals"), modelResponse({ content: "Done." }));
    const retry = await chat(id, failure);
    expect(retry.body).toContain("event: done");
    const { messages } = JSON.parse(String(provider.mock.calls[1]?.[1]?.body)) as {
      messages: { tool_call_id?: string; content: string }[];
    };
    const resumed = JSON.parse(messages.find(m => m.tool_call_id === "resume")!.content);
    expect(resumed.output.pending_save).toMatchObject({ documents: ["goals"], journal_saved: true });
    expect((await conversation(id)).turn_failures).toBeUndefined();
    const files = await planFiles();
    expect(files[0]).toContain("Walk a 10K.");
    expect(files[1]).toBe(plan);
    expect(files[2]!.split(correction)).toHaveLength(2);
    expect((await chat(id, failure)).statusCode).toBe(409);
    expect(await planFiles()).toEqual(files);
  });

  it("keeps a rejected edit pending when a first-plan call only finds the old snapshot", async () => {
    const id = await startCorrection();
    const before = await planFiles();
    modelSequence(edit("plan", true), modelWrite("existing", "memory_save_first_plan", firstPlan()),
      modelResponse({ content: "Already saved." }));
    const { failure } = errorEvent((await chat(id)).body);
    expect(failure.page_save?.draft).toBe("Walk every Friday.");
    expect(await planFiles()).toEqual(before);
  });

  it("bounds repeated Goals failures and keeps the saved Journal out of the retry", async () => {
    const id = await startCorrection();
    const fetch = modelSequence(edit("goals", true), appendCorrection(), modelWrite("goals-miss-again",
      "memory_update_page_work", { path: `documents/${pageId}/goals.md`, find: "No match.", replace: "Walk a 10K.",
        change: "Change the goal.", reason: "Correct the event." }));
    const { failure } = errorEvent((await chat(id)).body);
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(failure.message).toContain("still unsaved");
    expect(failure.retryable).toBe(true);
    expect(failure.page_save?.pending).toEqual({ goals: "Walk a 10K." });
    expect((await planFiles())[2]!.split(correction)).toHaveLength(2);
  });

  it.each([2, 3])("preserves an independent change before provider call %i around a Journal append", async (at) => {
    const id = await startCorrection();
    const file = path.join(root, "owner-memory", "documents", pageId, "goals.md");
    const before = await planFiles();
    const steps = [edit("plan", true), appendCorrection(), edit("plan"), modelResponse({ content: "Done." })];
    let calls = 0;
    vi.stubGlobal("fetch", async () => {
      if (++calls === at) await writeFile(file, before[0] + "\nOwner edit.\n");
      return steps.shift()!;
    });
    const result = await chat(id);
    expect(errorEvent(result.body).failure).toMatchObject({ retryable: false, message: expect.stringContaining("changed") });
    const [goals, plan, journal] = await planFiles();
    expect(goals).toContain("Owner edit.");
    expect(plan).toBe(before[1]);
    expect(journal!.includes(correction)).toBe(at === 3);
  });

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
