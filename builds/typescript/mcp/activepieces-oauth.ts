import { refreshAuthorization } from "@modelcontextprotocol/sdk/client/auth.js";
import { z } from "zod";

const grantSchema = z.strictObject({
  endpoint: z.string(), clientId: z.string().min(1), accessToken: z.string().min(1),
  refreshToken: z.string().min(1), expiresAt: z.number(),
});

// Only one refresh may consume a rotating refresh token. Never replay an action after an error.
export function projectToken(endpoint: string, stored: unknown, save: (json: string) => Promise<void>) {
  let grant = grantSchema.parse(stored);
  if (grant.endpoint !== endpoint) throw Error("Project endpoint changed");
  let pending: Promise<string> | undefined;
  async function refresh() {
    const tokens = await refreshAuthorization(new URL(endpoint).origin, {
      clientInformation: { client_id: grant.clientId, token_endpoint_auth_method: "none" },
      refreshToken: grant.refreshToken, resource: endpoint,
      fetchFn: (target, init) => fetch(target, { ...init, redirect: "error", signal: AbortSignal.timeout(15000) }),
    });
    const next = {
      ...grant, accessToken: tokens.access_token, refreshToken: tokens.refresh_token ?? grant.refreshToken,
      expiresAt: Date.now() + (tokens.expires_in ?? 300) * 1000,
    };
    await save(JSON.stringify(next));
    grant = next;
    return grant.accessToken;
  }
  return async () => {
    if (grant.expiresAt > Date.now() + 60000) return grant.accessToken;
    pending ??= refresh().finally(() => { pending = undefined; });
    return pending;
  };
}
