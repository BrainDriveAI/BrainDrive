import { z } from "zod";

import type { GatewayEngineRequestInput, GatewayAdapter, GatewayMessageNormalizationResult } from "./gateway-base.js";
import type { StreamEvent } from "../contracts.js";
import { expertCreationContext } from "../expert-creation-context.js";

const messageRequestSchema = z.object({
  content: z.string().min(1),
  retry_failure_id: z.uuid().optional(),
  metadata: z
    .object({
      client: z.string().min(1).optional(),
      project: z.string().min(1).optional(),
      expert_opening: z.literal(true).optional(),
      expert_skill_action: z.object({
        page_id: z.uuid(),
        name: z.string().max(64).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u).optional(),
      }).strict().optional(),
      expert_creation: expertCreationContext.optional(),
      interface_context: z
        .object({
          location: z.enum(["your-agent", "page"]),
          screen: z.enum(["conversation", "document"]),
          page: z
            .object({
              id: z.string().min(1),
              name: z.string().min(1),
            })
            .strict()
            .optional(),
          document: z
            .object({
              name: z.string().min(1),
              path: z.string(),
              state: z.enum(["viewing", "editing"]),
            })
            .strict()
            .optional(),
        })
        .strict()
        .optional(),
    })
    .strict()
    .optional(),
});

export class OpenAICompatibleGatewayAdapter implements GatewayAdapter {
  normalizeMessageRequest(payload: unknown, headerConversationId: unknown): GatewayMessageNormalizationResult {
    const parsedBody = messageRequestSchema.safeParse(payload);
    if (!parsedBody.success) {
      return {
        ok: false,
        failure: {
          reason: "invalid_request",
          issueCount: parsedBody.error.issues.length,
        },
      };
    }

    const requestedConversationId = parseConversationIdHeader(headerConversationId);
    return {
      ok: true,
      request: {
        content: parsedBody.data.content,
        ...(parsedBody.data.metadata ? { metadata: parsedBody.data.metadata } : {}),
        ...(requestedConversationId ? { requestedConversationId } : {}),
        ...(parsedBody.data.retry_failure_id ? { retryFailureId: parsedBody.data.retry_failure_id } : {}),
      },
    };
  }

  buildEngineRequest(input: GatewayEngineRequestInput) {
    const { expert_skill_action: _ownerAction, expert_opening: _opening, ...clientContext } = input.clientMetadata ?? {};
    return {
      messages: input.messages,
      metadata: {
        correlation_id: input.correlationId,
        conversation_id: input.conversationId,
        ...(input.clientMetadata ? { client_context: clientContext } : {}),
      },
    };
  }

  toClientStreamEvent(event: StreamEvent, context: { conversationId: string; messageId: string }): StreamEvent {
    if (event.type !== "done") {
      return event;
    }

    return {
      ...event,
      conversation_id: context.conversationId,
      message_id: context.messageId,
    };
  }
}

function parseConversationIdHeader(headerConversationId: unknown): string | undefined {
  if (Array.isArray(headerConversationId)) {
    return typeof headerConversationId[0] === "string" ? headerConversationId[0] : undefined;
  }

  if (typeof headerConversationId === "string") {
    return headerConversationId;
  }

  return undefined;
}
