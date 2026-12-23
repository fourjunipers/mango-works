import { NextResponse, type NextRequest } from "next/server";
import { JOIN_PATH, joinCookie } from "@/lib/join";
import { signOut } from "@mango/db/auth/server";

/**
 * Signs out. The form may send `then=join` ("Use another account" on an
 * invitation): a fixed choice, never an address. Then only this device is
 * signed out, and the person goes back to the invitation. Anything else in
 * it is ignored. An ordinary sign-out also drops the invitation: on a shop's
 * shared computer the next person must not meet it.
 */
export async function POST(request: NextRequest) {
  const form = await request.formData().catch(() => null);
  const toJoin = form?.get("then") === "join";

  // Not confirmed: the page they land on says so (?error=signout).
  const { ok } = await (toJoin ? signOut({ thisDeviceOnly: true }) : signOut());
  const to = toJoin
    ? `${JOIN_PATH}?${ok ? "switch=1" : "error=signout"}`
    : ok
      ? "/login"
      : "/login?error=signout";
  // 303 so the browser follows with GET.
  const response = NextResponse.redirect(new URL(to, request.nextUrl.origin), 303);
  if (!toJoin) response.cookies.delete({ name: joinCookie, path: JOIN_PATH });
  return response;
}
