import type { AdapterConfig, ToolDefinition } from "../contracts.js";
import type { ModelCompletionRequest } from "./base.js";
import { derivedContextMessages } from "../context-budget.js";
import type { AdapterRuntimeSecrets } from "./index.js";
import { auditLog } from "../logger.js";
import type {
  CostMetadata,
  ModelAdapter,
  ModelAdapterCallOptions,
  ModelResponse,
  ModelStreamChunk,
  ProviderModel,
  TokenUsage
} from "./base.js";

type OpenAIMessage = {
  role: string;
  content?: string;
  tool_call_id?: string;
  tool_calls?: Array<{
    id: string;
    type: "function";
    function: {
      name: string;
      arguments: string;
    };
  }>;
  name?: string;
};

type OpenAICompletionResponse = {
  id?: string;
  model?: string;
  choices?: Array<{
    finish_reason?: string | null;
    message?: {
      content?: string | Array<{ type: string; text?: string }> | null;
      tool_calls?: Array<{
        id?: string;
        function?: {
          name?: string;
          arguments?: string;
        };
      }>;
    };
  }>;
  error?: {
    message?: string;
    code?: string | number;
    metadata?: {
      provider_name?: string;
      raw?: string;
    };
  };
  usage?: OpenAIUsage;
};

type OpenAIModelsResponse = {
  data?: unknown[];
  error?: {
    message?: string;
    code?: string | number;
    metadata?: {
      provider_name?: string;
      raw?: string;
    };
  };
};

type OpenAIStreamChunk = {
  id?: string;
  model?: string;
  choices?: Array<{
    delta?: {
      content?: string | Array<{ type: string; text?: string }>;
      tool_calls?: Array<{
        index?: number;
        id?: string;
        function?: {
          name?: string;
          arguments?: string;
        };
      }>;
    };
    finish_reason?: string | null;
  }>;
  error?: {
    message?: string;
    code?: string | number;
    metadata?: {
      provider_name?: string;
      raw?: string;
    };
  };
  usage?: OpenAIUsage;
};

type OpenAIUsage = {
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
  prompt_tokens_details?: {
    cached_tokens?: number;
  };
  completion_tokens_details?: {
    reasoning_tokens?: number;
  };
  cost?: number;
  total_cost?: number;
  currency?: string;
};

type OpenAIMessageContent =
  | string
  | Array<{ type: string; text?: string }>
  | null
  | undefined;

type ProviderErrorPayload = {
  error?: {
    message?: string;
    code?: string | number;
    metadata?: {
      provider_name?: string;
      raw?: string;
    };
  };
};

const STREAM_INTERRUPTION_MAX_RETRIES = 1;

class ProviderStreamResponseError extends Error {}

export class OpenAICompatibleAdapter implements ModelAdapter {
  constructor(
    private readonly config: AdapterConfig,
    private readonly runtimeSecrets?: AdapterRuntimeSecrets
  ) {}

  async listModels(signal?: AbortSignal): Promise<ProviderModel[]> {
    const apiKey = this.runtimeSecrets?.apiKey ?? process.env[this.config.api_key_env] ?? "";
    const response = await fetch(`${this.config.base_url}/models`, {
      method: "GET",
      ...(signal ? { signal } : {}),
      headers: {
        ...(apiKey.length > 0 ? { authorization: `Bearer ${apiKey}` } : {}),
      },
    });

    const payload = await parseProviderModelsPayload(response);
    if (!response.ok) {
      throw new Error(formatProviderFailure(response.status, payload));
    }

    const models = (payload.data ?? [])
      .map((entry) => normalizeProviderModel(entry))
      .filter((entry): entry is ProviderModel => entry !== null)
      .sort((left, right) => left.id.localeCompare(right.id));

    return models;
  }

  async complete(
    request: ModelCompletionRequest,
    tools: ToolDefinition[],
    options?: ModelAdapterCallOptions
  ): Promise<ModelResponse> {
    const apiKey = this.runtimeSecrets?.apiKey ?? process.env[this.config.api_key_env] ?? "";
    const url = `${this.config.base_url}/chat/completions`;
    const headers = {
      "content-type": "application/json",
      ...(apiKey.length > 0 ? { authorization: `Bearer ${apiKey}` } : {}),
    };
    const body = buildChatCompletionBody(this.config.model, request, tools, false);
    await options?.promptAudit?.recorder.append(
      "prompt_audit.provider_request",
      {
        provider: this.config.provider_id ?? "openai-compatible",
        model: this.config.model,
        stream: false,
        tool_choice: body.tool_choice ?? null,
        ...providerUrlParts(url),
        http_method: "POST",
        headers,
        ...(options.promptAudit.recorder.preferences.include_provider_payload
          ? { provider_request_body: body }
          : { provider_request_body: "[OMITTED_BY_PREFERENCE]" }),
      },
      options.promptAudit.modelCall
    );

    const response = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });

    const payload = await parseProviderPayload(response);
    await options?.promptAudit?.recorder.append(
      "prompt_audit.provider_response",
      {
        provider: this.config.provider_id ?? "openai-compatible",
        model: payload.model ?? this.config.model,
        status_code: response.status,
        content_type: response.headers.get("content-type") ?? "",
        finish_reason: payload.choices?.[0]?.finish_reason ?? null,
        usage: normalizeUsage(payload.usage),
        cost: normalizeCost(payload.usage),
        ...(options.promptAudit.recorder.preferences.include_provider_response
          ? { provider_response_body: payload }
          : { provider_response_body: "[OMITTED_BY_PREFERENCE]" }),
      },
      options.promptAudit.modelCall
    );
    if (!response.ok) {
      throw new Error(formatProviderFailure(response.status, payload));
    }

    return toModelResponse(payload);
  }

  async *completeStream(
    request: ModelCompletionRequest,
    tools: ToolDefinition[],
    options?: ModelAdapterCallOptions
  ): AsyncIterable<ModelStreamChunk> {
    const apiKey = this.runtimeSecrets?.apiKey ?? process.env[this.config.api_key_env] ?? "";
    const url = `${this.config.base_url}/chat/completions`;
    const headers = {
      "content-type": "application/json",
      ...(apiKey.length > 0 ? { authorization: `Bearer ${apiKey}` } : {}),
    };
    const body = buildChatCompletionBody(this.config.model, request, tools, true);
    await options?.promptAudit?.recorder.append(
      "prompt_audit.provider_request",
      {
        provider: this.config.provider_id ?? "openai-compatible",
        model: this.config.model,
        stream: true,
        tool_choice: body.tool_choice ?? null,
        ...providerUrlParts(url),
        http_method: "POST",
        headers,
        ...(options.promptAudit.recorder.preferences.include_provider_payload
          ? { provider_request_body: body }
          : { provider_request_body: "[OMITTED_BY_PREFERENCE]" }),
      },
      options.promptAudit.modelCall
    );

    for (let attempt = 0; attempt <= STREAM_INTERRUPTION_MAX_RETRIES; attempt += 1) {
      const providerRequestStartedAt = performance.now();
      if (process.env.BRAINDRIVE_CHAT_TIMING === "1") {
        auditLog("chat_timing.provider_request_started", {
          correlation_id: request.metadata.correlation_id,
          attempt: attempt + 1,
        });
      }
      const response = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
      });
      const providerResponseHeadersAt = performance.now();
      if (process.env.BRAINDRIVE_CHAT_TIMING === "1") {
        auditLog("chat_timing.provider_response_headers", {
          correlation_id: request.metadata.correlation_id,
          attempt: attempt + 1,
          request_to_headers_ms: Number((providerResponseHeadersAt - providerRequestStartedAt).toFixed(2)),
        });
      }

      const contentType = response.headers.get("content-type") ?? "";
      if (!response.ok) {
        const payload = await parseProviderPayload(response);
        await options?.promptAudit?.recorder.append(
          "prompt_audit.provider_response",
          {
            provider: this.config.provider_id ?? "openai-compatible",
            model: payload.model ?? this.config.model,
            status_code: response.status,
            content_type: contentType,
            finish_reason: payload.choices?.[0]?.finish_reason ?? null,
            usage: normalizeUsage(payload.usage),
            cost: normalizeCost(payload.usage),
            ...(options.promptAudit.recorder.preferences.include_provider_response
              ? { provider_response_body: payload }
              : { provider_response_body: "[OMITTED_BY_PREFERENCE]" }),
          },
          options.promptAudit.modelCall
        );
        throw new Error(formatProviderFailure(response.status, payload));
      }

      if (!contentType.includes("text/event-stream")) {
        const payload = await parseProviderPayload(response);
        const fallback = toModelResponse(payload);
        await options?.promptAudit?.recorder.append(
          "prompt_audit.provider_response",
          {
            provider: this.config.provider_id ?? "openai-compatible",
            model: payload.model ?? this.config.model,
            status_code: response.status,
            content_type: contentType,
            finish_reason: fallback.finishReason,
            usage: fallback.usage ?? null,
            cost: fallback.cost ?? { status: "unavailable" },
            reconstructed_response: fallback,
            ...(options.promptAudit.recorder.preferences.include_provider_response
              ? { provider_response_body: payload }
              : { provider_response_body: "[OMITTED_BY_PREFERENCE]" }),
          },
          options.promptAudit.modelCall
        );
        yield {
          type: "final",
          response: fallback,
        };
        return;
      }

      let streamedTextInAttempt = false;
      try {
        let parsed: ParsedProviderStream | undefined;
        let providerFirstDeltaTimed = false;
        for await (const streamEvent of readProviderStream(response, contentType, this.config.model, options, () => {
          if (providerFirstDeltaTimed || process.env.BRAINDRIVE_CHAT_TIMING !== "1") return;
          providerFirstDeltaTimed = true;
          auditLog("chat_timing.provider_first_delta", {
            correlation_id: request.metadata.correlation_id,
            attempt: attempt + 1,
            request_to_headers_ms: Number((providerResponseHeadersAt - providerRequestStartedAt).toFixed(2)),
            headers_to_first_delta_ms: Number((performance.now() - providerResponseHeadersAt).toFixed(2)),
            request_to_first_delta_ms: Number((performance.now() - providerRequestStartedAt).toFixed(2)),
          });
        })) {
          if (streamEvent.type === "text-delta") {
            streamedTextInAttempt = true;
            yield streamEvent;
            continue;
          }
          parsed = streamEvent.parsed;
        }
        if (!parsed) {
          throw new Error("Provider stream ended without a completion result");
        }
        const reconstructedResponse: ModelResponse = {
          assistantText: parsed.assistantText,
          toolCalls: parsed.toolCallBuilders
            .sort((left, right) => left[0] - right[0])
            .map(([, toolCall]) => ({
              id: toolCall.id,
              name: toolCall.name.length > 0 ? toolCall.name : "unknown_tool",
              input: parseToolArguments(toolCall.args),
            })),
          finishReason: parsed.finishReason,
          ...(parsed.usage ? { usage: parsed.usage } : {}),
          cost: parsed.cost ?? { status: "unavailable" },
        };

        await options?.promptAudit?.recorder.append(
          "prompt_audit.provider_response",
          {
            provider: this.config.provider_id ?? "openai-compatible",
            model: parsed.providerModel ?? this.config.model,
            status_code: response.status,
            content_type: contentType,
            finish_reason: parsed.finishReason,
            usage: parsed.usage ?? null,
            cost: parsed.cost ?? { status: "unavailable" },
            reconstructed_response: reconstructedResponse,
            ...(parsed.rawStreamChunks.length > 0
              ? { raw_stream_chunks: parsed.rawStreamChunks }
              : {}),
          },
          options?.promptAudit?.modelCall
        );

        yield {
          type: "final",
          response: reconstructedResponse,
        };
        return;
      } catch (error) {
        if (streamedTextInAttempt || attempt >= STREAM_INTERRUPTION_MAX_RETRIES || !isRetryableStreamInterruption(error)) {
          throw error;
        }

        await options?.promptAudit?.recorder.append(
          "prompt_audit.stream_retry",
          {
            provider: this.config.provider_id ?? "openai-compatible",
            model: this.config.model,
            reason: error instanceof Error ? error.message : "stream interruption",
            attempt: attempt + 1,
            max_retries: STREAM_INTERRUPTION_MAX_RETRIES,
            buffered_text_discarded: true,
          },
          options?.promptAudit?.modelCall
        );
      }
    }
  }
}

type ParsedProviderStream = {
  assistantText: string;
  finishReason: string;
  usage?: TokenUsage;
  cost?: CostMetadata;
  providerModel?: string;
  rawStreamChunks: string[];
  toolCallBuilders: Array<[number, { id: string; name: string; args: string }] >;
};

type ProviderStreamEvent =
  | { type: "text-delta"; delta: string }
  | { type: "complete"; parsed: ParsedProviderStream };

async function* readProviderStream(
  response: Response,
  contentType: string,
  configuredModel: string,
  options?: ModelAdapterCallOptions,
  onFirstTextDelta?: () => void,
): AsyncGenerator<ProviderStreamEvent> {
  let assistantText = "";
  let finishReason = "completed";
  let usage: TokenUsage | undefined;
  let cost: CostMetadata | undefined;
  let providerModel: string | undefined;
  const rawStreamChunks: string[] = [];
  const toolCallBuilders = new Map<number, { id: string; name: string; args: string }>();

  for await (const data of parseProviderSSE(response)) {
    if (data === "[DONE]") {
      break;
    }

    if (options?.promptAudit?.recorder.detail === "verbose") {
      rawStreamChunks.push(data);
    }

    let chunk: OpenAIStreamChunk;
    try {
      chunk = JSON.parse(data) as OpenAIStreamChunk;
    } catch {
      continue;
    }

    if (chunk.error?.message) {
      await options?.promptAudit?.recorder.append(
        "prompt_audit.provider_response",
        {
          provider: "openai-compatible",
          model: chunk.model ?? configuredModel,
          status_code: response.status,
          content_type: contentType,
          provider_error: chunk.error,
          ...(rawStreamChunks.length > 0 ? { raw_stream_chunks: rawStreamChunks } : {}),
        },
        options.promptAudit.modelCall
      );
      throw new ProviderStreamResponseError(formatProviderFailure(502, { error: chunk.error }));
    }

    if (chunk.model) {
      providerModel = chunk.model;
    }
    if (chunk.usage) {
      usage = normalizeUsage(chunk.usage);
      cost = normalizeCost(chunk.usage);
    }

    for (const choice of chunk.choices ?? []) {
      if (choice.finish_reason) {
        finishReason = choice.finish_reason;
      }

      const delta = choice.delta;
      if (!delta) {
        continue;
      }

      const textDelta = normalizeAssistantText(delta.content);
      if (textDelta.length > 0) {
        assistantText += textDelta;
        onFirstTextDelta?.();
        yield { type: "text-delta", delta: textDelta };
      }

      for (const toolCallDelta of delta.tool_calls ?? []) {
        const index = typeof toolCallDelta.index === "number" ? toolCallDelta.index : 0;
        const current = toolCallBuilders.get(index) ?? {
          id: toolCallDelta.id ?? crypto.randomUUID(),
          name: "",
          args: "",
        };

        if (toolCallDelta.id) {
          current.id = toolCallDelta.id;
        }
        if (toolCallDelta.function?.name) {
          current.name = toolCallDelta.function.name;
        }
        if (toolCallDelta.function?.arguments) {
          current.args += toolCallDelta.function.arguments;
        }

        toolCallBuilders.set(index, current);
      }
    }
  }

  yield {
    type: "complete",
    parsed: {
      assistantText,
      finishReason,
      ...(usage ? { usage } : {}),
      ...(cost ? { cost } : {}),
      ...(providerModel ? { providerModel } : {}),
      rawStreamChunks,
      toolCallBuilders: [...toolCallBuilders.entries()],
    },
  };
}

function isRetryableStreamInterruption(error: unknown): boolean {
  if (error instanceof ProviderStreamResponseError || !(error instanceof Error)) {
    return false;
  }

  const message = error.message.toLowerCase();
  return [
    "terminated",
    "premature",
    "econnreset",
    "socket",
    "fetch failed",
    "network",
  ].some((marker) => message.includes(marker));
}

function buildChatCompletionBody(
  model: string,
  request: ModelCompletionRequest,
  tools: ToolDefinition[],
  stream: boolean
): {
  model: string;
  stream: boolean;
  messages: OpenAIMessage[];
  tools: Array<{
    type: "function";
    function: {
      name: string;
      description: string;
      parameters: Record<string, unknown>;
    };
  }>;
  tool_choice?: "auto";
} {
  const systemCount = request.messages[0]?.role === "system" ? 1 : 0;
  const messages = request.context_data?.length
    ? [...request.messages.slice(0, systemCount), ...derivedContextMessages(request.context_data), ...request.messages.slice(systemCount)]
    : request.messages;
  return {
    model,
    stream,
    messages: messages.map<OpenAIMessage>((message) => ({
      role: message.role,
      content: message.content,
      ...(message.role === "tool" && message.tool_call_id ? { tool_call_id: message.tool_call_id } : {}),
      ...(message.role === "assistant" && message.tool_calls
        ? {
            tool_calls: message.tool_calls.map((toolCall) => ({
              id: toolCall.id,
              type: "function",
              function: {
                name: toolCall.name,
                arguments: JSON.stringify(toolCall.input),
              },
            })),
          }
        : {}),
    })),
    tools: tools.map((tool) => ({
      type: "function",
      function: {
        name: tool.name,
        description: tool.description,
        parameters: tool.inputSchema,
      },
    })),
    ...(tools.length > 0 ? { tool_choice: "auto" as const } : {}),
  };
}

async function parseProviderPayload(response: Response): Promise<OpenAICompletionResponse> {
  const rawBody = await response.text();
  if (rawBody.trim().length === 0) {
    return {};
  }

  try {
    return JSON.parse(rawBody) as OpenAICompletionResponse;
  } catch {
    return {
      error: {
        message: rawBody,
      },
    };
  }
}

async function parseProviderModelsPayload(response: Response): Promise<OpenAIModelsResponse> {
  const rawBody = await response.text();
  if (rawBody.trim().length === 0) {
    return {};
  }

  try {
    return JSON.parse(rawBody) as OpenAIModelsResponse;
  } catch {
    return {
      error: {
        message: rawBody,
      },
    };
  }
}

function formatProviderFailure(status: number, payload: ProviderErrorPayload): string {
  const message = payload.error?.message ?? `Provider request failed (status ${status})`;
  const segments = [message];

  if (payload.error?.code !== undefined) {
    segments.push(`code=${String(payload.error.code)}`);
  }

  if (payload.error?.metadata?.provider_name) {
    segments.push(`provider=${payload.error.metadata.provider_name}`);
  }

  if (payload.error?.metadata?.raw) {
    segments.push(`raw=${truncate(payload.error.metadata.raw, 320)}`);
  }

  return segments.join(" | ");
}

function truncate(value: string, maxLength: number): string {
  if (value.length <= maxLength) {
    return value;
  }

  return `${value.slice(0, maxLength - 3)}...`;
}

function normalizeAssistantText(content: OpenAIMessageContent): string {
  if (typeof content === "string") {
    return content;
  }

  if (Array.isArray(content)) {
    return content
      .filter((part) => part.type === "text")
      .map((part) => part.text ?? "")
      .join("");
  }

  return "";
}

function parseToolArguments(argumentsPayload?: string): Record<string, unknown> {
  if (!argumentsPayload) {
    return {};
  }

  try {
    const parsed = JSON.parse(argumentsPayload);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    return {};
  }

  return {};
}

function normalizeProviderModel(entry: unknown): ProviderModel | null {
  if (!isRecord(entry)) {
    return null;
  }

  const id = asString(entry.id);
  if (!id) {
    return null;
  }

  const name = asString(entry.name);
  const ownedBy = asString(entry.owned_by);
  const providerFromId = id.includes("/") ? id.split("/")[0] : undefined;
  const provider = ownedBy ?? providerFromId;
  const description = asString(entry.description);
  const contextLength = resolveContextLength(entry);
  const isFree = resolveIsFreeModel(id, entry);
  const tags = Array.from(
    new Set([
      ...extractStringTags(entry.tags),
      ...(isFree ? ["free"] : []),
    ])
  );

  return {
    id,
    ...(name ? { name } : {}),
    ...(provider ? { provider } : {}),
    ...(description ? { description } : {}),
    ...(typeof contextLength === "number" ? { context_length: contextLength } : {}),
    ...(isFree ? { is_free: true } : {}),
    ...(tags.length > 0 ? { tags } : {}),
  };
}

function providerUrlParts(url: string): { url_origin: string; url_path: string } {
  try {
    const parsed = new URL(url);
    return {
      url_origin: parsed.origin,
      url_path: parsed.pathname,
    };
  } catch {
    return {
      url_origin: "unknown",
      url_path: "unknown",
    };
  }
}

function normalizeUsage(usage: OpenAIUsage | undefined): TokenUsage | undefined {
  if (!usage) {
    return undefined;
  }

  return {
    ...(typeof usage.prompt_tokens === "number" ? { promptTokens: usage.prompt_tokens } : {}),
    ...(typeof usage.completion_tokens === "number" ? { completionTokens: usage.completion_tokens } : {}),
    ...(typeof usage.total_tokens === "number" ? { totalTokens: usage.total_tokens } : {}),
    ...(typeof usage.prompt_tokens_details?.cached_tokens === "number"
      ? { cachedPromptTokens: usage.prompt_tokens_details.cached_tokens }
      : {}),
    ...(typeof usage.completion_tokens_details?.reasoning_tokens === "number"
      ? { reasoningTokens: usage.completion_tokens_details.reasoning_tokens }
      : {}),
  };
}

function normalizeCost(usage: OpenAIUsage | undefined): CostMetadata {
  const providerReportedCost =
    typeof usage?.cost === "number"
      ? usage.cost
      : typeof usage?.total_cost === "number"
        ? usage.total_cost
        : undefined;

  if (providerReportedCost !== undefined) {
    return {
      amount: providerReportedCost,
      currency: typeof usage?.currency === "string" ? usage.currency : "USD",
      status: "provider_reported",
    };
  }

  return {
    status: "unavailable",
  };
}

function resolveContextLength(entry: Record<string, unknown>): number | undefined {
  const direct = asNumber(entry.context_length);
  if (direct !== undefined) {
    return direct;
  }

  const topProvider = entry.top_provider;
  if (isRecord(topProvider)) {
    return asNumber(topProvider.context_length);
  }

  return undefined;
}

function resolveIsFreeModel(id: string, entry: Record<string, unknown>): boolean {
  const lowerId = id.toLowerCase();
  if (lowerId.includes(":free") || lowerId.includes("/free")) {
    return true;
  }

  if (typeof entry.is_free === "boolean") {
    return entry.is_free;
  }

  const pricing = entry.pricing;
  if (!isRecord(pricing)) {
    return false;
  }

  const numericValues = Object.values(pricing)
    .map((value) => asNumber(value))
    .filter((value): value is number => value !== undefined);

  if (numericValues.length === 0) {
    return false;
  }

  return numericValues.every((value) => value <= 0);
}

function extractStringTags(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value
    .map((entry) => asString(entry))
    .filter((entry): entry is string => Boolean(entry));
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value : undefined;
}

function asNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }

  if (typeof value !== "string") {
    return undefined;
  }

  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function toModelResponse(payload: OpenAICompletionResponse): ModelResponse {
  const choice = payload.choices?.[0];
  if (!choice?.message) {
    return {
      assistantText: "",
      toolCalls: [],
      finishReason: choice?.finish_reason ?? "completed",
      ...(normalizeUsage(payload.usage) ? { usage: normalizeUsage(payload.usage) } : {}),
      cost: normalizeCost(payload.usage),
    };
  }

  const assistantText = normalizeAssistantText(choice.message.content);
  const toolCalls = (choice.message.tool_calls ?? []).map((call) => ({
    id: call.id ?? crypto.randomUUID(),
    name: call.function?.name ?? "unknown_tool",
    input: parseToolArguments(call.function?.arguments),
  }));

  return {
    assistantText,
    toolCalls,
    finishReason: choice.finish_reason ?? (toolCalls.length > 0 ? "tool_calls" : "completed"),
    ...(normalizeUsage(payload.usage) ? { usage: normalizeUsage(payload.usage) } : {}),
    cost: normalizeCost(payload.usage),
  };
}

async function* parseProviderSSE(response: Response): AsyncIterable<string> {
  if (!response.body) {
    return;
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  try {
    while (true) {
      const { done, value } = await reader.read();
      buffer += decoder.decode(value ?? new Uint8Array(), { stream: !done });

      while (true) {
        const boundary = findSSEFrameBoundary(buffer);
        if (!boundary) {
          break;
        }

        const frame = buffer.slice(0, boundary.index);
        buffer = buffer.slice(boundary.index + boundary.length);
        const payload = extractSSEDataPayload(frame);
        if (payload !== null) {
          yield payload;
        }
      }

      if (done) {
        break;
      }
    }

    const trailing = extractSSEDataPayload(buffer);
    if (trailing !== null) {
      yield trailing;
    }
  } finally {
    reader.releaseLock();
  }
}

function findSSEFrameBoundary(buffer: string): { index: number; length: number } | null {
  const candidates = [
    { index: buffer.indexOf("\r\n\r\n"), length: 4 },
    { index: buffer.indexOf("\n\n"), length: 2 },
    { index: buffer.indexOf("\r\r"), length: 2 },
  ].filter((candidate) => candidate.index >= 0);

  if (candidates.length === 0) {
    return null;
  }

  return candidates.reduce((earliest, candidate) =>
    candidate.index < earliest.index ? candidate : earliest
  );
}

function extractSSEDataPayload(frame: string): string | null {
  const dataLines: string[] = [];
  for (const line of frame.split(/\r?\n|\r/g)) {
    if (line === "" || line.startsWith(":")) {
      continue;
    }

    if (!line.startsWith("data:")) {
      continue;
    }

    let value = line.slice("data:".length);
    if (value.startsWith(" ")) {
      value = value.slice(1);
    }
    dataLines.push(value);
  }

  if (dataLines.length === 0) {
    return null;
  }

  return dataLines.join("\n");
}
