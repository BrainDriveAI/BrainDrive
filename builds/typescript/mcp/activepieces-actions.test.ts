import { expect, it, vi } from "vitest";
import { activepiecesRequest, confirmAction, connectActivepieces, verifyConnection } from "./activepieces-actions.js";
import { ownerActions } from "./owner-actions.js";
import { requiresToolApproval } from "../auth/authorize.js";

const ids = { calendar: "calendar1", email: "gmail1" };
const dinner = { kind: "calendar", title: "Rice", date: "2027-01-06", time: "18:30", timezone: "America/New_York" } as const;
const email = { kind: "email", recipient: "owner@example.test", subject: "List", body: "Rice" } as const;
const success = (data: unknown) => "✅ Action completed (run test).\n\n" + JSON.stringify(data);

it("uses only the configured project actions and discloses calendar visibility", () => {
  const tools = ownerActions({ provider: "Activepieces", recipient: email.recipient, timezone: dinner.timezone,
    calendarVisibility: "default" }, vi.fn());
  expect(tools.every(t => requiresToolApproval(t, "auto-approve"))).toBe(true);
  expect(tools[0].approvalSummary!({ title: dinner.title, date: dinner.date, time: dinner.time })).toContain("default visibility");
  expect(activepiecesRequest(email, ids)).toEqual({
    pieceName: "@activepieces/piece-gmail", actionName: "send_email", connectionExternalId: ids.email,
    input: { receiver: [email.recipient], subject: "List", body: "Rice", body_type: "plain_text", draft: false },
  });
  expect(activepiecesRequest(dinner, ids)).toMatchObject({
    pieceName: "@activepieces/piece-google-calendar", actionName: "create_google_calendar_event",
    connectionExternalId: ids.calendar, input: { calendar_id: "primary", title: "Rice", attendees: [],
      start_date_time: "2027-01-06T23:30:00.000Z", end_date_time: "2027-01-07T00:00:00.000Z",
      send_notifications: "none", create_meet_link: false },
  });
  expect(activepiecesRequest({ ...dinner, date: "2027-07-01" }, ids).input).toMatchObject({
    start_date_time: "2027-07-01T22:30:00.000Z",
  });
  for (const [date, time] of [["2027-03-14", "02:30"], ["2027-11-07", "01:30"]]) {
    expect(() => activepiecesRequest({ ...dinner, date, time }, ids)).toThrow();
  }
});

it("rejects missing, mismatched and inactive project connections", () => {
  const row = '- externalId: gmail1 | displayName: "Gmail" | piece: @activepieces/piece-gmail | status: ACTIVE | scope: PROJECT';
  verifyConnection(row, "email", ids.email);
  for (const text of ["", row.replace("ACTIVE", "ERROR"), row.replace("gmail1", "other"), row.replace("PROJECT","PLATFORM")]) {
    expect(() => verifyConnection(text, "email", ids.email)).toThrow();
  }
});

it("requires a matching Google receipt inside a successful run", () => {
  confirmAction(email, success({ data: { id: "mail", labelIds: ["SENT"] } }));
  const event = { id: "123", summary: "Rice", status: "confirmed",
    start: { dateTime: "2027-01-06T18:30:00-05:00" }, end: { dateTime: "2027-01-06T19:00:00-05:00" } };
  confirmAction(dinner, success(event));
  for (const change of [{ summary: "Other" }, { attendees: [{}] }, { status: "cancelled" }, { end: event.start }]) {
    expect(() => confirmAction(dinner, success({ ...event, ...change }))).toThrow();
  }
  expect(() => confirmAction(email, success({ data: { id: "draft", labelIds: ["DRAFT"] } }))).toThrow();
  expect(() => confirmAction(dinner, JSON.stringify(event))).toThrow();
});

it("keeps project grants on the configured origin and serializes refresh", async () => {
  const { projectToken } = await import("./activepieces-oauth.js");
  const grant = { endpoint: "https://example.test/mcp", accessToken: "old", refreshToken: "initial",
    expiresAt: 0, clientId: "test" };
  const save = vi.fn(async (_json: string) => {});
  const request = vi.fn(async (_target: unknown, _init?: RequestInit) => Response.json({
    access_token: "updated", token_type: "Bearer", expires_in: 600, refresh_token: "rotated",
  }));
  vi.stubGlobal("fetch", request);
  try {
    expect(() => projectToken("https://other.test/mcp", grant, save)).toThrow();
    const token = projectToken(grant.endpoint, grant, save);
    expect(await Promise.all([token(), token()])).toEqual(["updated", "updated"]);
    expect(request).toHaveBeenCalledTimes(1);
    expect(String(request.mock.calls[0][0])).toBe("https://example.test/token");
    expect(request.mock.calls[0][1]?.redirect).toBe("error");
    expect(JSON.parse(save.mock.calls[0][0]).refreshToken).toBe("rotated");
  } finally {
    vi.unstubAllGlobals();
  }
});

it("discovers both bindings, dispatches only the approved inputs and never retries a lost receipt", async () => {
  const writes: unknown[] = [];
  const endpoint = "https://example.test/mcp";
  const request = vi.fn(async (url: string, init: RequestInit) => {
    expect(url).toBe(endpoint);
    expect(init.redirect).toBe("error");
    expect(new Headers(init.headers).get("Authorization")).toBe("Bearer fixture");
    const { method, id, params } = JSON.parse(String(init.body));
    const reply = (result: unknown) => Response.json({ jsonrpc: "2.0", id, result });
    const text = (value: string) => reply({ content: [{ type: "text", text: value }] });
    if (method === "initialize") return reply({
      protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "test", version: "1" },
    });
    if (method === "notifications/initialized") return new Response(null, { status: 202 });
    if (method === "tools/list") return reply({ tools: [
      { name: "ap_run_action", inputSchema: { type: "object" } },
      { name: "unrelated_action", inputSchema: { type: "object" } },
    ] });
    expect(method).toBe("tools/call");
    const args = params.arguments;
    const connection = args.pieceName.endsWith("gmail") ? ids.email : ids.calendar;
    if (params.name === "ap_list_connections") {
      return text(`- externalId: ${connection} | displayName: "Test" | piece: ${args.pieceName} | status: ACTIVE | scope: PROJECT`);
    }
    if (params.name === "ap_get_piece_props") return text(`"${args.pieceName}/${args.actionOrTriggerName}"`);
    expect(params.name).toBe("ap_run_action");
    writes.push(args);
    if (writes.length > 2) return text("No receipt");
    return text(success(connection === ids.email ? { data: { id: "m", labelIds: ["SENT"] } } : {
      id: "e", status: "confirmed", summary: "Rice", start: { dateTime: args.input.start_date_time },
      end: { dateTime: args.input.end_date_time },
    }));
  });
  vi.stubGlobal("fetch", request);
  try {
    const client = await connectActivepieces(endpoint, ids, async () => "fixture");
    try {
      expect(writes).toEqual([]);
      await client.dispatch(dinner);
      await client.dispatch(email);
      expect(writes).toEqual([activepiecesRequest(dinner, ids), activepiecesRequest(email, ids)]);
      await expect(client.dispatch({ ...email, subject: "Another list" })).rejects.toThrow(/receipt/);
      expect(writes).toHaveLength(3);
    } finally {
      await client.close();
    }
  } finally {
    vi.unstubAllGlobals();
  }
});
