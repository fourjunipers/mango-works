import { NextResponse, type NextRequest } from "next/server";
import { safeNextPath } from "@/lib/auth/redirect";
import { completeEmailLink } from "@mango/db/auth/server";

/**
 * Email sign-in links land here. The helper verifies the link (and refuses
 * any link type neither app sends); see completeEmailLink in
 * @mango/db/auth/server for the shapes a link may take.
 */
export async function GET(request: NextRequest) {
  const { searchParams, origin } = request.nextUrl;
  const next = safeNextPath(searchParams.get("next"));

  const { ok } = await completeEmailLink(searchParams);
  if (ok) return NextResponse.redirect(new URL(next, origin));

  const login = new URL("/login", origin);
  login.searchParams.set("error", "link");
  login.searchParams.set("next", next);
  if (searchParams.get("again") === "1") login.searchParams.set("again", "1");
  return NextResponse.redirect(login);
}
