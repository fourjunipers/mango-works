import { NextResponse, type NextRequest } from "next/server";
import { safeNextPath } from "@/lib/auth/redirect";
import { syncRoleAfterSignIn } from "@/lib/auth/sync-role";
import { completeProviderSignIn } from "@mango/db/auth/server";

/** OAuth providers (Google, LINE, Apple) return here with a PKCE code. */
export async function GET(request: NextRequest) {
  const { searchParams, origin } = request.nextUrl;
  const next = safeNextPath(searchParams.get("next"));

  const { ok, user } = await completeProviderSignIn(searchParams);
  if (ok && user) {
    await syncRoleAfterSignIn(user);
    return NextResponse.redirect(new URL(next, origin));
  }

  const login = new URL("/login", origin);
  login.searchParams.set("error", "signin");
  login.searchParams.set("next", next);
  return NextResponse.redirect(login);
}
