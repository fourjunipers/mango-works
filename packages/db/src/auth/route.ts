import "server-only";
import { onBetterAuth } from "./switch";

/**
 * Better Auth's own route, mounted by each app at app/auth/api/[...all]
 * (basePath /auth/api: under the proxy's existing `auth` public path, and
 * clear of /auth/callback, /auth/confirm and /auth/signout). With the switch
 * off it answers 404, and loads and builds nothing.
 */
async function handle(request: Request): Promise<Response> {
  if (!onBetterAuth()) return new Response(null, { status: 404 });
  const { betterAuthInstance } = await import("./better-auth/registry");
  return betterAuthInstance().handler(request);
}

export const GET = handle;
export const POST = handle;
