import { randomUUID } from "node:crypto";
import type { ApprovalOutcome, ApprovalRequest, ApprovalSubmission } from "../contracts.js";

type Pending = {
  request: ApprovalRequest;
  finish: (outcome: ApprovalOutcome) => void;
};

type Resolution =
  | { status: "resolved"; outcome: ApprovalOutcome }
  | { status: "not_found" | "forbidden" | "conflict" };

const MINUTE = 60_000;

export class ApprovalStore {
  private readonly pending = new Map<string, Pending>();
  private readonly completed = new Map<string, ApprovalOutcome>();

  constructor(
    private readonly pendingMs = 5 * MINUTE,
    private readonly retryMs = 15 * MINUTE,
  ) {}

  create(input: Pick<ApprovalRequest, "actor_id" | "tool_call_id" | "tool_name" | "summary" | "correlation_id">, signal?: AbortSignal) {
    const now = Date.now();
    const request: ApprovalRequest = {
      ...input,
      request_id: randomUUID(),
      status: "pending",
      created_at: new Date(now).toISOString(),
      expires_at: new Date(now + this.pendingMs).toISOString(),
    };
    const decision = new Promise<ApprovalOutcome>((resolve) => {
      const expire = () => this.settle(request, "expired");
      const cancel = () => this.settle(request, "cancelled");
      const timer = setTimeout(expire, this.pendingMs);
      timer.unref();
      this.pending.set(request.request_id, {
        request,
        finish: (outcome) => {
          clearTimeout(timer);
          signal?.removeEventListener("abort", cancel);
          resolve(outcome);
        },
      });
      if (signal?.aborted) cancel();
      else signal?.addEventListener("abort", cancel, { once: true });
    });
    return { request, decision };
  }

  resolve(requestId: string, decision: ApprovalSubmission, actorId: string, reason?: string): Resolution {
    const pending = this.pending.get(requestId);
    const completed = this.completed.get(requestId);
    if (completed) {
      if (completed.actor_id !== actorId) return { status: "forbidden" };
      return completed.decision === decision
        ? { status: "resolved", outcome: completed }
        : { status: "conflict" };
    }
    if (!pending) return { status: "not_found" };
    if (pending.request.actor_id !== actorId) return { status: "forbidden" };
    if (Date.now() >= Date.parse(pending.request.expires_at)) {
      this.settle(pending.request, "expired");
      return { status: "conflict" };
    }
    return { status: "resolved", outcome: this.settle(pending.request, decision, actorId, reason) };
  }

  private settle(request: ApprovalRequest, decision: ApprovalOutcome["decision"], decidedBy?: string, reason?: string): ApprovalOutcome {
    const outcome: ApprovalOutcome = {
      request_id: request.request_id,
      actor_id: request.actor_id,
      correlation_id: request.correlation_id,
      decided_at: new Date().toISOString(),
      decision,
      ...(decidedBy ? { decided_by: decidedBy } : {}),
      ...(reason ? { reason } : {}),
    };
    const pending = this.pending.get(request.request_id);
    if (pending) {
      this.pending.delete(request.request_id);
      this.completed.set(request.request_id, outcome);
      setTimeout(() => this.completed.delete(request.request_id), this.retryMs).unref();
      pending.finish(outcome);
    }
    return outcome;
  }
}
