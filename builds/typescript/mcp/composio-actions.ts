import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { z } from "zod";
import type { OwnerAction } from "./owner-actions.js";

const origin = "https://backend.composio.dev";
const calendar = "GOOGLECALENDAR_CREATE_EVENT";
const mail = "GMAIL_SEND_EMAIL";

export function composioRequest(action: OwnerAction) {
  return action.kind === "calendar"
    ? { name: calendar, arguments: {
      calendar_id: "primary", summary: action.title, timezone: action.timezone,
      start_datetime: `${action.date}T${action.time}:00`, event_duration_minutes: 30,
      visibility: "private", transparency: "transparent", attendees: [],
      exclude_organizer: true, create_meeting_room: false, send_updates: "none",
    } }
    : { name: mail, arguments: {
      recipient_email: action.recipient, subject: action.subject, body: action.body,
      is_html: false, include_signature: false,
    } };
}

export function confirmReceipt(action: OwnerAction, payload: unknown) {
  const { data } = z.object({ successful: z.literal(true), data: z.unknown() }).parse(payload);
  if (action.kind === "email") {
    z.object({ id: z.string().min(1), labelIds: z.array(z.string()).refine(labels => labels.includes("SENT")) }).parse(data);
  } else {
    z.object({ response_data: z.object({
      id: z.string().min(1), status: z.literal("confirmed"), visibility: z.literal("private"),
      summary: z.literal(action.title), attendees: z.array(z.unknown()).max(0).optional(),
      start: z.object({ dateTime: z.string().startsWith(`${action.date}T${action.time}:`) }),
    }) }).parse(data);
  }
}

// Keep provider credentials and MCP protocol details out of the model and tool results.
export async function connectComposio(key: string, user: string, calendarConfig: string, gmailConfig: string) {
  const response = await fetch(origin + "/api/v3.1/tool_router/session", {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(15000),
    headers: { "x-api-key": key, "content-type": "application/json" },
    body: JSON.stringify({
      user_id: user, auth_configs: { googlecalendar: calendarConfig, gmail: gmailConfig },
      toolkits: { enable: ["googlecalendar", "gmail"] },
      tools: { googlecalendar: { enable: [calendar] }, gmail: { enable: [mail] } },
      instant: false, proxy_execute: { enable: false }, manage_connections: { enable: false },
      workbench: { enable: false }, preload: { tools: "all" }, search: { enable: false },
      execute: { enable_multi_execute: false },
    }),
  });
  if (!response.ok) throw Error("Connection session unavailable");
  const session = z.object({ mcp: z.object({ url: z.url() }) }).parse(await response.json());
  const url = new URL(session.mcp.url);
  if (url.origin !== origin) throw Error("Unexpected connection origin");
  const client = new Client({ name: "owner-connection", version: "0.1.0" });
  const transport = new StreamableHTTPClientTransport(url, {
    fetch: (target, init) => {
      if (String(target) !== url.href || init?.method !== "POST") {
        return Promise.resolve(new Response(null, { status: 405 }));
      }
      const headers = new Headers(init.headers);
      headers.set("x-api-key", key);
      return fetch(url, { ...init, headers, redirect: "error", signal: AbortSignal.timeout(20000) });
    },
  });
  try {
    await client.connect(transport);
    const list = await client.listTools();
    if (list.nextCursor || list.tools.length !== 2 ||
        ![calendar, mail].every(name => list.tools.some(t => t.name === name))) {
      throw Error("Unexpected connection tools");
    }
  } catch {
    await client.close();
    throw Error("Connection discovery failed");
  }
  return {
    close: () => client.close(),
    async dispatch(action: OwnerAction) {
      const result = await client.callTool(composioRequest(action));
      if (result.isError) throw Error("Connection action failed");
      const first = Array.isArray(result.content) ? result.content[0] : undefined;
      confirmReceipt(action, result.structuredContent ?? JSON.parse(first?.text ?? "null"));
    },
  };
}
