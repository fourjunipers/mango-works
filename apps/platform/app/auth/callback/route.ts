import { NextResponse, type NextRequest } from "next/server";
import { safeNextPath } from "@/lib/auth/redirect";
import { JOIN_PATH } from "@/lib/join";
import { completeProviderSignIn } from "@mango/db/auth/server";

/** Google and LINE return here with a PKCE code. */
export async function GET(request: NextRequest) {
  const { searchParams, origin } = request.nextUrl;
  const next = safeNextPath(searchParams.get("next"));

  const { ok } = await completeProviderSignIn(searchParams);
  if (ok) return NextResponse.redirect(new URL(next, origin));

  // From an invitation: back to it, with one address for every reason. The
  // empty # is on purpose: without one the browser carries over the #error=…
  // that Supabase Auth came back with.
  if (next === JOIN_PATH)
    return NextResponse.redirect(new URL(`${JOIN_PATH}?error=signin#`, origin));

  const login = new URL("/login", origin);
  login.searchParams.set("error", "signin");
  login.searchParams.set("next", next);
  if (searchParams.get("again") === "1") login.searchParams.set("again", "1");
  return NextResponse.redirect(login);
}
