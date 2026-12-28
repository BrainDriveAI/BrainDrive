import { describe, expect, it, vi } from "vitest";
import { requiresToolApproval } from "../auth/authorize.js";
import type { ToolContext } from "../contracts.js";
import { ownerActions } from "./owner-actions.js";

const config = { recipient: "owner@example.test", timezone: "America/New_York", provider: "Test" };
const mail = { subject: "Groceries", body: "Two onions" };
const dinner = { title: "Soup", date: "2027-01-05", time: "18:30" };
const context = {} as ToolContext;

describe("owner connection actions", () => {
  it("reviews exact destinations and content even in auto-approve mode", async () => {
    const [calendar, email] = ownerActions(config, vi.fn());
    for (const action of [calendar, email]) expect(requiresToolApproval(action, "auto-approve")).toBe(true);
    expect(await calendar.approvalSummary!(dinner)).toContain("2027-01-05 18:30 America/New_York");
    expect(await email.approvalSummary!(mail)).toContain("owner@example.test");
    expect(await email.approvalSummary!(mail)).toContain("Two onions");
  });

  it("rejects invalid dates, additional recipients and overrides before calling the provider", async () => {
    const send = vi.fn();
    const [calendar, email] = ownerActions(config, send);
    await expect(calendar.execute(context, { ...dinner, date: "2027-02-29" })).rejects.toThrow();
    await expect(calendar.execute(context, { ...dinner, attendees: ["other"] })).rejects.toThrow();
    await expect(email.execute(context, { ...mail, cc: "other@example.test" })).rejects.toThrow();
    await expect(email.execute(context, { ...mail, subject: "a\nb" })).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
  });

  it("suppresses repeat submissions and hides provider errors", async () => {
    const send = vi.fn().mockRejectedValue(Error("private transport details"));
    const [, email] = ownerActions(config, send);
    await expect(email.execute(context, mail)).rejects.toThrow(/unknown/i);
    await expect(email.execute(context, mail)).rejects.toThrow(/already/i);
    expect(send).toHaveBeenCalledTimes(1);
  });
});
