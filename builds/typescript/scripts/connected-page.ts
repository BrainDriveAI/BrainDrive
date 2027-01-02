// Local-only composition for installed Experts. No credentials in the package or Memory.
import { readFile, realpath, stat, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { loadRuntimeConfig } from "../config.js";
import { buildServer } from "../gateway/server.js";
import { connectActivepieces } from "../mcp/activepieces-actions.js";
import { projectToken } from "../mcp/activepieces-oauth.js";
import { brainDriveConnections, connectionSettings } from "../mcp/braindrive-connections.js";
import { connectComposio } from "../mcp/composio-actions.js";
import { ownerActions } from "../mcp/owner-actions.js";

const settings = z.strictObject({
  pageId: z.uuid(), instanceId: z.uuid(), recipient: z.email(), timezone: z.string().min(1),
  user: z.string().min(1), calendarConfig: z.string().min(1), gmailConfig: z.string().min(1),
  keyFile: z.string().min(1),
});

const activepieces = settings.pick({ pageId: true, instanceId: true, recipient: true, timezone: true }).extend({
  endpoint: z.url(), ids: z.strictObject({ calendar: z.string().min(1), email: z.string().min(1) }),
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
  const bindings: Array<NonNullable<Parameters<typeof buildServer>[1]>[number]> = [];
  const clients: { close(): Promise<void> }[] = [];
  const exists = (file: string) => stat(file).catch(error => {
    if (error.code !== "ENOENT") throw error;
    return undefined;
  });
  const source = path.join(root, "connections.json");
  if (await exists(source)) {
    const account = connectionSettings.parse(JSON.parse(await privateFile(source)));
    bindings.push(brainDriveConnections(account, (await privateFile(account.keyFile)).trim()));
  }
  if (await exists(path.join(root, "connection.json"))) {
    const options = settings.parse(JSON.parse(await privateFile(path.join(root, "connection.json"))));
    const key = (await privateFile(options.keyFile)).trim();
    const connection = await connectComposio(key, options.user, options.calendarConfig, options.gmailConfig);
    const tools = ownerActions({
      provider: "Composio", recipient: options.recipient, timezone: options.timezone,
    }, connection.dispatch);
    bindings.push({ pageId: options.pageId, instanceId: options.instanceId, tools });
    clients.push(connection);
  }
  const apFile = path.join(root, "activepieces.json");
  if (await exists(apFile)) {
    const ap = activepieces.parse(JSON.parse(await privateFile(apFile)));
    const grantFile = path.join(root, "ap-oauth.json");
    const token = projectToken(ap.endpoint, JSON.parse(await privateFile(grantFile)), async json => {
      const temp = grantFile + "." + crypto.randomUUID();
      await writeFile(temp, json, { mode: 0o600, flag: "wx" });
      await rename(temp, grantFile);
    });
    const client = await connectActivepieces(ap.endpoint, ap.ids, token);
    clients.push(client);
    bindings.push({ pageId: ap.pageId, instanceId: ap.instanceId, tools: ownerActions({
      provider: "Activepieces", recipient: ap.recipient, timezone: ap.timezone, calendarVisibility: "default",
    }, client.dispatch) });
  }
  if (!bindings.length) throw Error("No connections configured");
  const { app } = await buildServer(root, bindings);
  app.addHook("onClose", async () => { await Promise.all(clients.map(client => client.close())); });
  await app.listen({ host: "127.0.0.1", port: config.port });
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => { void app.close(); });
  }
}

start().catch(() => {
  console.error("Connected page startup failed. Check local settings, file permissions, MCP discovery and port availability.");
  process.exitCode = 1;
});
