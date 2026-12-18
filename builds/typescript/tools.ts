import path from "node:path";
import type { AuthContext, AuthService, PaaAuthContext, ToolContext, ToolDefinition } from "./contracts.js";
import { readAuthState } from "./memory/auth-state.js";
import { exportMemory } from "./memory/export.js";
import { getMemoryHistory } from "./memory/history.js";
import { resolveMemoryPath } from "./memory/paths.js";
import { expertGoalsTarget, fileOpsTools } from "./memory-tools/file-ops/server.js";
import { pageWorkTools } from "./memory-tools/file-ops/page-work.js";
import { loadMcpServers } from "./mcp/config.js";
import { discoverMcpToolDefinitions } from "./mcp/registry.js";
import { projectTools } from "./tools/project-tools.js";
import { remainingAmountTool, totalAmountTool } from "./tools/remaining-amount.js";

export async function discoverTools(rootDir: string, memoryRoot: string, toolSources: string[]): Promise<ToolDefinition[]> {
  const tools: ToolDefinition[] = [];
  const seenToolNames = new Set<string>();
  const registeredSources: Record<string, () => ToolDefinition[]> = {
    "memory-tools/file-ops/server.ts": () => fileOpsTools(),
    "builtin/auth-tools": () => [authWhoamiTool(), authCheckTool(), authExportTool(memoryRoot)],
    "builtin/memory-tools": () => [memoryHistoryTool(memoryRoot), memoryExportTool(memoryRoot)],
    "builtin/page-work-tools": pageWorkTools,
    "builtin/project-tools": () => projectTools(),
    "builtin/remaining-amount": () => [remainingAmountTool(), totalAmountTool()],
  };

  for (const source of toolSources) {
    const factory = registeredSources[source];
    if (factory) {
      appendUniqueTools(tools, seenToolNames, factory(), source);
      continue;
    }

    if (isMcpSource(source)) {
      const mcpSourcePath = resolveMcpSourcePath(source);
      const servers = await loadMcpServers(rootDir, mcpSourcePath);
      const mcpTools = await discoverMcpToolDefinitions(servers);
      appendUniqueTools(tools, seenToolNames, mcpTools, mcpSourcePath);
      continue;
    }

    throw new Error(`Unsupported tool source: ${source}`);
  }

  return tools;
}

function isMcpSource(source: string): boolean {
  return source.endsWith(".json") && source.split(path.sep).join("/").startsWith("mcp/");
}

function resolveMcpSourcePath(defaultSource: string): string {
  const override = process.env.MCP_SERVERS_FILE?.trim();
  if (!override) {
    return defaultSource;
  }
  return override;
}

function appendUniqueTools(
  target: ToolDefinition[],
  seenNames: Set<string>,
  candidates: ToolDefinition[],
  source: string
): void {
  for (const tool of candidates) {
    if (seenNames.has(tool.name)) {
      throw new Error(`Duplicate tool name detected: ${tool.name} (source: ${source})`);
    }
    seenNames.add(tool.name);
    target.push(tool);
  }
}

function authWhoamiTool(): ToolDefinition {
  return {
    name: "auth_whoami",
    description: "Return the current authenticated actor",
    requiresApproval: false,
    readOnly: true,
    inputSchema: { type: "object", properties: {} },
    execute: async (context: ToolContext) => context.paaAuthContext
      ? {
          actor: context.paaAuthContext.actor,
          authentication_id: context.paaAuthContext.authentication_id,
          authenticated_at: context.paaAuthContext.authenticated_at,
          correlation_id: context.paaAuthContext.correlation_id,
        }
      : {
          actor_id: context.auth.actorId,
          actor_type: context.auth.actorType,
          mode: context.auth.mode,
        },
  };
}

function authCheckTool(): ToolDefinition {
  return {
    name: "auth_check",
    description: "Ask Auth whether the current actor may perform a resource action",
    requiresApproval: false,
    readOnly: true,
    inputSchema: {
      type: "object",
      properties: { resource: { type: "string" }, action: { type: "string" } },
      required: ["resource", "action"],
    },
    execute: async (context: ToolContext, input) => {
      const resource = String(input.resource ?? "");
      const action = String(input.action ?? "");
      if (!context.paaAuthContext) {
        return { allowed: false, reason: "missing_auth_context", resource, action };
      }
      const decision = context.authService
        ? await context.authService.authorize({
            actor: context.paaAuthContext.actor,
            resource,
            action,
            correlation_id: context.correlationId,
          })
        : { allowed: false, reason: "auth_unavailable" as const };
      return { ...decision, resource, action };
    },
  };
}

function authExportTool(memoryRoot: string): ToolDefinition {
  return {
    name: "auth_export",
    description: "Return exportable non-secret auth state",
    requiresApproval: false,
    readOnly: true,
    inputSchema: { type: "object", properties: {} },
    execute: async (context: ToolContext) => context.authService
      ? context.authService.exportState()
      : readAuthState(memoryRoot),
  };
}

function memoryHistoryTool(memoryRoot: string): ToolDefinition {
  return {
    name: "memory_history",
    description: "Return git-backed history and prior states for a file",
    requiresApproval: false,
    readOnly: true,
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string" },
        commit: { type: "string" },
      },
      required: ["path"],
    },
    execute: async (_, input) => {
      const targetPath = await expertGoalsTarget(memoryRoot, resolveMemoryPath(memoryRoot, String(input.path ?? "")), "read");
      const commit = typeof input.commit === "string" ? input.commit : undefined;
      return getMemoryHistory(memoryRoot, targetPath, commit);
    },
  };
}

function memoryExportTool(memoryRoot: string): ToolDefinition {
  return {
    name: "memory_export",
    description: "Export owner data as an archive",
    requiresApproval: false,
    readOnly: true,
    inputSchema: { type: "object", properties: {} },
    execute: async () => exportMemory(memoryRoot),
  };
}

export function buildToolContext(memoryRoot: string, auth: AuthContext, correlationId: string,
  paaAuthContext?: PaaAuthContext, authService?: AuthService): ToolContext {
  return {
    memoryRoot,
    auth,
    correlationId,
    paaAuthContext,
    authService,
  };
}
