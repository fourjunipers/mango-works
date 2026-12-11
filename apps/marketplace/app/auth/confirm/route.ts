import { NextResponse, type NextRequest } from "next/server";
import { safeNextPath } from "@/lib/auth/redirect";
import { syncRoleAfterSignIn } from "@/lib/auth/sync-role";
import { completeEmailLink } from "@mango/db/auth/server";
import { onBetterAuth } from "@mango/db/auth/switch";

/**
 * Magic links land here. The helper verifies the link (and refuses any link
 * type neither app sends); see completeEmailLink in @mango/db/auth/server
 * for the shapes a link may take. Until the hosted project has custom SMTP
 * and our template, links come from Supabase's default template, a PKCE
 * code that only works in the browser that asked for it.
 * TODO(phase-6): switch hosted email to Resend + custom template.
 */
export async function GET(request: NextRequest) {
  const { searchParams, origin } = request.nextUrl;
  const next = safeNextPath(searchParams.get("next"));

  const { ok, user } = await completeEmailLink(searchParams);
  if (ok && user) {
    // With Better Auth the session-create hook has set the role already
    // (Neon step 4.4); this route stays as the sign-in's callbackURL.
    if (!onBetterAuth()) await syncRoleAfterSignIn(user);
    return NextResponse.redirect(new URL(next, origin));
  }

  const login = new URL("/login", origin);
  login.searchParams.set("error", "link");
  login.searchParams.set("next", next);
  return NextResponse.redirect(login);
}
