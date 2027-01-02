import { afterEach, expect, it, vi } from "vitest";
import { requiresToolApproval } from "../auth/authorize.js";
import type { ToolContext } from "../contracts.js";
import { brainDriveConnections } from "./braindrive-connections.js";

afterEach(() => vi.unstubAllGlobals());
const config = { origin: "http://127.0.0.1:5095", pageId: crypto.randomUUID(), instanceId: crypto.randomUUID(),
  source: "google-fixture" as const, keyFile: "outside" };
const key = "a".repeat(43);
const context = {} as ToolContext;
const tool = { name: "email_send_to_self", version: 1, binding: crypto.randomUUID(),
  inputSchema: { properties: { subject: {}, body: {} }, additionalProperties: false }, effect: "write", approval: "owner" };
const args = { subject: "Shopping list", body: "Two tomatoes" };

it("limits discovery, keeps keys out of chat, pins grants, and looks up the same request across restart", async () => {
  const receipt = { id: crypto.randomUUID(), binding: tool.binding, revision: 1, state: "awaiting_approval", source: config.source };
  const proposals: Record<string, unknown>[] = [];
  let connected = false;
  const transport = vi.fn(async (url: string, init: RequestInit) => {
    expect(init.redirect).toBe("error");
    switch (url.slice(config.origin.length)) {
      case "/developer/v1/sessions": return Response.json({ source: config.source, expires: Date.now() + 120000, token: "b".repeat(43) });
      case "/developer/v1/tools": return Response.json({ items: connected ? [tool] : [] });
      case "/developer/v1/calls":
        proposals.push(JSON.parse(String(init.body)));
        return Response.json(receipt);
      case "/developer/v1/activity": return Response.json({ items: [{ ...receipt, tool: tool.name }] });
      default: throw Error("Unexpected request");
    }
  });
  vi.stubGlobal("fetch", transport);
  const adapter = brainDriveConnections(config, key);
  expect(await adapter.discover()).toEqual([]);
  connected = true;
  const [email] = await adapter.discover();
  expect(requiresToolApproval(email, "auto-approve")).toBe(true);
  expect(await email.approvalSummary!(args)).toContain("Two tomatoes");
  await expect(email.execute(context, { ...args, recipient: "other@example.test" })).rejects.toThrow();
  const result = await email.execute(context, args);
  expect(result).toEqual({ simulated: true, status: "awaiting_approval", reference: receipt.id.slice(0, 8) });
  const [again] = await brainDriveConnections(config, key).discover();
  await again.execute(context, args);
  expect(proposals).toHaveLength(2);
  expect(proposals[0]).toEqual(proposals[1]);
  expect(proposals[0].binding).toBe(tool.binding);
  expect(JSON.stringify([email, result, await adapter.summary(), await adapter.status.execute(context, {})])).not.toContain(key);
  const [shopping] = await brainDriveConnections({ ...config, shoppingListOnly: true }, key).discover();
  await expect(shopping.execute(context, args)).rejects.toThrow();
  await expect(shopping.execute(context, { items: ["Broth\nExtra note"] })).rejects.toThrow();
  const list = { items: ["Tomatoes", "Broth"] };
  expect(await shopping.approvalSummary!(list)).toContain("Tomatoes\nBroth");
  await shopping.execute(context, list);
  expect(proposals.at(-1)?.arguments).toEqual({ subject: "Shopping list", body: "Tomatoes\nBroth" });
  connected = false;
  expect(await adapter.discover()).toEqual([]);
  expect(transport.mock.calls.every(([url]) => !url.includes("decision"))).toBe(true);
});

it("rejects a live service on a simulated binding and disallows remote origins", async () => {
  expect(() => brainDriveConnections({ ...config, origin: "https://example.test" }, key)).toThrow();
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ source: "google", token: key, expires: Date.now() + 90000 })));
  const adapter = brainDriveConnections(config, key);
  await expect(adapter.discover()).rejects.toThrow();
  expect(await adapter.summary()).toMatchObject({ unavailable: true, services: [] });
});
