// Local-only composition for one installed Expert. No credentials in the package or Memory.
import { readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { loadRuntimeConfig } from "../config.js";
import { buildServer } from "../gateway/server.js";
import { connectComposio } from "../mcp/composio-actions.js";
import { ownerActions } from "../mcp/owner-actions.js";

const settings = z.strictObject({
  pageId: z.uuid(), instanceId: z.uuid(), recipient: z.email(), timezone: z.string().min(1),
  user: z.string().min(1), calendarConfig: z.string().min(1), gmailConfig: z.string().min(1),
  keyFile: z.string().min(1),
});

async function start() {
  const root = await realpath(process.argv[2] ?? "");
  const config = await loadRuntimeConfig(root);
  const memory = await realpath(config.memory_root);
  if (process.env.BD_DEPLOYMENT_MODE === "managed" || config.auth_mode !== "local" ||
      config.bind_address !== "127.0.0.1" || !config.port) {
    throw Error("Use an isolated local runtime with a loopback port.");
  }
  const privateFile = async (file: string) => {
    const location = await realpath(file);
    const info = await stat(location);
    if (!info.isFile() || !path.relative(memory, location).startsWith(".." + path.sep) ||
        (info.mode & 0o077) !== 0 || info.uid !== process.getuid?.()) {
      throw Error("Use owner-only files outside Memory.");
    }
    return readFile(location, "utf8");
  };
  const options = settings.parse(JSON.parse(await privateFile(path.join(root, "connection.json"))));
  const key = (await privateFile(options.keyFile)).trim();
  const connection = await connectComposio(key, options.user, options.calendarConfig, options.gmailConfig);
  const tools = ownerActions({
    provider: "Composio", recipient: options.recipient, timezone: options.timezone,
  }, connection.dispatch);
  const { app } = await buildServer(root, { pageId: options.pageId, instanceId: options.instanceId, tools });
  app.addHook("onClose", async () => connection.close());
  await app.listen({ host: "127.0.0.1", port: config.port });
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => { void app.close(); });
  }
}

start().catch(() => {
  console.error("Connected page startup failed. Check local settings, file permissions, MCP discovery and port availability.");
  process.exitCode = 1;
});
