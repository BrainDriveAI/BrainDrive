// Server-side adapter for a single installation. The REST client cannot approve a request.
import { createHash } from "node:crypto";
import { z } from "zod";
import type { ToolDefinition } from "../contracts.js";
import { ToolExecutionFailure } from "../tool-error.js";
import { email, event } from "./owner-actions.js";

const calendar = "calendar_create_event";
const mail = "email_send_to_self";
const name = z.enum([calendar, mail]);
const entry = z.object({
  name, binding: z.uuid(), version: z.literal(1), approval: z.literal("owner"), effect: z.literal("write"),
  inputSchema: z.object({ properties: z.record(z.string(), z.unknown()), additionalProperties: z.literal(false) }),
});
// A planner can offer a narrower tool than the general email capability.
// The owner sees the exact rendered text before it leaves the host.
const groceries = z.strictObject({
  items: z.array(z.string().trim().min(1).max(72).regex(/^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+$/u)
    .describe("One grocery item including quantity. No meal names, dates, notes or personal information."))
    .min(1).max(80),
});
const source = z.enum(["google", "google-fixture"]);
const receipt = z.object({
  source, id: z.uuid(), binding: z.uuid(), revision: z.literal(1),
  state: z.enum(["awaiting_approval", "dispatch", "event_confirmed", "email_sent", "declined", "revoked", "expired", "unknown", "canceled"]),
});
export const connectionSettings = z.strictObject({
  origin: z.string().regex(/^http:\/\/127\.0\.0\.1:[1-9]\d{3,4}$/).refine(s => URL.canParse(s)),
  shoppingListOnly: z.boolean().optional(), source, pageId: z.uuid(), instanceId: z.uuid(), keyFile: z.string().min(1),
});

export function brainDriveConnections(config: z.infer<typeof connectionSettings>, key: string) {
  const { origin, source: expected, pageId, instanceId } = connectionSettings.parse(config);
  z.string().regex(/^[\w-]{43}$/).parse(key);
  const simulated = expected === "google-fixture";
  let session: { token: string; expires: number } | undefined;
  async function request(token: string, path: string, body?: object) {
    const response = await fetch(origin + "/developer/v1/" + path, {
      method: body ? "POST" : "GET", redirect: "error", signal: AbortSignal.timeout(4000),
      headers: { authorization: "Bearer " + token, ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!response.ok) {
      if (response.status === 401) session = undefined;
      throw Error("Connections unavailable");
    }
    return response.json();
  }
  async function api(path: string, body?: object) {
    if (!session || session.expires < Date.now() + 10000) {
      session = z.object({ source: z.literal(expected), expires: z.number(), token: z.string().length(43) })
        .parse(await request(key, "sessions", { user: "owner" }));
    }
    return request(session.token, path, body);
  }
  async function discover() {
    const { items } = z.object({ items: z.array(entry).max(2) }).parse(await api("tools"));
    if (new Set(items.map(i => i.name)).size !== items.length) throw Error("Duplicate service");
    return items;
  }
  async function activity() {
    const { items } = z.object({ items: z.array(receipt.extend({ source: z.literal(expected), tool: name })) })
      .parse(await api("activity"));
    return items.map(r => ({ reference: r.id.slice(0, 8), state: r.state, tool: r.tool }));
  }
  const status: ToolDefinition = {
    name: "connection_receipts", description: "Check recent BrainDrive Connections requests, newest first. Only event_confirmed or email_sent confirms a write. Never repeat pending or uncertain requests.",
    requiresApproval: false, readOnly: true, userReplacement: true,
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    async execute() { return { simulated, receipts: await activity() }; },
  };
  function proposal(item: z.infer<typeof entry>): ToolDefinition {
    const isEvent = item.name === calendar;
    const listOnly = !isEvent && config.shoppingListOnly;
    const schema = isEvent ? event : email;
    const inputSchema = z.toJSONSchema(schema, { target: "draft-7" });
    if (Object.keys(item.inputSchema.properties).sort().join() !== Object.keys(inputSchema.properties ?? {}).sort().join())
      throw Error("Unsupported service fields");
    function parse(input: Record<string, unknown>) {
      const list = listOnly ? groceries.safeParse(input) : undefined;
      if (list && !list.success) throw new ToolExecutionFailure("invalid_input", "Provide an array of grocery items only.");
      const result = schema.safeParse(list?.success ? { subject: "Shopping list", body: list.data.items.join("\n") } : input);
      if (!result.success) throw new ToolExecutionFailure("invalid_input", "Check the details. The destination is fixed.");
      return result.data;
    }
    return {
      name: item.name, requiresApproval: true, approvalPolicy: "always", readOnly: false, userReplacement: true,
      description: "BrainDrive Connections. Request review of " + (isEvent
        ? "one private 30-minute event, no guests. Use YYYY-MM-DD and HH:mm in America/New_York."
        : listOnly ? "a shopping list emailed to the owner. Supply only grocery items and quantities. Omit pantry items and private details."
        : "one plain text email to the connected owner only.") + " Awaiting approval means the owner must open Review requests.",
      inputSchema: listOnly ? z.toJSONSchema(groceries, { target: "draft-7" }) : inputSchema,
      approvalSummary(input) {
        const d = parse(input);
        return (simulated ? "Simulation · " : "") + "Share with BrainDrive Connections for review?\n" +
          ("title" in d ? d.title + " · " + d.date + " " + d.time + " New York time · 30 minutes · Private · No guests"
            : "Email to yourself · " + d.subject + "\n" + d.body) +
          "\nYou’ll make the final decision in Connections.";
      },
      async execute(_context, input) {
        const args = parse(input);
        // The same proposal on this binding resolves to its original receipt, even after restart.
        const bytes = createHash("sha256").update(JSON.stringify([pageId, instanceId, item.binding, item.name, args])).digest();
        bytes[6] = (bytes[6] & 15) | 128;
        bytes[8] = (bytes[8] & 63) | 128;
        const hex = bytes.toString("hex");
        const intent = [hex.slice(0,8), hex.slice(8,12), hex.slice(12,16), hex.slice(16,20), hex.slice(20,32)].join("-");
        try {
          const result = receipt.parse(await api("calls", { intent, binding: item.binding, name: item.name, version: 1, arguments: args }));
          if (result.source !== expected || result.binding !== item.binding ||
            result.state === (isEvent ? "email_sent" : "event_confirmed")) throw Error();
          return { simulated, status: result.state, reference: result.id.slice(0, 8) };
        } catch {
          throw new ToolExecutionFailure("execution_failed", "Could not confirm. Check Connections before making another request.", false);
        }
      },
    };
  }
  return {
    pageId, instanceId, tools: [], status,
    async discover() { return (await discover()).map(proposal); },
    async summary() {
      const url = origin + "/google/";
      try {
        const services = (await discover()).map(i => i.name);
        const receipts = await activity();
        return { url, simulated, services, receipts };
      } catch {
        return { url, simulated, unavailable: true, services: [], receipts: [] };
      }
    },
  };
}
