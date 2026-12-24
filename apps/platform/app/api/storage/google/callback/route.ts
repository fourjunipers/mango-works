import { cookies } from "next/headers";
import { CALLBACK_PATH, filesConfig } from "@/lib/files/config";
import { CONNECT_COOKIE, finishConnection } from "@/lib/files/connect";
import { memberDb, notHere, serverDb } from "@/lib/files/requests";
import { runDriveChecks } from "@/lib/files/work";
import { getUser } from "@/lib/session";

/**
 * The return from Google (file storage part 1): exactly
 * /api/storage/google/callback, the address registered with Google. The
 * one-time cookie is deleted whatever happens. The browser is then sent to
 * our own site (the address from MW_SITE_URL, never one from the request)
 * with the outcome as one word: `?files=connected` on the shop's page, or
 * `?files=<reason>` on the start page. Neither Google's code nor anything
 * Google said is passed on.
 *
 * A signed-out browser does get here: proxy.ts lets this path through,
 * because a redirect to sign in would carry Google's code and our state
 * along in `next`. This route answers it: the one-time cookie goes, and the
 * browser is sent to /login with nothing after it. Nothing is asked of the
 * database or of Google; the state is left to run out (10 minutes).
 */
export async function GET(request: Request) {
  const config = filesConfig();
  if (!config) return notHere();
  const asked = new URL(request.url).searchParams;
  const jar = await cookies();
  const cookie = jar.get(CONNECT_COOKIE)?.value;
  const secure = config.siteUrl.startsWith("https://") ? "; Secure" : "";
  const leave = (to: URL) =>
    new Response(null, {
      status: 303,
      headers: {
        location: to.href,
        "cache-control": "no-store",
        "referrer-policy": "no-referrer",
        "set-cookie": `${CONNECT_COOKIE}=; Path=${CALLBACK_PATH}; Max-Age=0; HttpOnly; SameSite=Lax${secure}`,
      },
    });

  if (!(await getUser())) return leave(new URL("/login", config.siteUrl));

  const done = await finishConnection(config, fetch, await memberDb(), {
    state: asked.get("state"),
    code: asked.get("code"),
    error: asked.get("error"),
    cookie,
  });

  if (done.ok) {
    // The folders, at once; if Google is slow the hourly timer makes them.
    try {
      await runDriveChecks(config, fetch, serverDb(), { tenantId: done.tenantId, budgetMs: 8_000 });
    } catch {
      // The connection stands; the timer checks it.
    }
  }

  const to = new URL(done.ok ? `/${done.slug}` : "/", config.siteUrl);
  to.searchParams.set("files", done.ok ? "connected" : done.reason);
  return leave(to);
}
