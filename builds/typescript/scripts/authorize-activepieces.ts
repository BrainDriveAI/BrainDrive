// One-time local pilot setup. The browser authorizes BrainDrive separately from other MCP clients.
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { writeFile } from "node:fs/promises";
import { exchangeAuthorization, registerClient, startAuthorization } from "@modelcontextprotocol/sdk/client/auth.js";

async function authorize() {
  const [endpoint, destination] = process.argv.slice(2);
  const url = new URL(endpoint);
  if (!destination || url.protocol !== "https:" || endpoint !== url.origin + "/mcp") throw Error();
  const state = randomUUID();
  const server = createServer();
  const timeout = setTimeout(() => server.close(), 600000);
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const addr = server.address();
    if (!addr || typeof addr === "string") throw Error();
    const redirectUrl = `http://127.0.0.1:${addr.port}/callback`;
    const fetchFn: typeof fetch = (target, init) => fetch(target, {
      ...init, redirect: "error", signal: AbortSignal.timeout(15000),
    });
    const clientInformation = await registerClient(url.origin, {
      clientMetadata: {
        client_name: "BrainDrive Weekly Dinner", redirect_uris: [redirectUrl],
        grant_types: ["authorization_code", "refresh_token"], response_types: ["code"],
        token_endpoint_auth_method: "none",
      }, scope: "mcp", fetchFn,
    });
    const { authorizationUrl, codeVerifier } = await startAuthorization(url.origin, {
      clientInformation, redirectUrl, scope: "mcp", state, resource: endpoint,
    });
    const authorizationCode = await new Promise<string>((resolve, reject) => {
      server.once("close", () => reject(Error()));
      server.on("request", (req, res) => {
        const callback = new URL(req.url ?? "/", redirectUrl);
        const code = callback.searchParams.get("code");
        res.setHeader("Cache-Control", "no-store");
        res.setHeader("Referrer-Policy", "no-referrer");
        if (req.method !== "GET" || req.headers.host !== `127.0.0.1:${addr.port}` ||
            callback.pathname !== "/callback" || callback.searchParams.get("state") !== state || !code) {
          res.writeHead(400).end("Invalid callback.");
          return;
        }
        res.end("BrainDrive received the authorization code. You can close this tab.");
        resolve(code);
      });
      console.log(authorizationUrl.href);
    });
    const tokens = await exchangeAuthorization(url.origin, {
      clientInformation, codeVerifier, authorizationCode, redirectUri: redirectUrl, resource: endpoint, fetchFn,
    });
    await writeFile(destination, JSON.stringify({
      endpoint, clientId: clientInformation.client_id, accessToken: tokens.access_token,
      refreshToken: tokens.refresh_token, expiresAt: Date.now() + (tokens.expires_in ?? 300) * 1000,
    }), { mode: 0o600, flag: "wx" });
  } finally {
    clearTimeout(timeout);
    server.close();
    server.closeAllConnections();
  }
}

authorize().catch(() => {
  console.error("Authorization failed. Check the server, callback, consent and unused private destination.");
  process.exitCode = 1;
});
