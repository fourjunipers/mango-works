import { NextResponse, type NextRequest } from "next/server";
import { emailLinkParams, fromOwnPage, textField } from "@mango/db/auth/email-link";
import { completeEmailLink } from "@mango/db/auth/server";
import { safeNextPath } from "@/lib/auth/redirect";

/**
 * The button on an emailed sign-in link's page (../page.tsx). The helper
 * verifies the link (and refuses any link type neither app sends); see
 * completeEmailLink in @mango/db/auth/server for the shapes a link may take.
 * A request from anywhere but that page uses nothing up.
 */
export async function POST(request: NextRequest) {
  const form = await request.formData().catch(() => new FormData());
  const next = safeNextPath(textField(form, "next"));
  // 303 so the browser follows with GET.
  const go = (to: string) =>
    NextResponse.redirect(new URL(to, request.nextUrl.origin), 303);

  if (fromOwnPage(request.headers)) {
    const { ok } = await completeEmailLink(emailLinkParams(form));
    if (ok) return go(next);
  }
  const query = new URLSearchParams({ error: "link", next });
  if (textField(form, "again") === "1") query.set("again", "1");
  return go(`/login?${query}`);
}
