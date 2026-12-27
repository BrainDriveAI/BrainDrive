import type { AuthContext, AuthService, ToolContext, ToolDefinition, ToolExecutionResult } from "../contracts.js";
import { authorizeToolUse, canUseTool } from "../auth/authorize.js";
import { evaluateAuthorization } from "../auth/policy.js";
import { auditLog, auditLogRequired } from "../logger.js";
import { ToolExecutionFailure, toToolFailure } from "../tool-error.js";

const DISCOVERY_TOOL = "tool_discover";

export class ToolExecutor {
  private readonly registry = new Map<string, ToolDefinition>();
  private readonly authService?: AuthService;
  private readonly requireDurableAudit: boolean;
  private readonly alwaysSend?: ReadonlySet<string>;
  private readonly loaded = new Set<string>();

  constructor(tools: ToolDefinition[], options: {
    authService?: AuthService;
    requireDurableAudit?: boolean;
    alwaysSend?: readonly string[];
  } = {}) {
    this.authService = options.authService;
    this.requireDurableAudit = options.requireDurableAudit ?? false;
    tools.forEach((tool) => {
      this.registry.set(tool.name, tool);
    });
    if (options.alwaysSend) {
      this.alwaysSend = new Set([...options.alwaysSend, DISCOVERY_TOOL]);
      if (this.registry.has(DISCOVERY_TOOL)) throw new Error(`Tool name is reserved: ${DISCOVERY_TOOL}`);
      this.registry.set(DISCOVERY_TOOL, this.discoveryTool());
    }
  }

  listTools(auth: AuthContext): ToolDefinition[] {
    return Array.from(this.registry.values()).filter((tool) => this.isLoaded(tool.name) && canUseTool(auth, tool));
  }

  getTool(name: string): ToolDefinition | undefined {
    return this.isLoaded(name) ? this.registry.get(name) : undefined;
  }

  private isLoaded(name: string): boolean {
    return !this.alwaysSend || this.alwaysSend.has(name) || this.loaded.has(name);
  }

  private authorizeExecution(context: ToolContext, name: string) {
    if (!context.paaAuthContext) throw new Error("Missing verified auth context");
    const request = {
      actor: context.paaAuthContext.actor,
      resource: "tool",
      action: "execute",
      resource_id: name,
      correlation_id: context.correlationId,
    } as const;
    return this.authService ? this.authService.authorize(request) : evaluateAuthorization(request);
  }

  private discoveryTool(): ToolDefinition {
    return {
      name: DISCOVERY_TOOL,
      description: this.alwaysSend?.size === 1
        ? "Only discovery is loaded at the start of each turn. First load the reader for current instructions using name, then call it. Use query to search when you don't know a tool's exact name. Loading a tool does not run it."
        : "Find a tool by name or purpose with query, then load one matching tool using name. The loaded tool is available on the next call.",
      readOnly: true,
      requiresApproval: false,
      inputSchema: {
        type: "object",
        properties: { query: { type: "string", maxLength: 160 }, name: { type: "string", maxLength: 128 } },
        oneOf: [{ required: ["query"] }, { required: ["name"] }],
        additionalProperties: false,
      },
      execute: async (context, input) => {
        const permitted = async (tool: ToolDefinition) =>
          canUseTool(context.auth, tool) && (await this.authorizeExecution(context, tool.name)).allowed;
        if (Object.keys(input).length !== 1) {
          throw new ToolExecutionFailure("invalid_input", "Provide a query or one exact tool name.");
        }
        if (typeof input.name === "string" && input.name.length <= 128) {
          const tool = this.registry.get(input.name);
          if (!tool) return { name: input.name, status: "unavailable" };
          if (!await permitted(tool)) return { name: tool.name, status: "not_permitted" };
          this.loaded.add(tool.name);
          return { name: tool.name, status: "loaded" };
        }
        if (typeof input.query !== "string" || !input.query.trim() || input.query.length > 160) {
          throw new ToolExecutionFailure("invalid_input", "Provide a short tool search query.");
        }
        const words = input.query.toLowerCase().trim().split(/\s+/u);
        const deferred = [...this.registry.values()].filter((tool) => !this.isLoaded(tool.name));
        const matches = deferred.filter((tool) => {
          const text = `${tool.name} ${tool.description}`.toLowerCase();
          return words.every((word) => text.includes(word));
        });
        if (!matches.length && deferred.length) {
          // A catalog search cannot tell whether the requested data exists.
          return {
            matches: [],
            hint: "Search covers tool names and descriptions only. Load a suitable tool by exact name to look up current data.",
            alternatives: await Promise.all(deferred.slice(0, 24).map(async (tool) => ({
              name: tool.name,
              authorization: await permitted(tool) ? "available" : "not_permitted",
            }))),
          };
        }
        const results = await Promise.all(matches.slice(0, 8).map(async (tool) => {
          const allowed = await permitted(tool);
          return {
            name: tool.name,
            description: tool.description.slice(0, 240),
            authorization: allowed ? "available" : "not_permitted",
            ...(allowed ? { load: { name: tool.name } } : {}),
          };
        }));
        return {
          matches: results,
          ...(results.some((result) => result.load) ? {
            hint: "Search has not loaded any tools. Call tool_discover with the chosen match's load object, then call the loaded tool.",
          } : {}),
        };
      },
    };
  }

  async execute(
    auth: AuthContext,
    context: ToolContext,
    name: string,
    input: Record<string, unknown>
  ): Promise<ToolExecutionResult> {
    const tool = this.getTool(name);
    if (!tool) {
      throw new Error(`Unknown tool: ${name}`);
    }

    if (!context.paaAuthContext) {
      return { status: "error", output: { code: "auth_unavailable", message: "not permitted" }, recoverable: false };
    }

    let decision;
    try {
      decision = await this.authorizeExecution(context, name);
    } catch (error) {
      auditLog("tool.auth_unavailable", {
        tool: name,
        correlation_id: context.correlationId,
        reason: error instanceof Error ? error.message : "authorization_failed",
      });
      return { status: "error", output: { code: "auth_unavailable", message: "not permitted" }, recoverable: false };
    }
    if (!decision.allowed) {
      auditLog("tool.denied", { tool: tool.name, reason: decision.reason, correlation_id: context.correlationId });
      return { status: "denied", output: { code: "not_permitted", message: "not permitted" }, recoverable: false };
    }

    // Legacy permission checks remain a compatibility guard, never the policy authority.
    authorizeToolUse(auth, tool);

    try {
      if (this.requireDurableAudit) {
        auditLogRequired("tool.call", {
          actor_id: context.paaAuthContext.actor.id,
          resource: "tool",
          action: "execute",
          tool: tool.name,
          correlation_id: context.correlationId,
        });
      } else {
        auditLog("tool.call", { tool: tool.name, correlation_id: context.correlationId });
      }
    } catch (error) {
      auditLog("tool.audit_unavailable", {
        tool: tool.name,
        correlation_id: context.correlationId,
        reason: error instanceof Error ? error.message : "audit_failed",
      });
      return { status: "error", output: { code: "audit_unavailable", message: "not permitted" }, recoverable: false };
    }

    try {
      const output = await tool.execute(context, input);
      auditLog("tool.result", { tool: tool.name, status: "ok", correlation_id: context.correlationId });
      return { status: "ok", output };
    } catch (error) {
      const failure = toToolFailure(error);
      auditLog("tool.result", {
        tool: tool.name,
        status: "error",
        correlation_id: context.correlationId,
        message: failure.message,
        code: failure.code,
        recoverable: failure.recoverable,
      });
      return {
        status: "error",
        output: {
          code: failure.code,
          message: failure.message,
          ...(failure.details ? { details: failure.details } : {}),
          recoverable: failure.recoverable,
        },
        recoverable: failure.recoverable,
      };
    }
  }
}
