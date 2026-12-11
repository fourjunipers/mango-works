import "server-only";
import { betterAuthInstance } from "./better-auth/registry";
import { onBetterAuth } from "./switch";

/**
 * Better Auth's own route, mounted by each app at app/auth/api/[...all]
 * (basePath /auth/api: under the proxy's existing `auth` public path, and
 * clear of /auth/callback, /auth/confirm and /auth/signout). With the switch
 * off it answers 404 and builds nothing.
 */
async function handle(request: Request): Promise<Response> {
  if (!onBetterAuth()) return new Response(null, { status: 404 });
  return betterAuthInstance().handler(request);
}

export const GET = handle;
export const POST = handle;
