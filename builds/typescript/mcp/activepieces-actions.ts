import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { z } from "zod";
import type { OwnerAction } from "./owner-actions.js";

type Connections = Record<OwnerAction["kind"], string>;
const pieces = { calendar: "@activepieces/piece-google-calendar", email: "@activepieces/piece-gmail" };
const actions = { calendar: "create_google_calendar_event", email: "send_email" };

export function verifyConnection(text: string, kind: OwnerAction["kind"], id: string) {
  const match = text.split("\n").some(line =>
    line.startsWith(`- externalId: ${id} | `) &&
    line.endsWith(`| piece: ${pieces[kind]} | status: ACTIVE | scope: PROJECT`));
  if (!match) throw Error("Expected project connection is unavailable");
}

// Resolve wall time without depending on the workstation's timezone. Reject DST gaps and folds.
function startInstant(action: Extract<OwnerAction, { kind: "calendar" }>) {
  const wall = Date.parse(`${action.date}T${action.time}:00Z`);
  const formatter = new Intl.DateTimeFormat("en-GB", {
    timeZone: action.timezone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  });
  function local(instant: number) {
    const p = Object.fromEntries(formatter.formatToParts(instant).map(({ type, value }) => [type, value]));
    return Date.parse(`${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:00Z`);
  }
  const candidates = new Set<number>();
  for (const sample of [wall - 86400000, wall, wall + 86400000]) {
    const instant = wall - (local(sample) - sample);
    if (local(instant) === wall) candidates.add(instant);
  }
  if (candidates.size !== 1) throw Error("Ambiguous or nonexistent local time");
  return [...candidates][0];
}

const duration = 30 * 60 * 1000;
export function activepiecesRequest(action: OwnerAction, ids: Connections) {
  const binding = {
    pieceName: pieces[action.kind], actionName: actions[action.kind], connectionExternalId: ids[action.kind],
  };
  if (action.kind === "email") {
    return { ...binding, input: {
      receiver: [action.recipient], subject: action.subject, body_type: "plain_text", body: action.body, draft: false,
    } };
  }
  const start = startInstant(action);
  return { ...binding, input: {
    calendar_id: "primary", title: action.title, start_date_time: new Date(start).toISOString(),
    end_date_time: new Date(start + duration).toISOString(), attendees: [], send_notifications: "none",
    create_meet_link: false,
  } };
}

export function confirmAction(action: OwnerAction, text: string) {
  const match = /^✅ [^\n]+ completed \(run [\w-]+\)\.\n\n([\s\S]+)$/u.exec(text);
  if (!match) throw Error("Missing action receipt");
  const payload: unknown = JSON.parse(match[1]);
  if (action.kind === "email") {
    z.object({ data: z.object({
      id: z.string().min(1), labelIds: z.array(z.string()).refine(labels => labels.includes("SENT")),
    }) }).parse(payload);
    return;
  }
  const start = startInstant(action);
  const at = (ms: number) => z.object({ dateTime: z.string().refine(value => Date.parse(value) === ms) });
  z.object({
    id: z.string().min(1), status: z.literal("confirmed"), summary: z.literal(action.title),
    attendees: z.array(z.unknown()).max(0).optional(), start: at(start), end: at(start + duration),
  }).parse(payload);
}

export async function connectActivepieces(endpoint: string, ids: Connections, token: () => Promise<string>) {
  const url = new URL(endpoint);
  if (url.protocol !== "https:" || endpoint !== url.origin + "/mcp") throw Error("Expected project MCP URL");
  const client = new Client({ name: "BrainDrive Weekly Dinner", version: "0.1.0" });
  const transport = new StreamableHTTPClientTransport(url, {
    fetch: async (target, init) => {
      if (String(target) !== endpoint || init?.method !== "POST") return new Response(null, { status: 405 });
      const headers = new Headers(init.headers);
      headers.set("Authorization", "Bearer " + await token());
      return fetch(endpoint, { ...init, headers, redirect: "error", signal: AbortSignal.timeout(30000) });
    },
  });
  async function call(name: string, args: Record<string, unknown>) {
    const result = await client.callTool({ name, arguments: args });
    if (result.isError) throw Error("Action unavailable");
    return z.tuple([z.object({ type: z.literal("text"), text: z.string() })]).parse(result.content)[0].text;
  }
  try {
    await client.connect(transport);
    const { tools } = await client.listTools();
    if (!tools.some(t => t.name === "ap_run_action")) throw Error("Missing run action");
    for (const kind of ["calendar", "email"] as const) {
      const pieceName = pieces[kind];
      verifyConnection(await call("ap_list_connections", { pieceName, status: ["ACTIVE"] }), kind, ids[kind]);
      const schema = await call("ap_get_piece_props", { pieceName, actionOrTriggerName: actions[kind], type: "action" });
      if (!schema.includes(`"${pieceName}/${actions[kind]}"`)) throw Error("Missing action");
    }
  } catch {
    await client.close();
    throw Error("Activepieces discovery failed");
  }
  return {
    close: () => client.close(),
    async dispatch(action: OwnerAction) {
      confirmAction(action, await call("ap_run_action", activepiecesRequest(action, ids)));
    },
  };
}
