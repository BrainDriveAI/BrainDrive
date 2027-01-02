import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { ownerActions } from "../mcp/owner-actions.js";
import { buildServer } from "./server.js";

it("binds connection tools to distinct installed pages and instances, independently of page name", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "connected-page-"));
  const memory = path.join(root, "memory-root");
  vi.stubEnv("PAA_AUTH_MODE", "local");
  vi.stubEnv("BRAINDRIVE_CONTEXT_WINDOW_TOKENS", "32768");
  vi.stubEnv("PAA_MEMORY_ROOT", memory);
  vi.stubEnv("PAA_SECRETS_HOME", path.join(root, "secrets"));
  vi.stubEnv("PAA_AUTH_BOOTSTRAP_TOKEN", undefined);
  const dispatch = vi.fn();
  const tools = ownerActions({ provider: "Test", recipient: "owner@example.test", timezone: "UTC" }, dispatch);
  let app: Awaited<ReturnType<typeof buildServer>>["app"] | undefined;
  try {
    await mkdir(path.join(root, "adapters"));
    await symlink(path.resolve("memory"), path.join(root, "memory"), "junction");
    await writeFile(path.join(root, "config.json"), JSON.stringify({
      auth_mode: "local", memory_root: memory, provider_adapter: "openai-compatible", tool_sources: [],
      default_always_send_tools: tools.map(t => t.name),
    }));
    await writeFile(path.join(root, "adapters/openai-compatible.json"), JSON.stringify({
      base_url: "https://fixture.test/v1", provider_id: "fixture", model: "fixture",
      api_key_env: "TEST_PROVIDER_API_KEY", model_context_limits: { fixture: 32768 },
    }));
    app = (await buildServer(root)).app;
    const payload = { identifier: "page-owner", password: "synthetic-local-test-password!" };
    const signup = await app.inject({ method: "POST", url: "/auth/signup", payload });
    const setupHeaders = { authorization: "Bearer " + signup.json().access_token };
    const page = await app.inject({ method: "POST", url: "/experts/pages", headers: setupHeaders });
    const pageId = page.json().id;
    const saved = await app.inject({ method: "POST", url: `/experts/pages/${pageId}/create`, headers: setupHeaders,
      payload: { name: "Custom page", description: "Fixture", instructions: "Plan meals." } });
    const instanceId = saved.json().expert_instance_id;
    expect(instanceId).toBeTruthy();
    const second = await app.inject({ method: "POST", url: "/experts/pages", headers: setupHeaders });
    const secondId = second.json().id;
    const secondExpert = await app.inject({ method: "POST", url: `/experts/pages/${secondId}/create`,
      headers: setupHeaders, payload: { name: "Other test", description: "Fixture", instructions: "Plan meals." } });
    const secondTools = tools.map(t => ({ ...t, description: "Second installation" }));
    const other = (await app.inject({ method: "GET", url: "/projects", headers: setupHeaders }))
      .json().projects.find((p: { name: string }) => p.name === "Fitness").id;
    await app.close();
    for (const target of [instanceId, crypto.randomUUID()]) {
      app = (await buildServer(root, [
        { pageId, instanceId: target, tools },
        { pageId: secondId, instanceId: secondExpert.json().expert_instance_id, tools: secondTools },
      ])).app;
      const token = (await app.inject({ method: "POST", url: "/auth/login", payload })).json().access_token;
      expect(app.hasRoute({ method: "GET", url: "/projects/:id/connections" })).toBe(false);
      const provider = vi.fn(async (_url: unknown, _init?: RequestInit) => new Response(
        'data: {"choices":[{"delta":{"content":"OK"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
        { headers: { "content-type": "text/event-stream" } },
      ));
      vi.stubGlobal("fetch", provider);
      for (const project of [pageId, secondId, other, undefined]) {
        const response = await app.inject({ method: "POST", url: "/message",
          headers: { authorization: "Bearer " + token }, payload: { content: "Hello", metadata: { project } } });
        expect(response.body).toContain("event: done");
        const request = JSON.parse(String(provider.mock.calls.at(-1)?.[1]?.body));
        for (const tool of tools) {
          const matches = request.tools.filter((t: { function: { name: string } }) => t.function.name === tool.name);
          const descriptions = matches.map((t: { function: { description: string } }) => t.function.description);
          expect(descriptions).toEqual(project === secondId ? ["Second installation"]
            : project === pageId && target === instanceId ? [tool.description] : []);
        }
      }
      vi.unstubAllGlobals();
      await app.close();
      app = undefined;
    }
    expect(dispatch).not.toHaveBeenCalled();
  } finally {
    await app?.close();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  }
});
