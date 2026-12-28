import { expect, it, vi } from "vitest";
import { composioRequest, confirmReceipt, connectComposio } from "./composio-actions.js";

const email = { kind: "email", subject: "Tuesday", body: "Onions", recipient: "owner@example.test" } as const;
const event = { kind: "calendar", title: "Soup", date: "2027-01-05", time: "18:30", timezone: "America/New_York" } as const;

it("fixes destinations and disables invitations, meeting links and signatures", () => {
  expect(composioRequest(email)).toEqual({ name: "GMAIL_SEND_EMAIL", arguments: {
    subject: "Tuesday", body: "Onions", recipient_email: email.recipient, is_html: false, include_signature: false,
  } });
  expect(composioRequest(event).arguments).toMatchObject({
    start_datetime: "2027-01-05T18:30:00", calendar_id: "primary", visibility: "private",
    attendees: [], create_meeting_room: false, send_updates: "none", exclude_organizer: true,
  });
});

it("requires provider confirmation beyond a successful transport", () => {
  const sent = { successful: true, data: { id: "message", labelIds: ["SENT"] } };
  confirmReceipt(email, sent);
  expect(() => confirmReceipt(email, { ...sent, successful: false })).toThrow();
  expect(() => confirmReceipt(email, { successful: true, data: { id: "draft", labelIds: ["DRAFT"] } })).toThrow();
  const confirmed = { successful: true, data: { response_data: {
    id: "event", summary: "Soup", start: { dateTime: "2027-01-05T18:30:00-05:00" },
    status: "confirmed", visibility: "private",
  } } };
  confirmReceipt(event, confirmed);
  expect(() => confirmReceipt({ ...event, time: "19:00" }, confirmed)).toThrow();
});

it("never forwards the key to an alternate MCP origin", async () => {
  const fetch = vi.fn().mockResolvedValue(Response.json({ mcp: { url: "https://other.example.test/" } }));
  vi.stubGlobal("fetch", fetch);
  try {
    await expect(connectComposio("fixture", "user", "calendar", "mail")).rejects.toThrow(/origin/);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0][1].redirect).toBe("error");
  } finally {
    vi.unstubAllGlobals();
  }
});
