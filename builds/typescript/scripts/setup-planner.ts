// Explicit setup for a fresh, single-owner local workspace. Never open an existing root.
import { mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { ensureGitReady } from "../git.js";
import { configureAuditFileSink, disableAuditFileSink } from "../logger.js";
import { GatewayExpertService } from "../gateway/experts.js";
import { GatewayProjectService } from "../gateway/projects.js";
import { initializeMemoryLayout } from "../memory/init.js";
import { connectionSettings } from "../mcp/braindrive-connections.js";

async function setup() {
  process.umask(0o077);
  const [target, origin, source, keyFile, model] = z.tuple([
    z.string().min(1), z.string(), z.enum(["google-fixture", "google"]), z.string().min(1), z.string().min(1),
  ]).parse(process.argv.slice(2));
  const root = path.resolve(target);
  const memory = path.join(root, "owner");
  const config = JSON.parse(await readFile("config.json", "utf8"));
  const adapter = JSON.parse(await readFile("adapters/openai-compatible.json", "utf8"));
  const local = { ...adapter.provider_profiles.ollama, base_url: "http://127.0.0.1:8090/v1", model,
    model_context_limits: { [model]: 32768 } };
  await mkdir(root, { mode: 0o700 });
  await mkdir(path.join(root, "adapters"));
  await symlink(path.resolve("memory"), path.join(root, "memory"), "junction");
  const save = (file: string, data: unknown) => writeFile(path.join(root, file), JSON.stringify(data, null, 2), {
    mode: 0o600, flag: "wx",
  });
  await save("config.json", { ...config, memory_root: memory, auth_mode: "local", port: 8796,
    bind_address: "127.0.0.1", tool_sources: ["builtin/page-work-tools", "builtin/remaining-amount"],
    default_always_send_tools: ["memory_read_expert_context", "memory_resolve_expert_skill", "memory_recall_conversation", "calendar_create_event", "email_send_to_self", "connection_receipts"],
  });
  await save("adapters/openai-compatible.json", { ...adapter, ...local, default_provider_profile: "ollama",
    provider_profiles: { ...adapter.provider_profiles, ollama: local } });
  await initializeMemoryLayout(process.cwd(), memory);
  await ensureGitReady(memory);
  configureAuditFileSink(memory);
  try {
    const projects = new GatewayProjectService(memory);
    const experts = new GatewayExpertService(memory, projects);
    const { id } = await projects.createBlankExpertPage();
    const archive = await readFile("examples/dinner-packages/weekly-dinner-planner.zip");
    const review = await experts.reviewInstall(id, archive, "elsewhere");
    if (review.install_blocked || review.metadata.name !== "weekly-dinner-planner") throw Error("Package review failed");
    const installed = await experts.install(id, archive, "elsewhere", review.review_token);
    await save("connections.json", connectionSettings.parse({ pageId: id, instanceId: installed.expert_instance_id,
      origin, source, shoppingListOnly: true, keyFile: path.resolve(keyFile) }));
  } finally {
    disableAuditFileSink();
  }
}

setup().catch(() => {
  console.error("Planner setup failed. Use a new directory and verify the package, local model and Connections settings.");
  process.exitCode = 1;
});
