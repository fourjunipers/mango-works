import { NextResponse, type NextRequest } from "next/server";
import { emailLinkParams, fromOwnPage, textField } from "@mango/db/auth/email-link";
import { completeEmailLink } from "@mango/db/auth/server";
import { onBetterAuth } from "@mango/db/auth/switch";
import { localePath, splitLocalePath } from "@/i18n/config";
import { safeNextPath } from "@/lib/auth/redirect";
import { syncRoleAfterSignIn } from "@/lib/auth/sync-role";

/**
 * The button on an emailed sign-in link's page (../page.tsx). The helper
 * verifies the link (and refuses any link type neither app sends); see
 * completeEmailLink in @mango/db/auth/server for the shapes a link may take.
 * A request from anywhere but that page uses nothing up. Until the hosted
 * project has custom SMTP and our template, links come from Supabase's
 * default template, a PKCE code that only works in the browser that asked
 * for it.
 * TODO(phase-6): switch hosted email to Resend + custom template.
 */
export async function POST(request: NextRequest) {
  const form = await request.formData().catch(() => new FormData());
  const next = safeNextPath(textField(form, "next"));
  // 303 so the browser follows with GET.
  const go = (to: string) =>
    NextResponse.redirect(new URL(to, request.nextUrl.origin), 303);

  if (fromOwnPage(request.headers)) {
    const { ok, user } = await completeEmailLink(emailLinkParams(form));
    if (ok && user) {
      // With Better Auth the session-create hook has set the role already
      // (Neon step 4.4); the page stays as the sign-in's callbackURL.
      if (!onBetterAuth()) await syncRoleAfterSignIn(user);
      return go(next);
    }
  }
  const login = localePath(splitLocalePath(next).locale, "/login");
  return go(`${login}?${new URLSearchParams({ error: "link", next })}`);
}
