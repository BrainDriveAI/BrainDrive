import { afterEach, describe, expect, it, vi } from "vitest";
import { ApprovalStore } from "./approval-store.js";

const proposal = {
  tool_call_id: "write-1",
  tool_name: "memory_write",
  summary: "Write a synthetic note",
  actor_id: "owner",
  correlation_id: "message-1",
};

afterEach(() => vi.useRealTimers());

describe("ApprovalStore", () => {
  it("records one decision before replying and returns that exact decision on replay", async () => {
    const store = new ApprovalStore();
    const approval = store.create(proposal);
    const id = approval.request.request_id;
    expect(store.resolve(id, "approved", "different-owner")).toEqual({ status: "forbidden" });
    const first = store.resolve(id, "approved", "owner");
    const outcome = await approval.decision;
    expect(outcome).toMatchObject({
      request_id: id, decided_by: "owner", decision: "approved", decided_at: expect.any(String),
    });
    expect(first).toEqual({ status: "resolved", outcome });
    expect(store.resolve(id, "approved", "owner")).toEqual(first);
    expect(store.resolve(id, "denied", "owner")).toEqual({ status: "conflict" });
    expect(store.resolve(id, "approved", "different-owner")).toEqual({ status: "forbidden" });
  });

  it("emits expiry and rejects a decision after the announced deadline", async () => {
    vi.useFakeTimers();
    const store = new ApprovalStore(100, 1000);
    const approval = store.create(proposal);
    expect(Date.parse(approval.request.expires_at) - Date.parse(approval.request.created_at)).toBe(100);
    vi.advanceTimersByTime(100);
    expect(await approval.decision).toMatchObject({ decision: "expired" });
    expect(store.resolve(approval.request.request_id, "approved", "owner")).toEqual({ status: "conflict" });
    vi.advanceTimersByTime(1000);
    expect(store.resolve(approval.request.request_id, "approved", "owner")).toEqual({ status: "not_found" });
  });

  it("checks the deadline even if the timer has not yet run", async () => {
    vi.useFakeTimers();
    const store = new ApprovalStore(100);
    const approval = store.create(proposal);
    vi.setSystemTime(Date.parse(approval.request.expires_at));
    expect(store.resolve(approval.request.request_id, "approved", "owner")).toEqual({ status: "conflict" });
    expect(await approval.decision).toMatchObject({ decision: "expired" });
  });

  it("cancels a disconnected review and preserves an earlier terminal decision", async () => {
    const store = new ApprovalStore();
    const controller = new AbortController();
    const pending = store.create(proposal, controller.signal);
    const decided = store.create(proposal, controller.signal);
    const original = store.resolve(decided.request.request_id, "denied", "owner");
    controller.abort();
    expect(await pending.decision).toMatchObject({ decision: "cancelled" });
    expect(store.resolve(pending.request.request_id, "approved", "owner")).toEqual({ status: "conflict" });
    expect(await decided.decision).toMatchObject({ decision: "denied" });
    expect(store.resolve(decided.request.request_id, "denied", "owner")).toEqual(original);
  });
});
