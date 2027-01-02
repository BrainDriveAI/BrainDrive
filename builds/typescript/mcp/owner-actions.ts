import { createHash } from "node:crypto";
import { z } from "zod";
import type { ToolDefinition } from "../contracts.js";
import { ToolExecutionFailure } from "../tool-error.js";

const line = z.string().trim().min(1).max(120).regex(/^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+$/u);
export const event = z.strictObject({
  title: line,
  date: z.iso.date(),
  time: z.iso.time({ precision: -1 }),
});
export const email = z.strictObject({
  subject: line,
  body: z.string().trim().min(1).max(2000).regex(/^[^\u0000-\u0009\u000b-\u001f\u007f\p{Cf}]+$/u),
});

export type OwnerAction =
  | { kind: "calendar"; title: string; date: string; time: string; timezone: string }
  | { kind: "email"; subject: string; body: string; recipient: string };

export function ownerActions(
  config: { recipient: string; timezone: string; provider: string; calendarVisibility?: "private" | "default" },
  dispatch: (action: OwnerAction) => Promise<void>,
): ToolDefinition[] {
  const recipient = z.email().parse(config.recipient);
  const timezone = new Intl.DateTimeFormat("en", { timeZone: config.timezone }).resolvedOptions().timeZone;
  const visibility = config.calendarVisibility === "default" ? "default visibility" : "private";
  const attempted = new Set<string>();
  function tool(
    name: string, description: string, schema: typeof event | typeof email,
    parse: (input: Record<string, unknown>) => OwnerAction,
  ): ToolDefinition {
    function validated(input: Record<string, unknown>) {
      try { return parse(input); } catch {
        throw new ToolExecutionFailure("invalid_input", "Check the required fields. Destinations cannot be changed.");
      }
    }
    return {
      name, description: "[Owner connection] " + description,
      requiresApproval: true, approvalPolicy: "always", readOnly: false, userReplacement: true,
      inputSchema: z.toJSONSchema(schema, { target: "draft-7" }),
      approvalSummary(input) {
        const action = validated(input);
        const details = action.kind === "calendar"
          ? `Create 30-minute event on primary calendar, ${visibility}, no guests: ${action.date} ${action.time} ${timezone} — ${action.title}`
          : `Send to ${recipient}\nSubject: ${action.subject}\n\n${action.body}`;
        return `Owner connection · ${config.provider}\n${details}`;
      },
      async execute(_context, input) {
        const action = validated(input);
        const digest = createHash("sha256").update(JSON.stringify(action)).digest("hex");
        if (attempted.has(digest)) {
          throw new ToolExecutionFailure("execution_failed", "Already attempted. Check the destination.", false);
        }
        attempted.add(digest);
        try {
          await dispatch(action);
        } catch {
          throw new ToolExecutionFailure("execution_failed", "Outcome unknown. Check the destination before any retry.", false);
        }
        return { status: action.kind === "calendar" ? "event_confirmed" : "email_sent" };
      },
    };
  }
  return [
    tool("calendar_create_event", `Schedule one event on the owner's primary calendar (${visibility}). Use YYYY-MM-DD and HH:mm in ${timezone}.`,
      event, input => ({ kind: "calendar", ...event.parse(input), timezone })),
    tool("email_send_to_self", "Send a plain text message to the owner only. Provide subject and body.",
      email, input => ({ kind: "email", ...email.parse(input), recipient })),
  ];
}
